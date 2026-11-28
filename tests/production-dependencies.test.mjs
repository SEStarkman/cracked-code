import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { copyProductionDependencies } from "../scripts/production-dependencies.mjs";
test("native packaging copies declared runtime dependencies with internal links and rejects unrelated local packages", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cc-production-")),
    root = dir + "/source",
    out = dir + "/app";
  try {
    const library = root + "/node_modules/runtime-fixture";
    await fs.mkdir(library, { recursive: true });
    await fs.writeFile(
      root + "/package.json",
      JSON.stringify({
        name: "fixture",
        version: "1.0.0",
        dependencies: { "runtime-fixture": "1.0.0" },
      }),
    );
    await fs.writeFile(
      library + "/package.json",
      JSON.stringify({ name: "runtime-fixture", version: "1.0.0" }),
    );
    await fs.writeFile(library + "/index.js", "export const fixture=true;");
    await fs.symlink("index.js", library + "/internal.js");
    await copyProductionDependencies(root, out);
    assert.equal(
      await fs.readlink(out + "/node_modules/runtime-fixture/internal.js"),
      "index.js",
    );
    assert.equal(
      await fs.readFile(out + "/node_modules/runtime-fixture/index.js", "utf8"),
      "export const fixture=true;",
    );
    await fs.mkdir(root + "/node_modules/unrelated", { recursive: true });
    await fs.writeFile(
      root + "/node_modules/unrelated/package.json",
      JSON.stringify({ name: "unrelated", version: "1.0.0" }),
    );
    await assert.rejects(
      copyProductionDependencies(root, dir + "/rejected"),
      /extraneous packages/,
    );
    await assert.rejects(fs.access(dir + "/rejected"), { code: "ENOENT" });
    await fs.rm(root + "/node_modules/unrelated", { recursive: true });
    await fs.symlink(dir, library + "/outside");
    await assert.rejects(
      copyProductionDependencies(root, dir + "/escaped"),
      /escaping or broken symlink/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
