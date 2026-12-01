import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { nativeBuildNeeded } from "../scripts/native-build-needed.mjs";

test("pull requests skip native builds only for version bumps and unrelated files", async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "native-build-"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const write = (file, data) =>
    fs.writeFile(
      path.join(repo, file),
      typeof data === "string" ? data : JSON.stringify(data, null, 2),
    );
  const commit = async (files) => {
    for (const [file, data] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
      await write(file, data);
    }
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c");
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    const pkg = (version, deps = {}) => ({ version, dependencies: deps });
    const lock = (version) => ({ version, packages: { "": { version } } });
    const base = await commit({
      "package.json": pkg("1.0.0"),
      "package-lock.json": lock("1.0.0"),
      "server/a.mjs": "1",
    });
    const bump = await commit({
      "package.json": pkg("1.0.1"),
      "package-lock.json": lock("1.0.1"),
      "server/a.mjs": "2",
    });
    assert.equal(nativeBuildNeeded(base, bump, repo), false);
    const dependency = await commit({
      "package.json": pkg("1.0.1", { x: "1" }),
    });
    assert.equal(nativeBuildNeeded(bump, dependency, repo), true);
    const script = await commit({ "scripts/source-install.mjs": "x" });
    assert.equal(nativeBuildNeeded(dependency, script, repo), true);
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});
