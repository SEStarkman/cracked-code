import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
export async function verifyVideoVendor(
  root = path.resolve("server/vendor/ltx"),
) {
  const p = JSON.parse(
    await fs.readFile(path.join(root, "PROVENANCE.json"), "utf8"),
  );
  const expected = new Set(p.files.map((f) => f.filename));
  async function walk(dir) {
    for (const d of await fs.readdir(dir, { withFileTypes: true })) {
      if (d.name === "__pycache__" || d.name.endsWith(".pyc")) continue;
      const file = path.join(dir, d.name),
        rel = path.relative(root, file);
      if (d.isSymbolicLink()) throw Error("Unexpected vendor symlink: " + rel);
      if (d.isDirectory()) await walk(file);
      else if (rel !== "PROVENANCE.json" && !expected.has(rel))
        throw Error("Unexpected vendor file: " + rel);
    }
  }
  await walk(root);
  for (const a of p.files) {
    if (path.isAbsolute(a.filename) || a.filename.split("/").includes(".."))
      throw Error("Invalid vendor path");
    // A locally changed upstream file must record what upstream shipped.
    if (a.modified && !/^[a-f0-9]{64}$/.test(a.upstreamSha256 || ""))
      throw Error(
        "Modified vendor file lacks its upstream hash: " + a.filename,
      );
    const bytes = await fs.readFile(path.join(root, a.filename));
    if (
      bytes.length !== a.size ||
      crypto.createHash("sha256").update(bytes).digest("hex") !== a.sha256
    )
      throw Error("Video source provenance mismatch: " + a.filename);
  }
  return { revision: p.revision, files: p.files.length };
}
