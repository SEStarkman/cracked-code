import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
process.env.CRACKEDCODE_DATA_DIR = path.resolve(".tmp/test-command-state");
import http from "node:http";
const { commandRun, protectApiPort } = await import("../server/tools.mjs");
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
test(
  "commands cannot reach the app API, secrets, Git hooks or outlive their run",
  { skip: process.platform !== "darwin" },
  async () => {
    const listen = () =>
      new Promise((resolve) => {
        const server = http.createServer((_, res) => res.end("reached"));
        server.listen(0, "127.0.0.1", () => resolve(server));
      });
    const [api, dev] = await Promise.all([listen(), listen()]);
    protectApiPort(api.address().port);
    await fs.mkdir(path.join(root, "app/.git/hooks"), { recursive: true });
    await fs.mkdir(path.join(root, ".git/hooks"), { recursive: true });
    await fs.writeFile(path.join(root, "app/.env.local"), "SECRET=1");
    const run = (command) =>
      commandRun(root, command, new AbortController().signal, () => {});
    try {
      const curl = (port) =>
        `curl -s -m 3 http://127.0.0.1:${port}/ || echo blocked`;
      assert.match((await run(curl(api.address().port))).output, /blocked/);
      assert.match((await run(curl(dev.address().port))).output, /reached/);
      assert.match((await run("cat app/.env.local")).output, /not permitted/);
      assert.match(
        (await run("echo x > .git/hooks/pre-commit")).output,
        /not permitted/,
      );
      await run("(sleep 2; touch leftover) >/dev/null 2>&1 &");
      await new Promise((r) => setTimeout(r, 3000));
      await assert.rejects(fs.access(path.join(root, "leftover")));
    } finally {
      api.close();
      dev.close();
    }
  },
);
