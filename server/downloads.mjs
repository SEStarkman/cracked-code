import { hubFetch, accessProblem } from "./hub-access.mjs";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { diskInfo } from "./hardware.mjs";
export function validateArtifact(a) {
  if (
    !/^https:\/\//.test(a.url) ||
    !Number.isSafeInteger(a.size) ||
    a.size < 0 ||
    (a.sha256 !== undefined
      ? !/^[a-f0-9]{64}$/i.test(a.sha256)
      : !/^[a-f0-9]{40}$/i.test(a.gitBlob || ""))
  )
    throw new Error("Invalid download metadata");
}
export async function verifiedDownload(
  artifact,
  target,
  {
    signal,
    onProgress = () => {},
    fetchImpl = hubFetch,
    space = diskInfo,
    temporary = target,
  } = {},
) {
  validateArtifact(artifact);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.mkdir(path.dirname(temporary), { recursive: true });
  const partial = temporary + ".partial",
    receipt = partial + ".json";
  const identity = JSON.stringify({
    url: artifact.url,
    sha256: artifact.sha256,
    gitBlob: artifact.gitBlob,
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
  const available = (await space(path.dirname(target))).availableBytes;
  if (available < needed)
    throw new Error(
      "Not enough disk space. Free at least " +
        Math.ceil((needed - available) / 1024 ** 2) +
        " MB and retry.",
    );
  await fs.writeFile(receipt, identity, { mode: 0o600 });
  if (offset < artifact.size || artifact.size === 0) {
    const r = await fetchImpl(artifact.url, {
      headers: offset ? { Range: `bytes=${offset}-` } : {},
      signal,
    });
    if (!r.ok)
      throw new Error(
        (new URL(artifact.url).origin === "https://huggingface.co" &&
          accessProblem(r.status)) ||
          `Download failed (${r.status}). Retry to resume.`,
      );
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
      for await (const bytes of r.body || []) {
        signal?.throwIfAborted();
        if (offset + bytes.length > artifact.size)
          throw new Error("Download exceeds its expected size");
        await h.writeFile(bytes);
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
  const hash = crypto.createHash(artifact.sha256 ? "sha256" : "sha1");
  if (!artifact.sha256) hash.update("blob " + artifact.size + "\0");
  for await (const bytes of createReadStream(partial)) {
    signal?.throwIfAborted();
    hash.update(bytes);
  }
  if (hash.digest("hex") !== (artifact.sha256 || artifact.gitBlob)) {
    await fs.rm(partial, { force: true });
    await fs.rm(receipt, { force: true });
    throw new Error(
      (artifact.sha256 ? "SHA-256" : "Git blob") +
        " verification failed. Retry the download.",
    );
  }
  await fs.rename(partial, target);
  await fs.rm(receipt, { force: true });
  onProgress(offset, "complete");
  return target;
}
