import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  ggufTensorLayout,
  kleinLayoutSupported,
  imageGGUFFamily,
  ltxConfigSupported,
  mediaPack,
  mediaCompatibility,
  validMediaPack,
  mediaArtifact,
} from "../server/media-pipelines.mjs";
const signatures = JSON.parse(
  await fs.readFile(
    new URL("../server/media-pipeline-signatures.json", import.meta.url),
    "utf8",
  ),
);
const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  },
  u64 = (n) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  },
  str = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
function header(tensors, type = 8) {
  return Buffer.concat([
    Buffer.from("GGUF"),
    u32(3),
    u64(Object.keys(tensors).length),
    u64(0),
    ...Object.entries(tensors).map(([name, dims]) =>
      Buffer.concat([
        str(name),
        u32(dims.length),
        ...dims.map(u64),
        u32(type),
        u64(0),
      ]),
    ),
  ]);
}
const repo = "example/new-release",
  revision = "a".repeat(40),
  sha = "b".repeat(64),
  hardware = { platform: "darwin", arch: "arm64", osMajor: 25, memoryGB: 64 };
const weight = {
  rfilename: "flux-klein-4b-Q4_0.gguf",
  lfs: { size: 2 * 1024 ** 3, sha256: sha },
};
test("media compatibility checks actual GGUF tensors and bounds, not the model name", () => {
  assert.ok(
    kleinLayoutSupported(ggufTensorLayout(header(signatures.klein.tensors))),
  );
  const prefixed = Object.fromEntries(
    Object.entries(signatures.klein.tensors).map(([k, v]) => [
      "model.diffusion_model." + k,
      v,
    ]),
  );
  assert.equal(imageGGUFFamily(prefixed), "klein");
  delete prefixed[Object.keys(prefixed)[0]];
  assert.equal(imageGGUFFamily(prefixed), null);
  const wrong = structuredClone(signatures.klein.tensors);
  wrong[Object.keys(wrong)[0]][0]++;
  assert.equal(kleinLayoutSupported(ggufTensorLayout(header(wrong))), false);
  assert.equal(kleinLayoutSupported({ a: [128] }), false);
  assert.throws(
    () => ggufTensorLayout(header(signatures.klein.tensors).subarray(0, 60)),
    /limit/,
  );
  assert.throws(
    () => ggufTensorLayout(header(signatures.klein.tensors, 999)),
    /quantization/,
  );
  assert.throws(
    () =>
      ggufTensorLayout(
        Buffer.concat([Buffer.from("GGUF"), u32(3), u64(1000000), u64(0)]),
      ),
    /large/,
  );
});
test("media recipes include pinned companions and reject substituted dependencies", () => {
  const pack = mediaPack({
    repo,
    revision,
    pipeline: "klein",
    weights: mediaArtifact(repo, revision, weight),
  });
  pack.id = "media-" + "a".repeat(24);
  assert.equal(pack.files.length, 3);
  assert.ok(validMediaPack(pack));
  assert.equal(
    pack.files.find((f) => f.role === "llm").repo,
    "unsloth/Qwen3-4B-GGUF",
  );
  const invalid = structuredClone(pack);
  invalid.files[1].sha256 = sha;
  assert.equal(validMediaPack(invalid), false);
  const traversal = structuredClone(pack);
  traversal.files[0].filename = "../outside.gguf";
  assert.equal(validMediaPack(traversal), false);
  const host = structuredClone(pack);
  host.files[0].url = "https://attacker.example/model";
  assert.equal(validMediaPack(host), false);
  assert.throws(
    () => mediaArtifact(repo, revision, { ...weight, lfs: { size: 100 } }),
    /SHA-256/,
  );
});
test("media estimates reserve OS and coding-model memory and enforce media OS minimum", () => {
  const pack = mediaPack({
    repo,
    revision,
    pipeline: "klein",
    weights: mediaArtifact(repo, revision, weight),
  });
  assert.equal(mediaCompatibility(pack, { hardware }).status, "fits");
  assert.equal(
    mediaCompatibility(pack, { hardware: { ...hardware, memoryGB: 16 } })
      .status,
    "too-large",
  );
  assert.equal(
    mediaCompatibility(pack, { hardware, codingMemoryGB: 40 }).status,
    "too-large",
  );
  assert.equal(
    mediaCompatibility(pack, { hardware, diskBytes: 1 }).status,
    "disk",
  );
  assert.equal(
    mediaCompatibility(pack, { hardware: { ...hardware, osMajor: 24 } }).status,
    "unsupported",
  );
});
test("LTX requires the complete supported distilled config and quantization", () => {
  const cfg = {
    model_version: "2.3.0",
    model_type: "AudioVideo",
    num_attention_heads: 32,
    attention_head_dim: 128,
    in_channels: 128,
    out_channels: 128,
    num_layers: 48,
    cross_attention_dim: 4096,
    audio_num_attention_heads: 32,
    audio_attention_head_dim: 64,
    audio_cross_attention_dim: 2048,
  };
  const split = {
      format: "split",
      model_version: "2.3.0",
      transformer_variants: ["distilled"],
    },
    quant = { bits: 4, group_size: 64, only_transformer_blocks: true };
  assert.ok(ltxConfigSupported(cfg, split, quant));
  assert.equal(
    ltxConfigSupported({ ...cfg, num_layers: 24 }, split, quant),
    false,
  );
  assert.equal(ltxConfigSupported(cfg, split, { ...quant, bits: 3 }), false);
  assert.equal(
    ltxConfigSupported(cfg, { ...split, transformer_variants: ["dev"] }, quant),
    false,
  );
});
test("live media feed preserves popularity, excludes unknown pipelines from fit filter, and works offline", async (t) => {
  const temp = await fs.mkdtemp(
      path.join(os.tmpdir(), "crackedcode-media-library-"),
    ),
    state = { offline: false };
  t.mock.module("../server/media.mjs", { namedExports: { mediaDir: temp } });
  t.mock.module("../server/state.mjs", { namedExports: { state } });
  t.mock.module("../server/models.mjs", {
    namedExports: { modelStatus: () => ({}), getModel: async () => null },
  });
  t.mock.module("../server/hardware.mjs", {
    namedExports: {
      hardwareInfo: () => hardware,
      diskInfo: async () => ({ availableBytes: 1024 ** 4 }),
    },
  });
  t.mock.module("../server/native-media.mjs", {
    namedExports: {
      nativeMediaStatus: async () => ({ available: true, packs: [] }),
    },
  });
  t.mock.module("../server/media-runtime.mjs", {
    namedExports: { mediaRuntimeStatus: async () => ({ ready: false }) },
  });
  const old = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls++;
    const u = new URL(input);
    if (u.pathname.includes("/resolve/"))
      return new Response(header(signatures.klein.tensors));
    if (u.pathname.includes("/revision/"))
      return new Response(
        JSON.stringify({
          sha: revision,
          siblings: u.pathname.includes("new-release")
            ? [weight]
            : [{ rfilename: "adapter_config.json" }],
          tags: [],
        }),
      );
    return new Response(
      JSON.stringify([
        { id: repo, sha: revision, downloads: 90, createdAt: "2026-01-01" },
        {
          id: "example/adapter",
          sha: revision,
          downloads: 100,
          createdAt: "2026-02-01",
        },
      ]),
    );
  };
  try {
    const { mediaLibrarySearch, mediaLibraryRepository } =
      await import("../server/media-model-library.mjs");
    const all = await mediaLibrarySearch({
      task: "image",
      sort: "popular",
      source: "all",
      limit: 2,
    });
    assert.equal(all.entries[0].repo, "example/adapter");
    assert.equal(all.entries[0].compatibility.status, "unsupported");
    assert.equal(
      all.entries.find((e) => e.repo === repo).compatibility.status,
      "fits",
    );
    const fit = await mediaLibrarySearch({
      task: "image",
      sort: "popular",
      source: "all",
      limit: 2,
      fit: "fits",
    });
    assert.deepEqual(
      fit.entries.map((e) => e.repo),
      [repo],
    );
    const details = await mediaLibraryRepository({
      repo,
      revision,
      task: "image",
    });
    assert.equal(details.variants[0].files, 3);
    assert.equal(details.variants[0].compatible, true);
    const prior = calls;
    const working = globalThis.fetch;
    globalThis.fetch = async () => {
      throw Error("Could not reach Hugging Face");
    };
    const cached = await mediaLibrarySearch({
      task: "image",
      sort: "popular",
      source: "all",
      limit: 2,
      fit: "fits",
      fresh: true,
    });
    globalThis.fetch = working;
    assert.equal(cached.cached, true);
    assert.equal(calls, prior);
    assert.equal(cached.entries.length, 1);
    await assert.rejects(
      mediaLibrarySearch({ task: "audio" }),
      /Invalid media/,
    );
  } finally {
    globalThis.fetch = old;
    await fs.rm(temp, { recursive: true, force: true });
  }
});
test("generation categories exclude chat vision models and recognize untagged supported conversions", async () => {
  const { mediaTaskMatches } = await import("../server/media-pipelines.mjs");
  assert.equal(
    mediaTaskMatches(
      { pipeline_tag: "image-text-to-text", tags: ["mlx"] },
      "image",
    ),
    false,
  );
  assert.equal(
    mediaTaskMatches({ pipeline_tag: "text-generation" }, "video"),
    false,
  );
  assert.equal(
    mediaTaskMatches({ pipeline_tag: "text-to-image" }, "image"),
    true,
  );
  assert.equal(
    mediaTaskMatches(
      {
        siblings: [
          { rfilename: "split_model.json" },
          { rfilename: "transformer-distilled.safetensors" },
        ],
      },
      "video",
    ),
    true,
  );
  assert.equal(
    mediaTaskMatches(
      { siblings: [{ rfilename: "flux-2-klein-4b-Q4_0.gguf" }] },
      "image",
    ),
    true,
  );
});

test("media repair budgets only missing weights plus managed tools and working space", () => {
  const pack = { pipeline: "ltx", size: 30 * 1024 ** 3, estimatedMemoryGB: 64 };
  const env = {
    hardware: { ...hardware, memoryGB: 256 },
    diskBytes: 3 * 1024 ** 3,
  };
  assert.equal(mediaCompatibility(pack, env).status, "disk");
  const repair = mediaCompatibility(pack, {
    ...env,
    downloadBytes: 0,
    setupBytes: 1024 ** 3,
  });
  assert.equal(repair.status, "fits");
  assert.equal(repair.downloadBytes, 0);
  assert.equal(repair.setupBytes, 1024 ** 3);
  assert.equal(
    mediaCompatibility(pack, {
      ...env,
      downloadBytes: 2 * 1024 ** 3,
      setupBytes: 1024 ** 3,
    }).status,
    "disk",
  );
});

test("Qwen discovery requires all pinned components and retains one install across Hub revisions", async () => {
  const { mediaRecipes, catalogMediaVariant } =
    await import("../server/media-pipelines.mjs");
  const pack = mediaRecipes.find((p) => p.id === "qwen-image-21");
  const siblings = [
    ...pack.files.filter((f) => f.repo === pack.repo),
    pack.sourceWeights,
  ].map((f) => ({
    rfilename: f.filename,
    lfs: { size: f.size, sha256: f.sha256 },
  }));
  const v = catalogMediaVariant(pack, pack.repo, siblings);
  assert.equal(v.pack.id, pack.id);
  assert.equal(v.pack.pipeline, pack.id);
  assert.deepEqual(pack.files.map((f) => f.role).sort(), [
    "diffusion",
    "llm",
    "vae",
  ]);
  assert.equal(
    pack.size,
    pack.files.reduce((n, f) => n + f.size, 0),
  );
  assert.equal(catalogMediaVariant(pack, pack.upstreamRepo, siblings), null);
  assert.equal(catalogMediaVariant(pack, pack.repo, siblings.slice(1)), null);
  const conversion = pack.files.find((f) => f.role === "diffusion");
  assert.equal(
    catalogMediaVariant(pack, conversion.repo, [
      { rfilename: conversion.filename, lfs: conversion },
    ]).pack.id,
    pack.id,
  );
  siblings[1].lfs.sha256 = "0".repeat(64);
  assert.equal(catalogMediaVariant(pack, pack.repo, siblings), null);
});
