import test from "node:test";
import assert from "node:assert/strict";
import { discoveryCompatibility } from "../server/model-compatibility.mjs";
const sha = "a".repeat(64),
  GiB = 1024 ** 3,
  hardware = {
    platform: "darwin",
    arch: "arm64",
    osMajor: 25,
    memoryGB: 16,
    freeGB: 8,
  };
const weight = (name, gb) => ({
  rfilename: name,
  lfs: { size: gb * GiB, sha256: sha },
});
test("hardware discovery selects a fitting complete quantization instead of summing alternative weights", () => {
  const meta = {
    gguf: { architecture: "qwen3" },
    siblings: [weight("model-Q4.gguf", 5), weight("model-Q8.gguf", 20)],
  };
  const r = discoveryCompatibility(meta, { format: "GGUF", hardware });
  assert.equal(r.status, "fits");
  assert.equal(r.filename, "model-Q4.gguf");
  assert.equal(r.variants, 2);
  assert.ok(r.memoryGB < hardware.memoryGB);
});
test("unknown architectures and missing sizes cannot become compatible by default", () => {
  assert.equal(
    discoveryCompatibility(
      { siblings: [weight("m.gguf", 1)] },
      { format: "GGUF", hardware },
    ).status,
    "unknown",
  );
  assert.equal(
    discoveryCompatibility(
      {
        gguf: { architecture: "brand_new_engine" },
        siblings: [weight("m.gguf", 1)],
      },
      { format: "GGUF", hardware },
    ).status,
    "unsupported",
  );
  assert.equal(
    discoveryCompatibility(
      { gguf: { architecture: "qwen3" }, siblings: [{ rfilename: "m.gguf" }] },
      { format: "GGUF", hardware },
    ).status,
    "unknown",
  );
});
test("hardware flags cover RAM, disk, incomplete shards and unsupported execution platform", () => {
  const meta = {
    gguf: { architecture: "qwen3" },
    siblings: [weight("m.gguf", 20)],
  };
  assert.equal(
    discoveryCompatibility(meta, { format: "GGUF", hardware }).status,
    "too-large",
  );
  meta.siblings = [weight("m.gguf", 2)];
  assert.equal(
    discoveryCompatibility(meta, { format: "GGUF", hardware, diskBytes: GiB })
      .status,
    "disk",
  );
  assert.equal(
    discoveryCompatibility(meta, {
      format: "GGUF",
      hardware: { ...hardware, arch: "ia32" },
    }).status,
    "unsupported",
  );
  meta.siblings = [weight("m-00001-of-00002.gguf", 2)];
  assert.equal(
    discoveryCompatibility(meta, { format: "GGUF", hardware }).status,
    "unknown",
  );
});
test("MLX sums all shards, checks real architecture/quantization and keeps unknowns out of fit results", () => {
  const meta = {
      siblings: [
        weight("model-00001-of-00002.safetensors", 7),
        weight("model-00002-of-00002.safetensors", 7),
      ],
    },
    config = { model_type: "qwen3", quantization: { bits: 4 } };
  assert.equal(
    discoveryCompatibility(meta, { format: "MLX", config, hardware }).status,
    "too-large",
  );
  assert.equal(
    discoveryCompatibility(meta, { format: "MLX", hardware }).status,
    "unknown",
  );
  assert.equal(
    discoveryCompatibility(meta, {
      format: "MLX",
      config: { model_type: "not_supported" },
      hardware,
    }).status,
    "unsupported",
  );
  assert.equal(
    discoveryCompatibility(
      { ...meta, gated: "manual" },
      { format: "MLX", config, hardware },
    ).status,
    "access",
  );
});
