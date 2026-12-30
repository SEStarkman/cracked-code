import fs from "node:fs/promises";
import { hardwareInfo } from "./hardware.mjs";

function positive(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

// Two bytes each for FP16 keys and values. Only explicitly identified linear
// attention layers have fixed state instead of a growing KV cache.
export function contextProfile(
  config,
  model,
  hardware = hardwareInfo(),
  mode = "auto",
) {
  const c = config?.text_config || config || {};
  const native =
    positive(c.max_position_embeddings) ??
    positive(c.context_length) ??
    positive(config?.max_position_embeddings) ??
    positive(config?.context_length);
  const layers = positive(c.num_hidden_layers ?? c.block_count);
  const types = c.layer_types;
  const hybridInterval = positive(c.full_attention_interval);
  const hybrid =
    hybridInterval && positive(c.state_size) && hybridInterval <= layers;
  const cachedLayers =
    Array.isArray(types) &&
    types.length === layers &&
    types.every((t) => t === "full_attention" || t === "linear_attention")
      ? types.filter((t) => t === "full_attention").length
      : hybrid
        ? Math.ceil(layers / hybridInterval)
        : layers;
  const heads = positive(c.num_attention_heads ?? c.head_count);
  const kv = positive(c.num_key_value_heads ?? c.head_count_kv) ?? heads;
  const dim =
    positive(c.head_dim) ??
    positive((c.hidden_size ?? c.embedding_length) / heads);
  const key = positive(c.key_length) ?? dim,
    value = positive(c.value_length) ?? key;
  const bytesPerToken = positive(2 * cachedLayers * kv * (key + value));
  // Available RAM is sampled after unloading the previous model. Leave room
  // for the OS, temporary compute buffers and cache allocation overhead.
  const reserve = Math.max(
    3,
    hardware.memoryGB * (mode === "maximum" ? 0.1 : 0.2),
  );
  const capacity = Math.min(
    hardware.memoryGB - reserve,
    hardware.availableGB ?? hardware.freeGB ?? Infinity,
  );
  const cacheGB = Math.max(
    0,
    capacity - (model.memoryGB || 0) - Math.min(2, hardware.memoryGB * 0.05),
  );
  const fit =
    cacheGB <= 0
      ? 0
      : bytesPerToken
        ? Math.floor((cacheGB * 1024 ** 3) / (bytesPerToken * 1.3))
        : 8192;
  const contextTokens = Math.min(native ?? 8192, fit);
  return {
    contextMode: mode,
    contextTokens,
    maxContextTokens: native ?? null,
    contextLimit:
      !native || !bytesPerToken
        ? "metadata"
        : contextTokens < native
          ? "memory"
          : null,
    kvMemoryGB: bytesPerToken
      ? Math.ceil(((contextTokens * bytesPerToken) / 1024 ** 3) * 100) / 100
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
          /\.(?:context_length|block_count|embedding_length|head_count|head_count_kv|key_length|value_length|full_attention_interval|state_size)$/.test(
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
export async function modelContextProfile(model, mode, availableGB) {
  let config = {};
  try {
    config =
      model.format === "MLX"
        ? JSON.parse(await fs.readFile(model.path + "/config.json", "utf8"))
        : await ggufContextConfig(model.path);
  } catch {}
  const profile = contextProfile(
    config,
    model,
    { ...hardwareInfo(), availableGB },
    mode,
  );
  if (profile.contextTokens < 1024)
    throw new Error(
      profile.maxContextTokens && profile.maxContextTokens < 1024
        ? "This model supports fewer than 1,024 context tokens."
        : "Too little memory for this model’s context. Close other apps or choose a smaller model.",
    );
  return profile;
}
