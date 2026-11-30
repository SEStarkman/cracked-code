import { hub, urlFor } from "./hub.mjs";
import { ggufMetadata } from "./model-context.mjs";
export async function boundedHeader(repo, revision, name) {
  const r = await hub(urlFor(repo, revision, name), {
      headers: { Range: "bytes=0-1048575" },
    }),
    reader = r.body.getReader();
  let n = 0,
    chunks = [];
  try {
    while (n < 1048576) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, 1048576 - n);
      chunks.push(part);
      n += part.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

export async function ggufArchitecture(repo, revision, filename) {
  const bytes = await boundedHeader(repo, revision, filename);
  const architecture = ggufMetadata(bytes, true).architecture;
  if (!architecture)
    throw Error(
      "Cannot identify the architecture in this GGUF file’s header. Choose another conversion or download the files.",
    );
  return architecture;
}
