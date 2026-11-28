import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadQualificationState } from "../scripts/qualification-state.mjs";
test("resuming qualification preserves passed steps and rejects a different candidate", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cc-qualification-")),
    file = root + "/report.json",
    app = root + "/candidate.app",
    prior = {
      root,
      app,
      steps: { cold: { status: "passed", proof: "cold-proof.json" } },
      startedAt: "original",
    };
  try {
    await fs.writeFile(file, JSON.stringify(prior));
    assert.deepEqual(
      await loadQualificationState(file, { root, app, resume: true }),
      prior,
    );
    await assert.rejects(
      loadQualificationState(file, {
        root,
        app: root + "/different.app",
        resume: true,
      }),
      /different qualification/,
    );
    assert.equal(
      JSON.parse(await fs.readFile(file, "utf8")).startedAt,
      "original",
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
