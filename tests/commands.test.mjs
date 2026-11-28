import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
process.env.CRACKEDCODE_DATA_DIR = path.resolve(".tmp/test-command-state");
const { commandRun } = await import("../server/tools.mjs");
const root = path.resolve(".tmp/command-workspace");
await fs.mkdir(root, { recursive: true });
test(
  "approved commands resolve workspace paths without reading sibling files",
  { skip: process.platform !== "darwin" },
  async () => {
    await fs.writeFile(
      path.join(root, "pass.test.mjs"),
      "import test from 'node:test'; import assert from 'node:assert/strict'; test('works',()=>assert.equal(2+3,5));",
    );
    const result = await commandRun(
      root,
      "node --test pass.test.mjs",
      new AbortController().signal,
      () => {},
    );
    assert.equal(result.exitCode, 0, result.output);
    assert.match(result.output, /pass 1/);
    const sibling = path.resolve(".tmp/not-in-command-workspace.txt");
    await fs.writeFile(sibling, "fixture-only");
    const denied = await commandRun(
      root,
      "cat " + JSON.stringify(sibling),
      new AbortController().signal,
      () => {},
    );
    assert.notEqual(denied.exitCode, 0);
    assert.match(denied.output, /Operation not permitted/);
  },
);
