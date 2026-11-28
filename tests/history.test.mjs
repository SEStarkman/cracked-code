import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
test("restart restores reviewed diff contents but expires unapplied proposals", async () => {
  const dir = await fs.mkdtemp(path.resolve(".tmp/history-test-"));
  try {
    const p = {
      id: "applied-id",
      path: "app.ts",
      before: "before",
      after: "after",
      status: "applied",
    };
    await fs.writeFile(
      path.join(dir, "workspace.json"),
      JSON.stringify({
        version: 1,
        workspace: dir,
        sessions: [
          {
            events: [
              { proposal: p },
              { proposal: { ...p, id: "pending-id", status: "pending" } },
            ],
          },
        ],
      }),
    );
    const url = pathToFileURL(path.resolve("server/tools.mjs")).href;
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const {proposals}=await import(${JSON.stringify(url)});console.log(JSON.stringify([...proposals.values()]));`,
      ],
      { env: { ...process.env, CRACKEDCODE_DATA_DIR: dir }, encoding: "utf8" },
    );
    const saved = JSON.parse(output);
    assert.equal(saved[0].before, "before");
    assert.equal(saved[0].after, "after");
    assert.equal(saved[0].status, "applied");
    assert.equal(saved[1].status, "expired");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
