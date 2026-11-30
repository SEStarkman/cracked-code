import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stableNode, usableNode } from "../scripts/source-paths.mjs";

const name = process.platform === "win32" ? "node.exe" : "node";

// A Homebrew-style layout: a versioned Cellar folder and a stable bin link.
async function layout() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cc-node-"));
  const versioned = path.join(root, "Cellar/node/26.13.1/bin");
  const bin = path.join(root, "bin");
  await fs.mkdir(versioned, { recursive: true });
  await fs.mkdir(bin);
  await fs.writeFile(path.join(versioned, name), "");
  await fs.symlink(path.join(versioned, name), path.join(bin, name));
  return { root, versioned: path.join(versioned, name), bin };
}

test("install records the stable link instead of the versioned folder", async (t) => {
  if (process.platform === "win32") return t.skip("symlinks need privileges");
  const { root, versioned, bin } = await layout();
  const searchPath = ["/nonexistent", bin].join(path.delimiter);
  assert.equal(await stableNode(versioned, searchPath), path.join(bin, name));
  assert.equal(await stableNode(versioned, "/nonexistent"), versioned);
  await fs.rm(root, { recursive: true });
});

test("updates fall back to a current Node.js when the recorded one is gone", async (t) => {
  if (process.platform === "win32") return t.skip("symlinks need privileges");
  const { root, versioned, bin } = await layout();
  assert.equal(await usableNode({ node: versioned }, ""), versioned);
  await fs.rm(path.dirname(versioned), { recursive: true });
  const missing = { node: versioned };
  await fs.writeFile(path.join(root, "bin", "real-node"), "");
  await fs.rm(path.join(bin, name));
  await fs.rename(path.join(bin, "real-node"), path.join(bin, name));
  assert.equal(await usableNode(missing, bin), path.join(bin, name));
  await fs.rm(root, { recursive: true });
});
