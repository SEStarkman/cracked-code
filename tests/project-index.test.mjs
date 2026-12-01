import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
const root = await fs.mkdtemp(path.resolve(".tmp/project-index-"));
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "state");
const {
  indexProject,
  currentIndex,
  projectContext,
  resolveProject,
  warmWorkspace,
  stopWatching,
  LIMITS,
} = await import("../server/project.mjs");
const parent = path.join(root, "code");
test.after(() => fs.rm(root, { recursive: true, force: true }));

async function put(name, content = "") {
  const file = path.join(parent, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
async function repo(dir, origin, head) {
  await put(dir + "/.git/HEAD", "ref: refs/heads/main\n");
  await put(dir + "/.git/refs/heads/main", head + "\n");
  await put(
    dir + "/.git/config",
    `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n`,
  );
}

await repo("alpha", "git@example.test:me/alpha.git", "a".repeat(40));
for (let i = 0; i < 30; i++)
  await put(`alpha/src/module${i}.ts`, `export function alpha${i}() {}\n`);
await put("alpha/.tmp/wt-fix/src/module0.ts", "export function stale() {}\n");
await put("alpha/.tmp/wt-fix/.git", "gitdir: ../../.git/worktrees/wt-fix\n");
// A second clone at the same commit, and a linked worktree of alpha.
await repo("alpha-copy", "git@example.test:me/alpha.git", "a".repeat(40));
await put("alpha-copy/src/module0.ts", "export function alpha0() {}\n");
await put(
  "alpha-feature/.git",
  `gitdir: ${parent}/alpha/.git/worktrees/alpha-feature\n`,
);
await put("alpha-feature/src/module0.ts", "export function feature() {}\n");
await put(
  ".worktrees/alpha-old/.git",
  "gitdir: /elsewhere/alpha/.git/worktrees/alpha-old\n",
);
await put(".worktrees/alpha-old/src/old.ts", "export function old() {}\n");
// A nested repository with its own ignore rules and build output.
await repo("pokeshop", "git@example.test:me/pokeshop.git", "b".repeat(40));
await put("pokeshop/.gitignore", "generated/\n");
await put("pokeshop/package.json", '{"name":"pokeshop"}');
await put(
  "pokeshop/src/checkout.ts",
  "export function checkoutCart(items) {\n  return items.length;\n}\n",
);
await put(
  "pokeshop/generated/client.ts",
  "export function generatedClient() {}\n",
);
await put("pokeshop/node_modules/lib/index.js", "export function dep() {}\n");
await put("pokeshop/dist/app.js", "export function bundle() {}\n");
await put("pokeshop/coverage/report.js", "export function covered() {}\n");
await put(
  "pokeshop/src/submodule/.git",
  "gitdir: ../../.git/modules/submodule\n",
);
await put("pokeshop/src/submodule/lib.ts", "export function vendored() {}\n");
await put("work/beta/pyproject.toml", "[project]\nname='beta'\n");
await put("work/beta/app.py", "def checkout():\n    return 1\n");
await put("notes.md", "# Notes\n");

test("parent folders list projects and skip worktrees, duplicate clones and generated output", async () => {
  const index = await indexProject(parent);
  assert.deepEqual(
    index.projects.map((p) => p.path),
    ["alpha", "alpha-copy", "pokeshop", "work/beta"],
  );
  assert.equal(
    index.projects.find((p) => p.path === "alpha-copy").duplicateOf,
    "alpha",
  );
  const skipped = Object.fromEntries(
    index.skipped.map((s) => [s.path, s.reason]),
  );
  assert.equal(skipped["alpha-copy"], "duplicate clone");
  assert.equal(skipped["alpha-feature"], "git worktree");
  assert.equal(skipped[".worktrees/alpha-old"], "git worktree");
  const files = Object.keys(index.entries);
  assert.ok(files.includes("pokeshop/src/checkout.ts"));
  assert.ok(files.includes("pokeshop/src/submodule/lib.ts"), "submodules stay");
  assert.ok(files.includes("work/beta/app.py"));
  assert.ok(files.includes("notes.md"));
  for (const excluded of [
    "alpha-copy/",
    "alpha-feature/",
    ".worktrees/",
    "alpha/.tmp/",
    "pokeshop/generated/",
    "pokeshop/node_modules/",
    "pokeshop/dist/",
    "pokeshop/coverage/",
  ])
    assert.ok(
      !files.some((f) => f.startsWith(excluded)),
      excluded + " should not be indexed",
    );
});

test("a nested worktree is skipped by its .git file even under an unusual name", async () => {
  await put(
    "alpha/branches/fix-1/.git",
    `gitdir: ${parent}/alpha/.git/worktrees/fix-1\n`,
  );
  await put(
    "alpha/branches/fix-1/src/module0.ts",
    "export function fix() {}\n",
  );
  const index = await indexProject(parent);
  assert.ok(
    !Object.keys(index.entries).some((f) => f.startsWith("alpha/branches/")),
  );
  assert.ok(index.skipped.some((s) => s.path === "alpha/branches/fix-1"));
  await fs.rm(path.join(parent, "alpha/branches"), { recursive: true });
});

test("one large project cannot use the whole scan budget", async () => {
  const files = LIMITS.files;
  LIMITS.files = 20;
  try {
    const index = await indexProject(parent);
    assert.ok(index.limited);
    assert.ok(index.projects.find((p) => p.path === "alpha").limited);
    assert.ok(index.entries["pokeshop/src/checkout.ts"]);
    assert.ok(index.entries["work/beta/app.py"]);
  } finally {
    LIMITS.files = files;
  }
});

test("a request naming a project resolves straight to its subtree", async () => {
  const { projects } = await indexProject(parent);
  for (const query of [
    "How does checkout work in my pokeshop app?",
    "fix the Poke Shop cart",
    "pokeshop's checkout",
  ])
    assert.equal(resolveProject(projects, query)?.path, "pokeshop", query);
  assert.equal(resolveProject(projects, "beta tests fail")?.path, "work/beta");
  assert.equal(resolveProject(projects, "alpha-copy build")?.path, "alpha");
  assert.equal(resolveProject(projects, "what does this repo do"), null);
  const context = await projectContext(
    parent,
    "How does checkout work in pokeshop?",
  );
  assert.equal(context.project, "pokeshop");
  assert.ok(context.files.length > 0);
  assert.ok(context.files.every((f) => f.path.startsWith("pokeshop/")));
  assert.match(context.text, /Requested project: pokeshop\//);
  assert.match(
    context.text,
    /Projects in this folder: alpha\/, pokeshop\/, work\/beta\//,
  );
  assert.match(context.text, /skipped 2 git worktrees, 1 duplicate clones/);
  const general = await projectContext(parent, "checkout");
  assert.equal(general.project, null);
  assert.ok(general.files.some((f) => f.path === "work/beta/app.py"));
});

test("a single project keeps its whole tree and is not split into projects", async () => {
  const index = await indexProject(path.join(parent, "pokeshop"));
  assert.deepEqual(index.projects, []);
  assert.ok(index.entries["src/checkout.ts"]);
  assert.equal(index.entries["generated/client.ts"], undefined);
});

test(
  "an opened workspace is indexed in the background and refreshed on change",
  { skip: !["darwin", "win32"].includes(process.platform) },
  async () => {
    const first = await warmWorkspace(parent);
    assert.equal(
      await currentIndex(parent),
      first,
      "unchanged index is reused",
    );
    await put("pokeshop/src/payment.ts", "export function payNow() {}\n");
    let next = first;
    for (let i = 0; i < 60 && next === first; i++) {
      await new Promise((r) => setTimeout(r, 100));
      next = await currentIndex(parent);
    }
    assert.ok(next.entries["pokeshop/src/payment.ts"]);
    stopWatching(await fs.realpath(parent));
  },
);
