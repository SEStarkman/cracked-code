import { hubFetch, accessProblem } from "./hub-access.mjs";
import crypto from "node:crypto";
import { state } from "./state.mjs";
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
export const urlFor = (repo, rev, name) =>
  `https://huggingface.co/${repo}/resolve/${rev}/${name.split("/").map(encodeURIComponent).join("/")}`;
export async function hub(url, options = {}) {
  if (state.offline)
    throw Error("Offline: connect to browse or download models");
  const r = await hubFetch(url, {
    ...options,
    signal: AbortSignal.timeout(25000),
  }).catch((e) => {
    throw Error(
      "Could not reach Hugging Face (" +
        (e.cause?.code || e.name) +
        "). Check your connection and retry.",
    );
  });
  if (!r.ok)
    throw Error(
      r.status === 429
        ? "Hugging Face rate limit reached. Try again shortly."
        : accessProblem(r.status) ||
            `Hugging Face request failed (${r.status}). Retry the request.`,
    );
  return r;
}
export async function small(repo, rev, name) {
  const r = await hub(urlFor(repo, rev, name));
  const chunks = [];
  let size = 0;
  for await (const b of r.body) {
    size += b.length;
    if (size > 32 * 1024 ** 2)
      throw Error("Model metadata exceeds the supported size");
    chunks.push(b);
  }
  const bytes = Buffer.concat(chunks);
  return {
    bytes,
    artifact: {
      filename: name,
      size,
      sha256: hash(bytes),
      url: urlFor(repo, rev, name),
    },
  };
}
