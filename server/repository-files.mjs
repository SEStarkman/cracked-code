import { createHash } from "node:crypto";
import { hub, urlFor } from "./hub.mjs";
import {
  validHubRepo,
  accessProblem,
  hubConnected,
  hubFetch,
} from "./hub-access.mjs";
import { safeModelFile } from "./model-files.mjs";

export async function repositoryMetadata(repo, revision) {
  if (
    !validHubRepo(repo) ||
    (revision != null && !/^[a-f0-9]{40}$/.test(revision))
  )
    throw Error("Enter a Hugging Face model repository and a valid revision.");
  const suffix = revision ? "/revision/" + revision : "";
  const full = await (
    await hub(
      "https://huggingface.co/api/models/" + repo + suffix + "?blobs=true",
    )
  ).json();
  if (!/^[a-f0-9]{40}$/.test(full.sha) || (revision && full.sha !== revision))
    throw Error("The repository revision changed. Refresh the library.");
  return full;
}

export async function repositoryAccess(repo, meta) {
  if (!meta.gated) return null;
  if (!hubConnected()) return accessProblem(401);
  const response = await hubFetch(
    "https://huggingface.co/api/models/" + repo + "/auth-check",
    { signal: AbortSignal.timeout(15000) },
  );
  if (response.ok) return null;
  return (
    accessProblem(response.status) ||
    "Could not check publisher access (" +
      response.status +
      "). Retry when connected."
  );
}

export async function repositoryFiles({ repo, revision }) {
  const meta = await repositoryMetadata(repo, revision);
  return {
    repo,
    revision: meta.sha,
    access: await repositoryAccess(repo, meta),
    files: (meta.siblings || []).map((f) => ({
      filename: f.rfilename,
      size: f.lfs?.size ?? f.size,
    })),
  };
}

export function snapshotManifest(repo, meta, selection) {
  if (
    selection !== undefined &&
    (!Array.isArray(selection) ||
      !selection.length ||
      !selection.every((n) => typeof n === "string"))
  )
    throw Error("Choose at least one repository file.");
  const wanted = selection && new Set(selection);
  const files = [],
    paths = new Map();
  for (const item of meta.siblings || []) {
    const name = item.rfilename;
    if (wanted && !wanted.has(name)) continue;
    if (
      !safeModelFile(name) ||
      /[\x00-\x1f\x7f]/.test(name) ||
      name
        .split("/")
        .some((p) => p.toLowerCase() === ".git" || Buffer.byteLength(p) > 255)
    )
      throw Error(
        "This Mac cannot safely store " +
          JSON.stringify(name) +
          ". Choose individual files.",
      );
    const parts = name.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      const key = prefix.normalize("NFD").toLowerCase();
      const directory = i < parts.length;
      const previous = paths.get(key);
      if (
        previous &&
        (previous.prefix !== prefix || !previous.directory || !directory)
      )
        throw Error(
          "Conflicting Mac file paths: " +
            previous.prefix +
            " and " +
            prefix +
            ". Download them separately.",
        );
      paths.set(key, { prefix, directory });
    }
    const size = item.lfs?.size ?? item.size;
    const digest = item.lfs
      ? { sha256: item.lfs.sha256 }
      : { gitBlob: item.blobId };
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      !(item.lfs
        ? /^[a-f0-9]{64}$/.test(digest.sha256)
        : /^[a-f0-9]{40}$/.test(digest.gitBlob))
    )
      throw Error(
        "Hugging Face did not provide a size and checksum for " +
          name +
          ". Refresh or choose other files.",
      );
    files.push({
      filename: name,
      size,
      ...digest,
      url: urlFor(repo, meta.sha, name),
    });
  }
  if (!files.length || (wanted && files.length !== wanted.size))
    throw Error(
      "Selected files are missing at this revision. Refresh the repository.",
    );
  files.sort((a, b) => (a.filename < b.filename ? -1 : 1));
  const id = createHash("sha256")
    .update(
      JSON.stringify(["Files", repo, meta.sha, files.map((f) => f.filename)]),
    )
    .digest("hex")
    .slice(0, 24);
  return {
    id,
    repo,
    revision: meta.sha,
    format: "Files",
    files,
    filename: files.length === 1 ? files[0].filename : files.length + " files",
    size: files.reduce((n, f) => n + f.size, 0),
    compatible: true,
  };
}
