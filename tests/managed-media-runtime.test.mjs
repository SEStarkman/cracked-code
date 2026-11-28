import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { managedMediaRuntimeStatus } from "../server/managed-media-runtime.mjs";
test("a stale runtime ready receipt cannot hide a missing package, and repaired packages become ready", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cc-media-runtime-"));
  const m = {
    version: "test",
    packages: [
      {
        name: "mlx-lm",
        version: "1.2.3",
        filename: "mlx_lm-1.2.3-py3-none-any.whl",
      },
    ],
  };
  try {
    await fs.mkdir(root + "/python/bin", { recursive: true });
    await fs.writeFile(root + "/python/bin/python3.13", "fixture", {
      mode: 0o700,
    });
    await fs.writeFile(
      root + "/ready.json",
      JSON.stringify({ version: "test" }),
    );
    let s = await managedMediaRuntimeStatus(root, m);
    assert.equal(s.ready, false);
    assert.deepEqual(s.missingPackages, [{ name: "mlx-lm", version: "1.2.3" }]);
    assert.match(s.reason, /mlx-lm==1.2.3/);
    const dir =
      root + "/python/lib/python3.13/site-packages/mlx_lm-1.2.3.dist-info";
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(dir + "/METADATA", "Name: mlx-lm\nVersion: 1.2.3");
    assert.equal((await managedMediaRuntimeStatus(root, m)).ready, true);
    await fs.unlink(dir + "/METADATA");
    assert.equal((await managedMediaRuntimeStatus(root, m)).ready, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
