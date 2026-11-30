import fs from "node:fs/promises";
import { hardwareInfo } from "./hardware.mjs";
// A conservative KV-cache estimate, capped at 32K until larger windows are qualified.
export function contextProfile(config, model, hardware = hardwareInfo()) {
  const c = config?.text_config || config || {},
    max = Number(c.max_position_embeddings || c.context_length) || 8192;
  const layers = Number(c.num_hidden_layers || c.block_count),
    heads = Number(c.num_attention_heads || c.head_count),
    kv = Number(c.num_key_value_heads || c.head_count_kv) || heads,
    dim =
      Number(c.head_dim) || Number(c.hidden_size || c.embedding_length) / heads;
  const bytesPerToken = 4 * layers * kv * dim;
  const availableGB = Math.max(
      0,
      hardware.memoryGB * 0.8 - (model.memoryGB || 0) - 2,
    ),
    cap =
      Number.isFinite(bytesPerToken) && bytesPerToken > 0
        ? Math.floor((availableGB * 1024 ** 3) / (bytesPerToken * 1.3))
        : 8192;
  const upper = Math.min(32768, max, Math.max(1024, cap));
  const contextTokens =
    [32768, 16384, 8192, 4096, 2048, 1024].find((n) => n <= upper) || 1024;
  return {
    contextTokens,
    maxContextTokens: max,
    kvMemoryGB: Number.isFinite(bytesPerToken)
      ? Math.round(((contextTokens * bytesPerToken) / 1024 ** 3) * 10) / 10
      : null,
    estimated: true,
  };
}
export async function ggufContextConfig(file) {
  const h = await fs.open(file, "r");
  const b = Buffer.alloc(4 * 1024 ** 2);
  let n;
  try {
    n = (await h.read(b, 0, b.length, 0)).bytesRead;
  } finally {
    await h.close();
  }
  return ggufMetadata(b.subarray(0, n));
}
export function ggufMetadata(b, architectureOnly = false) {
  let at = 0,
    values = {};
  const take = (n) => {
      if (!Number.isSafeInteger(n) || n < 0 || at + n > b.length)
        throw Error("Metadata limit");
      const v = b.subarray(at, at + n);
      at += n;
      return v;
    },
    u32 = () => take(4).readUInt32LE(),
    u64 = () => Number(take(8).readBigUInt64LE()),
    str = () => take(u64()).toString("utf8");
  const val = (t, keep = false, depth = 0) => {
    if (depth > 2) throw Error("Invalid metadata");
    if (t === 8) {
      const len = u64();
      const v = take(len);
      return keep ? v.toString("utf8") : undefined;
    }
    if (t === 9) {
      const subtype = u32(),
        count = u64();
      if (count > 1000000) throw Error("Metadata limit");
      for (let i = 0; i < count; i++) val(subtype, false, depth + 1);
      return;
    }
    const sizes = {
        0: 1,
        1: 1,
        2: 2,
        3: 2,
        4: 4,
        5: 4,
        6: 4,
        7: 1,
        10: 8,
        11: 8,
        12: 8,
      },
      size = sizes[t];
    if (!size) throw Error("Invalid metadata");
    const v = take(size);
    if (!keep) return;
    return t === 4
      ? v.readUInt32LE()
      : t === 5
        ? v.readInt32LE()
        : t === 10
          ? Number(v.readBigUInt64LE())
          : t === 11
            ? Number(v.readBigInt64LE())
            : undefined;
  };
  try {
    if (take(4).toString() !== "GGUF" || ![2, 3].includes(u32())) return {};
    u64();
    const count = u64();
    if (count > 10000) return {};
    for (let i = 0; i < count; i++) {
      const key = str(),
        type = u32(),
        keep =
          key === "general.architecture" ||
          /\.(?:context_length|block_count|embedding_length|head_count|head_count_kv)$/.test(
            key,
          ),
        v = val(type, keep);
      if (key === "general.architecture" && typeof v === "string") {
        values.architecture = v;
        if (architectureOnly) return values;
      }
      if (keep && Number.isFinite(v)) values[key.split(".").at(-1)] = v;
    }
  } catch {}
  return values;
}
export async function modelContextProfile(model) {
  let config = {};
  try {
    config =
      model.format === "MLX"
        ? JSON.parse(await fs.readFile(model.path + "/config.json", "utf8"))
        : await ggufContextConfig(model.path);
  } catch {}
  return contextProfile(config, model);
}
