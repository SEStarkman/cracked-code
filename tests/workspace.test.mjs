import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readFile, saveFile, tree, resolveFile } from "../server/workspace.mjs";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "crackedcode-workspace-"));
test.after(() => fs.rm(root, { recursive: true, force: true }));
test("file editing preserves concurrent disk changes", async () => {
  await fs.writeFile(path.join(root, "app.ts"), "const a = 1;\n");
  const original = await readFile(root, "app.ts");
  await fs.writeFile(path.join(root, "app.ts"), "const a = 2;\n");
  await assert.rejects(
    saveFile(root, "app.ts", "const a = 3;\n", original.hash),
    /changed on disk/,
  );
  assert.equal(
    await fs.readFile(path.join(root, "app.ts"), "utf8"),
    "const a = 2;\n",
  );
  const latest = await readFile(root, "app.ts");
  const result = await saveFile(root, "app.ts", "const a = 4;\n", latest.hash);
  assert.equal(result.content, "const a = 4;\n");
});
test("workspace paths reject traversal and symlink escapes", async () => {
  await assert.rejects(resolveFile(root, "../outside"), /inside the workspace/);
  await fs.symlink("/etc", path.join(root, "outside"));
  await assert.rejects(
    readFile(root, "outside/hosts"),
    /escapes the workspace/,
  );
  assert.ok(!(await tree(root)).some((e) => e.name === "outside"));
});
test("agent cannot access credentials and binary files are not edited", async () => {
  await fs.writeFile(path.join(root, ".env"), "TOKEN=test-fixture");
  await assert.rejects(readFile(root, ".env", true), /Credential/);
  await fs.writeFile(path.join(root, "binary.bin"), Buffer.from([0, 1, 2]));
  await assert.rejects(readFile(root, "binary.bin"), /Binary/);
  assert.ok(!(await tree(root)).some((e) => e.name === ".env"));
});
test("new file proposal fails if another process creates the file first", async () => {
  await fs.writeFile(path.join(root, "new.ts"), "keep me");
  await assert.rejects(
    saveFile(root, "new.ts", "overwrite", null),
    /changed on disk/,
  );
  assert.equal(await fs.readFile(path.join(root, "new.ts"), "utf8"), "keep me");
});
test("agent excludes canonical credential/ignored targets through file and directory aliases", async () => {
  await fs.mkdir(path.join(root, ".aws"), { recursive: true });
  await fs.writeFile(path.join(root, ".aws", "config"), "dummy fixture");
  await fs.mkdir(path.join(root, "node_modules"), { recursive: true });
  await fs.writeFile(path.join(root, "node_modules", "fixture.js"), "dummy");
  for (const [alias, target] of [
    ["public-env", ".env"],
    ["aws-alias", ".aws"],
    ["deps-alias", "node_modules"],
  ])
    await fs.symlink(path.join(root, target), path.join(root, alias));
  await assert.rejects(readFile(root, "public-env", true), /Credential/);
  await assert.rejects(readFile(root, "aws-alias/config", true), /Credential/);
  await assert.rejects(
    resolveFile(root, "aws-alias/new-file", { create: true, agent: true }),
    /Credential/,
  );
  await assert.rejects(
    readFile(root, "deps-alias/fixture.js", true),
    /excluded/,
  );
  await assert.rejects(
    resolveFile(root, "deps-alias/new.js", { create: true, agent: true }),
    /excluded/,
  );
  await fs.symlink(
    path.join(root, "app.ts"),
    path.join(root, "legitimate-link.ts"),
  );
  assert.equal(
    (await readFile(root, "legitimate-link.ts", true)).content,
    (await readFile(root, "app.ts", true)).content,
  );
});
test("reviewing a nested new file creates nothing; applying creates its parents", async () => {
  const target = await resolveFile(root, "new-project/src/app.ts", {
    create: true,
    agent: true,
  });
  assert.equal(
    target,
    path.join(await fs.realpath(root), "new-project/src/app.ts"),
  );
  await assert.rejects(fs.access(path.join(root, "new-project")), {
    code: "ENOENT",
  });
  await saveFile(
    root,
    "new-project/src/app.ts",
    "export const ok = true;",
    null,
  );
  assert.equal(
    (await readFile(root, "new-project/src/app.ts", true)).content,
    "export const ok = true;",
  );
  await assert.rejects(
    resolveFile(root, "aws-alias/nested/new.ts", { create: true, agent: true }),
    /Credential/,
  );
  await assert.rejects(
    resolveFile(root, "outside/nested/new.ts", { create: true, agent: true }),
    /escapes/,
  );
});
