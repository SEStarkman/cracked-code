import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
export const ignored = new Set([
  ".git",
  "node_modules",
  ".tmp",
  ".data",
  "dist",
  "release",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".DS_Store",
]);
export const sensitive =
  /(^|\/)(\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.pypirc|credentials(?:\..*)?|id_rsa|id_ed25519)(\/|$)|\.(pem|p12|pfx|key)$/i;
export function relativeName(name) {
  if (
    typeof name !== "string" ||
    name.includes("\0") ||
    path.isAbsolute(name) ||
    name.split(/[\\/]/).includes("..")
  )
    throw new Error("Path must stay inside the workspace");
  return name.replaceAll("\\", "/");
}
function checkExcluded(rel, agent) {
  if (agent && sensitive.test(rel))
    throw new Error("Credential files are excluded from agent access");
  if (rel.split("/").some((p) => ignored.has(p)))
    throw new Error("This directory is excluded");
}
export async function resolveFile(
  root,
  name,
  { create = false, agent = false } = {},
) {
  const rel = relativeName(name);
  checkExcluded(rel, agent);
  const base = await fs.realpath(root);
  let resolved;
  try {
    resolved = await fs.realpath(path.join(base, rel));
  } catch (e) {
    if (!create || e.code !== "ENOENT") throw e;
    // Resolve the nearest existing ancestor without creating directories during review.
    let parent = path.dirname(path.join(base, rel));
    let tail = path.basename(rel);
    while (true) {
      try {
        resolved = path.join(await fs.realpath(parent), tail);
        break;
      } catch (error) {
        if (error.code !== "ENOENT" || parent === path.dirname(parent))
          throw error;
        const entry = await fs.lstat(parent).catch((e) => {
          if (e.code !== "ENOENT") throw e;
          return null;
        });
        if (entry?.isSymbolicLink())
          throw new Error("Unresolved symbolic link in path");
        tail = path.join(path.basename(parent), tail);
        parent = path.dirname(parent);
      }
    }
  }
  if (resolved !== base && !resolved.startsWith(base + path.sep))
    throw new Error("Path escapes the workspace");
  checkExcluded(path.relative(base, resolved).split(path.sep).join("/"), agent);
  return resolved;
}
export async function readFile(root, name, agent = false) {
  const target = await resolveFile(root, name, { agent });
  const stat = await fs.stat(target);
  if (!stat.isFile()) throw new Error("Not a file");
  if (stat.size > 1024 * 1024)
    throw new Error("File exceeds the 1 MB editor limit");
  const content = await fs.readFile(target, "utf8");
  if (content.includes("\0")) throw new Error("Binary files cannot be edited");
  return { path: name, content, hash: hash(content) };
}
export const hash = (text) =>
  crypto.createHash("sha256").update(text).digest("hex");
export async function saveFile(root, name, content, expectedHash) {
  if (typeof content !== "string" || Buffer.byteLength(content) > 1024 * 1024)
    throw new Error("File exceeds the 1 MB editor limit");
  const target = await resolveFile(root, name, { create: true });
  let original = null;
  try {
    original = await fs.readFile(target, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (
    expectedHash !== undefined &&
    expectedHash !== (original === null ? null : hash(original))
  )
    throw new Error("The file changed on disk. Reload before saving.");
  await fs.mkdir(path.dirname(target), { recursive: true });
  if ((await resolveFile(root, name, { create: true })) !== target)
    throw new Error("The file path changed. Review before saving.");
  const temp = target + ".crackedcode-" + crypto.randomBytes(4).toString("hex");
  try {
    await fs.writeFile(temp, content, {
      mode: original === null ? 0o644 : (await fs.stat(target)).mode,
    });
    await fs.rename(temp, target);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
  return { path: name, content, hash: hash(content) };
}
export async function tree(root, directory = "") {
  const target = await resolveFile(root, directory);
  const entries = await fs.readdir(target, { withFileTypes: true });
  return entries
    .filter(
      (e) =>
        !ignored.has(e.name) && !e.isSymbolicLink() && !sensitive.test(e.name),
    )
    .map((e) => ({
      name: e.name,
      path: path.posix.join(directory, e.name),
      directory: e.isDirectory(),
    }))
    .sort(
      (a, b) =>
        Number(b.directory) - Number(a.directory) ||
        a.name.localeCompare(b.name),
    );
}
export async function listFiles(root, limit = 350) {
  const result = [];
  async function walk(dir, depth) {
    if (depth > 8 || result.length >= limit) return;
    for (const e of await tree(root, dir)) {
      if (result.length >= limit) break;
      if (e.directory) await walk(e.path, depth + 1);
      else result.push(e.path);
    }
  }
  await walk("", 0);
  return result;
}
export async function searchFiles(root, query) {
  if (typeof query !== "string" || !query.trim())
    throw new Error("Search text is required");
  const matches = [];
  for (const name of await listFiles(root)) {
    try {
      const { content } = await readFile(root, name, true);
      content.split("\n").forEach((line, i) => {
        if (
          matches.length < 60 &&
          line.toLowerCase().includes(query.toLowerCase())
        )
          matches.push({ path: name, line: i + 1, text: line.slice(0, 400) });
      });
    } catch {}
  }
  return matches;
}
