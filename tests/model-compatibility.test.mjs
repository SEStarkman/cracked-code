import test from "node:test";
import assert from "node:assert/strict";
import {
  discoveryCompatibility,
  weightBits,
} from "../server/model-compatibility.mjs";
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
  assert.deepEqual(
    r.choices.map((c) => [c.filename, c.bits, !c.unavailable]),
    [
      ["model-Q4.gguf", 4, true],
      ["model-Q8.gguf", 8, false],
    ],
  );
  assert.match(r.choices[1].unavailable, /Needs about .* GB of memory/);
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
    "incomplete",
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
test("speculative draft helpers and partial uploads never stand in for the model", () => {
  const big = {
    gguf: { architecture: "qwen3" },
    siblings: [
      weight("Model-DSpark-BF16.gguf", 6),
      weight("MTP/mtp-Model-Q8_0.gguf", 2),
      weight("mtp-Model-Q4_0.gguf", 1),
      weight("Model-Q4-00001-of-00003.gguf", 40),
      weight("Model-Q4-00002-of-00003.gguf", 40),
    ],
  };
  const partial = discoveryCompatibility(big, { format: "GGUF", hardware });
  assert.equal(partial.status, "incomplete");
  assert.equal(partial.label, "Upload incomplete");
  big.siblings.push(weight("Model-Q4-00003-of-00003.gguf", 40));
  const whole = discoveryCompatibility(big, { format: "GGUF", hardware });
  assert.equal(whole.status, "too-large");
  assert.equal(whole.label, "Not enough memory");
  assert.equal(whole.filename, "Model-Q4-00001-of-00003.gguf");
  assert.equal(
    discoveryCompatibility(
      { gguf: { architecture: "dflash" }, siblings: [weight("m.gguf", 1)] },
      { format: "GGUF", hardware },
    ).label,
    "Helper model only",
  );
});
test("the default size is four to eight bits even when much larger files fit", () => {
  const big = { ...hardware, memoryGB: 512, freeGB: 400 };
  const pick = (...siblings) =>
    discoveryCompatibility(
      { gguf: { architecture: "qwen3" }, siblings },
      { format: "GGUF", hardware: big },
    ).filename;
  assert.equal(
    pick(
      weight("m-Q2_K.gguf", 10),
      weight("m-Q4_K_S.gguf", 15),
      weight("m-Q4_K_M.gguf", 16),
      weight("m-Q8_0.gguf", 30),
      weight("m-BF16.gguf", 60),
    ),
    "m-Q4_K_M.gguf",
  );
  // Small models are still fast at eight bits.
  assert.equal(
    pick(weight("m-Q4_K_M.gguf", 2), weight("m-Q8_0.gguf", 4)),
    "m-Q8_0.gguf",
  );
  assert.equal(
    pick(weight("m-Q2_K.gguf", 10), weight("m-BF16.gguf", 60)),
    "m-Q2_K.gguf",
  );
  assert.equal(pick(weight("m-F16.gguf", 60)), "m-F16.gguf");
  assert.equal(
    pick(weight("MTP/mtp-m-Q8_0.gguf", 2), weight("m-MTP-Q4_K_M.gguf", 16)),
    "m-MTP-Q4_K_M.gguf",
  );
  assert.deepEqual(
    [
      "m-IQ3_XS.gguf",
      "m-MXFP4.gguf",
      "m-BF16.gguf",
      "UD-Q4_K_XL/m-00001-of-00002.gguf",
      "Qwen3-8B.gguf",
    ].map(weightBits),
    [3, 4, 16, 4, null],
  );
});
