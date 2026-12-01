import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
const root = await fs.mkdtemp(path.resolve(".tmp/coding-fixture-"));
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "state");
const { state, persist, newSession } = await import("../server/state.mjs");
const { readFile, saveFile, hash } = await import("../server/workspace.mjs");
const {
  beginTask,
  prepareCheckpoint,
  commitCheckpoint,
  rollbackTask,
  inspectTask,
} = await import("../server/tasks.mjs");
const { projectContext, indexProject } = await import("../server/project.mjs");
const workspace = path.join(root, "workspace");
await fs.mkdir(workspace);
test.after(() => fs.rm(root, { recursive: true, force: true }));
async function task() {
  return beginTask(newSession(workspace), {
    objective: "Fix a multi-file fixture",
    modelId: "unit-fixture",
    turnId: randomUUID(),
  });
}
async function edit(t, name, content, commit = true) {
  let old;
  try {
    old = await readFile(workspace, name, true);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    old = { content: null, hash: null };
  }
  const p = {
    workspace,
    path: name,
    before: old.content,
    after: content,
    expectedHash: old.hash,
  };
  await prepareCheckpoint(t.id, p);
  await saveFile(workspace, name, content, old.hash);
  if (commit) await commitCheckpoint(t.id, p);
  return p;
}
test("local index respects nested ignore rules and secrets, refreshes edits/deletes, and retrieves imports", async () => {
  await fs.mkdir(path.join(workspace, "src"));
  await fs.writeFile(
    path.join(workspace, ".gitignore"),
    "ignored/\n*.log\nskip*.py\n",
  );
  await fs.writeFile(
    path.join(workspace, "src/.gitignore"),
    "!keep.log\n!skip-keep.py\n",
  );
  await fs.writeFile(path.join(workspace, ".env"), "DUMMY=secret");
  await fs.mkdir(path.join(workspace, "ignored"));
  await fs.writeFile(path.join(workspace, "ignored/cart.py"), "secret=1");
  await fs.writeFile(
    path.join(workspace, "src/keep.log"),
    "not a source extension",
  );
  await fs.writeFile(
    path.join(workspace, "src/cart.py"),
    "from pricing import total\n\ndef checkout(items):\n    return total(items)\n",
  );
  await fs.writeFile(
    path.join(workspace, "pricing.py"),
    "def total(items):\n    return 1\n",
  );
  await fs.symlink(
    path.join(workspace, ".env"),
    path.join(workspace, "alias.py"),
  );
  await fs.writeFile(
    path.join(workspace, "src/skip-keep.py"),
    "allowed=True\n",
  );
  await fs.writeFile(path.join(workspace, "skip-drop.py"), "ignored=True\n");
  const context = await projectContext(workspace, "checkout cart");
  assert.ok(context.files.some((f) => f.path === "src/cart.py"));
  assert.ok(context.files.some((f) => f.path === "pricing.py"));
  assert.ok(
    context.files
      .find((f) => f.path === "src/cart.py")
      .symbols.some((s) => s.name === "checkout"),
  );
  assert.ok(!context.text.includes("DUMMY"));
  assert.ok(!context.text.includes("ignored/cart.py"));
  assert.ok(!context.text.includes("alias.py"));
  const indexed = await indexProject(workspace);
  assert.ok(indexed.entries["src/skip-keep.py"]);
  assert.equal(indexed.entries["skip-drop.py"], undefined);
  const small = await projectContext(workspace, "checkout cart", "", {
    maxChars: 220,
  });
  assert.ok(small.text.length <= 220);
  assert.ok(small.files.length < context.files.length);
  const before = (await indexProject(workspace)).digest;
  await fs.writeFile(
    path.join(workspace, "pricing.py"),
    "def total(items):\n    return 2\n",
  );
  assert.notEqual((await indexProject(workspace)).digest, before);
  await fs.unlink(path.join(workspace, "src/cart.py"));
  assert.equal(
    (await indexProject(workspace)).entries["src/cart.py"],
    undefined,
  );
});
test("checkpoint rollback preserves pre-existing and unrelated edits and removes only owned new files", async () => {
  await fs.writeFile(path.join(workspace, "a.py"), "# user note\nvalue=1\n");
  await fs.writeFile(path.join(workspace, "b.py"), "value=2\n");
  const t = await task();
  await edit(t, "a.py", "# user note\nvalue=3\n");
  await edit(t, "b.py", "value=4\n");
  await edit(t, "new/feature.py", "feature=True\n");
  await fs.writeFile(path.join(workspace, "notes.txt"), "unrelated user work");
  await rollbackTask(t.id);
  assert.equal(
    await fs.readFile(path.join(workspace, "a.py"), "utf8"),
    "# user note\nvalue=1\n",
  );
  assert.equal(
    await fs.readFile(path.join(workspace, "notes.txt"), "utf8"),
    "unrelated user work",
  );
  await assert.rejects(fs.access(path.join(workspace, "new")), {
    code: "ENOENT",
  });
  assert.equal(t.status, "rolled-back");
});
test("rollback preflights every file and refuses to overwrite changes made after the agent", async () => {
  const t = await task();
  await edit(t, "a.py", "agent A");
  await edit(t, "b.py", "agent B");
  await fs.writeFile(path.join(workspace, "b.py"), "user changed B");
  await assert.rejects(rollbackTask(t.id), /Rollback conflict/);
  assert.equal(
    await fs.readFile(path.join(workspace, "a.py"), "utf8"),
    "agent A",
  );
  assert.equal(
    await fs.readFile(path.join(workspace, "b.py"), "utf8"),
    "user changed B",
  );
});
test("write-ahead checkpoint survives a crash after file rename and interrupted rollback can resume", async (t) => {
  await fs.writeFile(path.join(workspace, "a.py"), "baseline A");
  await fs.writeFile(path.join(workspace, "b.py"), "baseline B");
  const job = await task();
  await edit(job, "a.py", "agent A", false);
  await edit(job, "b.py", "agent B");
  await inspectTask(job.id);
  assert.equal(job.changes.find((c) => c.path === "a.py").status, "applied");
  const original = fs.rename.bind(fs);
  t.mock.method(fs, "rename", async (from, to) => {
    if (to === path.join(workspace, "b.py"))
      throw Error("Simulated I/O interruption");
    return original(from, to);
  });
  await assert.rejects(rollbackTask(job.id), /Simulated/);
  assert.equal(job.rollback.status, "interrupted");
  assert.equal(job.status, "rollback-interrupted");
  assert.equal(
    await fs.readFile(path.join(workspace, "a.py"), "utf8"),
    "baseline A",
  );
  t.mock.restoreAll();
  await rollbackTask(job.id);
  assert.equal(
    await fs.readFile(path.join(workspace, "b.py"), "utf8"),
    "baseline B",
  );
  assert.equal(job.status, "rolled-back");
});
test("restart marks running tasks and pending commands interrupted without replaying approvals", async () => {
  const job = await task();
  job.checks.push({
    id: randomUUID(),
    command: "never run",
    status: "pending",
  });
  persist();
  const script = `const {state}=await import(${JSON.stringify(new URL("../server/state.mjs", import.meta.url).href)});const task=state.sessions.flatMap(s=>s.tasks||[]).find(t=>t.id===${JSON.stringify(job.id)});console.log(JSON.stringify({status:task.status,check:task.checks[0].status}));`;
  const result = JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: {
        ...process.env,
        CRACKEDCODE_DATA_DIR: process.env.CRACKEDCODE_DATA_DIR,
      },
      encoding: "utf8",
    }),
  );
  assert.deepEqual(result, { status: "interrupted", check: "interrupted" });
});
test("bounded recovery memory retains the latest real diagnostic before older check output", async () => {
  const { taskMemory } = await import("../server/tasks.mjs");
  const t = await task();
  t.objective = "Large task ".repeat(1000);
  t.plan = ["Inspect source", "Fix calculation"];
  t.checks = [
    { command: "old check", status: "failed", output: "old".repeat(4000) },
    {
      command: "current check",
      status: "failed",
      exitCode: 1,
      output: "details ".repeat(1000) + "CURRENT_DIAGNOSTIC",
    },
  ];
  const memory = taskMemory(t, 5000);
  assert.ok(memory.length <= 5000);
  assert.ok(memory.includes("CURRENT_DIAGNOSTIC"));
  assert.ok(memory.includes('"exitCode":1'));
});
