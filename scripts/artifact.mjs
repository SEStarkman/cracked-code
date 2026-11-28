import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
export async function fileHash(file) {
  const hash = crypto.createHash("sha256");
  for await (const b of createReadStream(file)) hash.update(b);
  return hash.digest("hex");
}
export async function bundleHash(root) {
  const entries = [];
  async function walk(dir) {
    for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      const p = path.join(dir, e.name),
        rel = path.relative(root, p);
      if (e.isSymbolicLink()) entries.push([rel, "link", await fs.readlink(p)]);
      else if (e.isDirectory()) await walk(p);
      else entries.push([rel, "file", await fileHash(p)]);
    }
  }
  await walk(root);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(entries))
    .digest("hex");
}
