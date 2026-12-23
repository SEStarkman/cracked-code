import crypto from "node:crypto";
import { validHubRepo } from "./hub-access.mjs";
import fs from "node:fs/promises";
import { safeModelFile } from "./model-files.mjs";
import { urlFor } from "./hub.mjs";
const signatures = JSON.parse(
  await fs.readFile(
    new URL("./media-pipeline-signatures.json", import.meta.url),
    "utf8",
  ),
);
export const mediaRecipes = JSON.parse(
  await fs.readFile(
    new URL("./native-media-catalog.json", import.meta.url),
    "utf8",
  ),
);
// Match the selected repository by content. A recipe can use a pinned native
// conversion of a known source checkpoint and companions from another publisher.
export function catalogMediaVariant(pack, repo, siblings) {
  if (!pack) return null;
  const expected = pack.files.filter((f) => f.repo === repo);
  if (pack.sourceWeights?.repo === repo) expected.push(pack.sourceWeights);
  if (
    !expected.length ||
    !expected.every((file) =>
      siblings.some(
        (f) =>
          f.rfilename === file.filename &&
          f.lfs?.size === file.size &&
          f.lfs.sha256 === file.sha256,
      ),
    )
  )
    return null;
  return {
    filename: pack.files.find((f) => f.role === "diffusion").filename,
    pack: { ...pack, pipeline: pack.id },
    catalog: true,
  };
}
const managedRuntime = JSON.parse(
  await fs.readFile(new URL("./media-runtime.json", import.meta.url), "utf8"),
);
// Keep compressed downloads plus a conservative extraction budget; this is an estimate.
export const mediaToolsDiskBytes =
  3 *
  (managedRuntime.python.size +
    managedRuntime.packages.reduce((n, p) => n + p.size, 0));
export const mediaRepo = validHubRepo;
const checkpointFamilies = {
  sd15: {
    engine: "Stable Diffusion 1.5 · Metal",
    estimatedMemoryGB: 6,
    signature:
      "8e8d6cbf0f475d8c4e0f09425d2e08c7c606619f2858f1c4c99fca680f71cb86",
  },
  sdxl: {
    engine: "Stable Diffusion XL · Metal",
    estimatedMemoryGB: 12,
    signature:
      "86cf6d3f7093af33378508dadac6d0d40b12a8e54864220b1d320d5d8577f854",
  },
};
const layoutHash = (pairs) =>
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify(pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    )
    .digest("hex");
export function checkpointFamily(bytes, fileSize) {
  if (bytes.length < 8) return null;
  const length = Number(bytes.readBigUInt64LE());
  if (length < 2 || length > bytes.length - 8) return null;
  const header = JSON.parse(bytes.subarray(8, 8 + length).toString("utf8"));
  const pairs = [];
  for (const [name, tensor] of Object.entries(header)) {
    if (
      !/^(model\.diffusion_model\.|first_stage_model\.|cond_stage_model\.|conditioner\.embedders\.)/.test(
        name,
      ) ||
      name.endsWith("position_ids")
    )
      continue;
    const width = { F16: 2, F32: 4, BF16: 2 }[tensor.dtype];
    if (
      !width ||
      !Array.isArray(tensor.shape) ||
      !tensor.shape.every((n) => Number.isSafeInteger(n) && n > 0)
    )
      return null;
    const [start, end] = tensor.data_offsets || [];
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end > fileSize - length - 8 ||
      end - start !== width * tensor.shape.reduce((a, b) => a * b, 1)
    )
      return null;
    pairs.push([name, tensor.shape]);
  }
  const digest = layoutHash(pairs);
  return (
    Object.keys(checkpointFamilies).find(
      (key) => checkpointFamilies[key].signature === digest,
    ) || null
  );
}
export function imageGGUFFamily(layout) {
  const entries = Object.entries(layout);
  const prefix = "model.diffusion_model.";
  if (entries.length && entries.every(([name]) => name.startsWith(prefix)))
    layout = Object.fromEntries(
      entries.map(([name, dims]) => [name.slice(prefix.length), dims]),
    );
  if (kleinLayoutSupported(layout)) return "klein";
  return layoutHash(Object.entries(layout)) ===
    "834f5b23af808634d73c06de48116527af4e1396a2b1eef4b573827f60b49400"
    ? "qwen-image-21"
    : null;
}
function familyRecipe(pipeline) {
  if (Object.hasOwn(checkpointFamilies, pipeline))
    return {
      ...checkpointFamilies[pipeline],
      kind: "image",
      files: [{ role: "checkpoint" }],
    };
  if (["klein", "qwen-image-21", "ltx"].includes(pipeline))
    return mediaRecipes.find((p) => p.id === pipeline);
}
const memoryEstimate = (base, files) =>
  Math.max(
    base.estimatedMemoryGB,
    Math.ceil(
      (files.reduce((n, f) => n + f.size, 0) / 1024 ** 3) * 1.3 +
        (base.files.length === 1 ? 2 : 8),
    ),
  );
// Parse only the bounded GGUF header. Tensor names and dimensions, not names on the Hub,
// establish whether a conversion matches the pipeline whose dependencies we supply.
export function ggufTensorLayout(bytes) {
  let offset = 0;
  const take = (n) => {
    if (!Number.isSafeInteger(n) || n < 0 || offset + n > bytes.length)
      throw Error("GGUF header exceeds inspection limit");
    const b = bytes.subarray(offset, offset + n);
    offset += n;
    return b;
  };
  const u32 = () => take(4).readUInt32LE(),
    u64 = () => {
      const n = Number(take(8).readBigUInt64LE());
      if (!Number.isSafeInteger(n)) throw Error("Invalid GGUF count");
      return n;
    },
    str = () => take(u64()).toString("utf8");
  if (take(4).toString() !== "GGUF" || ![2, 3].includes(u32()))
    throw Error("Unsupported GGUF header");
  const count = u64(),
    metadata = u64();
  if (count > 50000 || metadata > 10000)
    throw Error("GGUF header is too large");
  const value = (t, depth = 0) => {
    if (depth > 2) throw Error("Invalid GGUF metadata");
    if (t === 8) {
      str();
      return;
    }
    if (t === 9) {
      const type = u32(),
        n = u64();
      if (n > 100000) throw Error("GGUF metadata is too large");
      for (let i = 0; i < n; i++) value(type, depth + 1);
      return;
    }
    const size = {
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
    }[t];
    if (!size) throw Error("Invalid GGUF metadata");
    take(size);
  };
  for (let i = 0; i < metadata; i++) {
    str();
    value(u32());
  }
  const tensors = Object.create(null);
  for (let i = 0; i < count; i++) {
    const name = str(),
      n = u32();
    if (n > 5 || Object.hasOwn(tensors, name))
      throw Error("Invalid tensor layout");
    const dimensions = Array.from({ length: n }, u64),
      type = u32();
    u64();
    if (![0, 1, 2, 3, 6, 7, 8, 10, 11, 12, 13, 14, 30].includes(type))
      throw Error("This quantization needs another runtime");
    tensors[name] = dimensions;
  }
  return tensors;
}
export function kleinLayoutSupported(tensors) {
  const expected = signatures.klein.tensors;
  return (
    Object.keys(tensors).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([name, dims]) => JSON.stringify(tensors[name]) === JSON.stringify(dims),
    )
  );
}
export function ltxConfigSupported(config, split, quantization) {
  return (
    config?.model_version === "2.3.0" &&
    config.model_type === "AudioVideo" &&
    config.num_attention_heads === 32 &&
    config.attention_head_dim === 128 &&
    config.in_channels === 128 &&
    config.out_channels === 128 &&
    config.num_layers === 48 &&
    config.cross_attention_dim === 4096 &&
    config.audio_num_attention_heads === 32 &&
    config.audio_attention_head_dim === 64 &&
    config.audio_cross_attention_dim === 2048 &&
    split?.format === "split" &&
    split.model_version === "2.3.0" &&
    split.transformer_variants?.includes("distilled") &&
    quantization?.bits === 4 &&
    quantization?.group_size === 64 &&
    quantization?.only_transformer_blocks === true
  );
}
export function mediaArtifact(repo, revision, f, filename = f.rfilename) {
  if (
    !mediaRepo(repo) ||
    !safeModelFile(f.rfilename) ||
    !safeModelFile(filename) ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    !Number.isSafeInteger(f.lfs?.size) ||
    f.lfs.size <= 0 ||
    !/^[a-f0-9]{64}$/.test(f.lfs?.sha256 || "")
  )
    throw Error("Complete file sizes and SHA-256 hashes are required");
  return {
    repo,
    revision,
    filename,
    role: filename,
    size: f.lfs.size,
    sha256: f.lfs.sha256,
    url: urlFor(repo, revision, f.rfilename),
  };
}
export function mediaPack({ repo, revision, pipeline, weights, license }) {
  const base = familyRecipe(pipeline);
  if (!base) throw Error("Unsupported media pipeline");
  const files = base.files.map((a) =>
    base.kind === "image" && ["checkpoint", "diffusion"].includes(a.role)
      ? { ...weights, role: a.role }
      : pipeline === "ltx" &&
          a.filename === "ltx/transformer-distilled.safetensors"
        ? { ...weights, filename: a.filename, role: a.role }
        : { ...a },
  );
  return {
    pipeline,
    kind: base.kind,
    engine: base.engine,
    name: repo.split("/").at(-1),
    source: "https://huggingface.co/" + repo,
    repo,
    revision,
    license,
    files,
    size: files.reduce((n, f) => n + f.size, 0),
    estimatedMemoryGB: memoryEstimate(base, files),
  };
}
// Prefer the common balanced GGUF edition when the engine can load several.
export function compareMediaVariants(a, b) {
  const preferred = (v) =>
    Number(/(?:^|[-_.])q4_k(?:_m)?\.gguf$/i.test(v.filename));
  return (
    Number(!!b.installed) - Number(!!a.installed) ||
    preferred(b) - preferred(a) ||
    b.size - a.size
  );
}
export function mediaCompatibility(
  pack,
  {
    hardware,
    diskBytes = Infinity,
    codingMemoryGB = 0,
    downloadBytes = pack.size,
    setupBytes = pack.pipeline === "ltx" ? mediaToolsDiskBytes : 0,
  } = {},
) {
  const memoryGB = pack.estimatedMemoryGB,
    budgetGB = Math.max(
      0,
      hardware.memoryGB - Math.max(4, hardware.memoryGB * 0.2) - codingMemoryGB,
    );
  const platform =
    hardware.platform === "darwin" &&
    hardware.arch === "arm64" &&
    hardware.osMajor >= 25;
  const status = !platform
    ? "unsupported"
    : memoryGB > budgetGB
      ? "too-large"
      : downloadBytes + setupBytes + 1024 ** 3 > diskBytes
        ? "disk"
        : "fits";
  return {
    status,
    label:
      status === "fits"
        ? "Should run on this computer"
        : status === "too-large"
          ? "Does not fit"
          : status === "disk"
            ? "Not enough disk space"
            : "Not supported on this computer",
    reason: !platform
      ? "Native media requires Apple silicon and macOS 26 or later"
      : memoryGB > budgetGB
        ? "Insufficient memory after reserving space for macOS and the active coding model"
        : status === "disk"
          ? "Free disk space before downloading"
          : null,
    memoryGB,
    budgetGB: Math.round(budgetGB * 10) / 10,
    size: pack.size,
    downloadBytes,
    setupBytes,
    estimated: true,
    pipeline: pack.pipeline,
  };
}
export function validMediaPack(p) {
  const base = familyRecipe(p?.pipeline);
  if (
    !base ||
    !/^media-[a-f0-9]{24}$/.test(p.id || "") ||
    p.kind !== base.kind ||
    !mediaRepo(p.repo) ||
    !/^[a-f0-9]{40}$/.test(p.revision || "") ||
    !Array.isArray(p.files) ||
    p.files.length !== base.files.length ||
    !Number.isFinite(p.estimatedMemoryGB) ||
    p.estimatedMemoryGB !== memoryEstimate(base, p.files)
  )
    return false;
  return (
    p.files.every(
      (a) =>
        safeModelFile(a.filename) &&
        mediaRepo(a.repo) &&
        /^[a-f0-9]{40}$/.test(a.revision || "") &&
        Number.isSafeInteger(a.size) &&
        a.size > 0 &&
        /^[a-f0-9]{64}$/.test(a.sha256 || "") &&
        (() => {
          try {
            const u = new URL(a.url);
            return (
              u.origin === "https://huggingface.co" &&
              u.pathname.startsWith(
                "/" + a.repo + "/resolve/" + a.revision + "/",
              ) &&
              !u.search &&
              !u.hash
            );
          } catch {
            return false;
          }
        })(),
    ) &&
    new Set(p.files.map((a) => a.filename)).size === p.files.length &&
    p.size === p.files.reduce((s, a) => s + a.size, 0) &&
    base.files.every((a) => {
      const f = p.files.find((f) => f.role === a.role);
      const replaced =
        base.kind === "image"
          ? ["diffusion", "checkpoint"].includes(a.role)
          : a.filename === "ltx/transformer-distilled.safetensors";
      return (
        f &&
        (replaced
          ? f.repo === p.repo &&
            f.revision === p.revision &&
            (base.kind === "image"
              ? f.url === urlFor(p.repo, p.revision, f.filename) &&
                (a.role === "checkpoint" ? /\.safetensors$/i : /\.gguf$/i).test(
                  f.filename,
                )
              : f.filename === a.filename)
          : ["filename", "repo", "revision", "size", "sha256", "url"].every(
              (k) => f[k] === a[k],
            ))
      );
    })
  );
}

export function mediaTaskMatches(meta, task) {
  const kinds =
    task === "image"
      ? ["text-to-image", "image-to-image"]
      : ["text-to-video", "image-to-video"];
  if (meta.pipeline_tag) return kinds.includes(meta.pipeline_tag);
  if (meta.tags?.some((t) => kinds.includes(t))) return true;
  const names = (meta.siblings || []).map((f) => f.rfilename);
  return task === "video"
    ? meta.tags?.includes("AudioVideo") ||
        (names.includes("split_model.json") &&
          names.includes("transformer-distilled.safetensors"))
    : names.some((n) => /klein.*4b.*\.gguf$/i.test(n));
}
