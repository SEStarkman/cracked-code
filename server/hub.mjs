import crypto from "node:crypto";
import { state } from "./state.mjs";
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
export const urlFor = (repo, rev, name) =>
  `https://huggingface.co/${repo}/resolve/${rev}/${name.split("/").map(encodeURIComponent).join("/")}`;
export async function hub(url, options = {}) {
  if (state.offline)
    throw Error("Offline: connect to browse or download models");
  const r = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok)
    throw Error(
      r.status === 429
        ? "Hugging Face rate limit reached. Try again shortly."
        : r.status === 401 || r.status === 403
          ? "This model requires access on Hugging Face. Choose a public model."
          : `Hugging Face request failed (${r.status})`,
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
