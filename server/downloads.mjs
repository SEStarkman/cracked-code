import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { diskInfo } from "./hardware.mjs";
export function validateArtifact(a) {
  if (
    !/^https:\/\//.test(a.url) ||
    !Number.isSafeInteger(a.size) ||
    a.size <= 0 ||
    !/^[a-f0-9]{64}$/i.test(a.sha256)
  )
    throw new Error("Invalid download metadata");
}
export async function verifiedDownload(
  artifact,
  target,
  { signal, onProgress = () => {}, fetchImpl = fetch, space = diskInfo } = {},
) {
  validateArtifact(artifact);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const partial = target + ".partial",
    receipt = partial + ".json";
  const identity = JSON.stringify({
    url: artifact.url,
    sha256: artifact.sha256,
    size: artifact.size,
  });
  let offset = 0;
  try {
    if ((await fs.readFile(receipt, "utf8")) === identity)
      offset = (await fs.stat(partial)).size;
    else await fs.rm(partial, { force: true });
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    await fs.rm(partial, { force: true });
  }
  if (offset > artifact.size) {
    await fs.rm(partial, { force: true });
    offset = 0;
  }
  const needed = artifact.size - offset + 512 * 1024 ** 2;
  if ((await space(path.dirname(target))).availableBytes < needed)
    throw new Error("Not enough disk space. Free space and retry.");
  await fs.writeFile(receipt, identity, { mode: 0o600 });
  if (offset < artifact.size) {
    const r = await fetchImpl(artifact.url, {
      headers: offset ? { Range: `bytes=${offset}-` } : {},
      signal,
    });
    if (!r.ok)
      throw new Error(`Download failed (${r.status}). Retry to resume.`);
    if (r.status === 206) {
      const range = r.headers.get("content-range");
      if (
        !range?.startsWith(`bytes ${offset}-`) ||
        !range.endsWith("/" + artifact.size)
      )
        throw new Error("Invalid resume response. Retry the download.");
    } else offset = 0;
    const h = await fs.open(partial, offset ? "a" : "w");
    try {
      onProgress(offset, "downloading");
      for await (const bytes of r.body) {
        signal?.throwIfAborted();
        if (offset + bytes.length > artifact.size)
          throw new Error("Download exceeds its expected size");
        await h.write(bytes);
        offset += bytes.length;
        onProgress(offset, "downloading");
      }
    } finally {
      await h.close();
    }
  }
  if (offset !== artifact.size)
    throw new Error("Incomplete download. Retry to resume.");
  signal?.throwIfAborted();
  onProgress(offset, "verifying");
  const hash = crypto.createHash("sha256");
  for await (const bytes of createReadStream(partial)) {
    signal?.throwIfAborted();
    hash.update(bytes);
  }
  if (hash.digest("hex") !== artifact.sha256) {
    await fs.rm(partial, { force: true });
    await fs.rm(receipt, { force: true });
    throw new Error("SHA-256 verification failed. Retry the download.");
  }
  await fs.rename(partial, target);
  await fs.rm(receipt, { force: true });
  onProgress(offset, "complete");
  return target;
}
