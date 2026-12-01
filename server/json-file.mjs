import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

// JSON files the app owns. Writes are atomic and readable only by the user.

// Returns `fallback` for a missing file; any other error (corrupt JSON,
// permissions) is thrown.
export async function readJSON(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}

// For caches that can be rebuilt: any read error returns `fallback`.
export const readCache = (file, fallback) =>
  fs
    .readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => fallback);

export async function writeJSON(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + crypto.randomUUID() + ".tmp";
  await fs.writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
}
