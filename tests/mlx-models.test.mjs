import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { inspectMLX } from "../server/mlx-models.mjs";
test("MLX discovery checks actual architecture and shard completeness rather than names", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "crackedcode-mlx-"));
  try {
    const write = (n, v) => fs.writeFile(path.join(dir, n), JSON.stringify(v));
    await write("config.json", {
      model_type: "qwen3_5",
      vision_config: {},
      quantization: { bits: 4 },
    });
    await write("tokenizer.json", {});
    await write("tokenizer_config.json", {});
    await fs.writeFile(
      path.join(dir, "model-1.safetensors"),
      "test-fixture-weights",
    );
    await write("model.safetensors.index.json", {
      weight_map: { a: "model-1.safetensors", b: "model-2.safetensors" },
    });
    assert.match((await inspectMLX(dir)).unavailable, /missing weight shards/);
    await write("model.safetensors.index.json", {
      weight_map: { a: "../outside.safetensors" },
    });
    assert.match((await inspectMLX(dir)).unavailable, /missing weight shards/);
    await write("model.safetensors.index.json", {
      weight_map: { a: "model-1.safetensors" },
    });
    assert.equal((await inspectMLX(dir)).vision, true);
    await write("config.json", {
      model_type: "unknown_architecture",
      quantization: { bits: 4 },
    });
    assert.match(
      (await inspectMLX(dir)).unavailable,
      /architecture unknown_architecture/,
    );
    await write("config.json", {
      model_type: "qwen3",
      quantization_config: { quant_method: "gptq", bits: 4 },
    });
    assert.equal((await inspectMLX(dir)).format, "Safetensors");
    assert.equal((await inspectMLX(dir)).compatible, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("MLX architecture list comes from the pinned mlx-lm wheel", async () => {
  const read = async (f) =>
    JSON.parse(await fs.readFile(new URL("../server/" + f, import.meta.url)));
  const list = await read("mlx-architectures.json"),
    lock = await read("mlx-runtime.json"),
    wheel = lock.packages.find((p) => p.name === "mlx-lm");
  assert.equal(list.runtime, "mlx-lm " + wheel.version);
  assert.equal(list.sourceSHA256, wheel.sha256);
});
