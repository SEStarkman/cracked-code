import test from "node:test";
import assert from "node:assert/strict";
import { contextProfile } from "../server/model-context.mjs";
const cfg = {
  max_position_embeddings: 131072,
  num_hidden_layers: 32,
  num_attention_heads: 32,
  num_key_value_heads: 8,
  hidden_size: 4096,
};
test("automatic context respects trained limit, KV memory and missing metadata", () => {
  assert.equal(
    contextProfile(cfg, { memoryGB: 8 }, { memoryGB: 64 }).contextTokens,
    131072,
  );
  assert.equal(
    contextProfile(
      { ...cfg, max_position_embeddings: 4096 },
      { memoryGB: 8 },
      { memoryGB: 64 },
    ).contextTokens,
    4096,
  );
  assert.ok(
    contextProfile(cfg, { memoryGB: 9 }, { memoryGB: 16 }).contextTokens <
      32768,
  );
  assert.equal(
    contextProfile({}, { memoryGB: 2 }, { memoryGB: 256 }).contextTokens,
    8192,
  );
  assert.equal(
    contextProfile(
      { text_config: { ...cfg, max_position_embeddings: 16384 } },
      { memoryGB: 28 },
      { memoryGB: 64 },
    ).contextTokens,
    16384,
  );
});

test("full native context when it fits, including mixed attention and non-power-of-two sizes", () => {
  const hybrid = {
    ...cfg,
    max_position_embeddings: 262144,
    num_hidden_layers: 64,
    num_key_value_heads: 4,
    head_dim: 256,
    layer_types: Array.from({ length: 64 }, (_, i) =>
      i % 4 === 3 ? "full_attention" : "linear_attention",
    ),
  };
  const profile = contextProfile(
    { text_config: hybrid },
    { memoryGB: 33 },
    { memoryGB: 256, availableGB: 60 },
  );
  assert.equal(profile.contextTokens, 262144);
  assert.equal(profile.kvMemoryGB, 16);
  assert.equal(profile.contextLimit, null);
  const gguf = {
    context_length: 98000,
    block_count: 64,
    head_count: 24,
    head_count_kv: 4,
    embedding_length: 5120,
    key_length: 256,
    value_length: 256,
  };
  const result = contextProfile(gguf, { memoryGB: 25 }, { memoryGB: 128 });
  assert.equal(result.contextTokens, 98000);
  assert.equal(result.kvMemoryGB, 23.93);
  const mixed = contextProfile(
    { ...gguf, full_attention_interval: 4, state_size: 128 },
    { memoryGB: 25 },
    { memoryGB: 64 },
  );
  assert.equal(mixed.kvMemoryGB, 5.99);
  assert.equal(
    contextProfile(
      { ...hybrid, layer_types: ["linear_attention"] },
      { memoryGB: 33 },
      { memoryGB: 256, availableGB: 60 },
    ).contextLimit,
    "memory",
  );
});

test("Maximum can use extra headroom but respects live RAM, native limits and unknown cache sizes", () => {
  const profile = (availableGB, mode) =>
    contextProfile(cfg, { memoryGB: 12 }, { memoryGB: 32, availableGB }, mode);
  const auto = profile(31, "auto"),
    max = profile(31, "maximum");
  assert.ok(
    auto.contextTokens > 32768 && max.contextTokens > auto.contextTokens,
  );
  assert.equal(max.contextLimit, "memory");
  assert.equal(max.maxContextTokens, 131072);
  assert.equal(
    profile(15, "auto").contextTokens,
    profile(15, "maximum").contextTokens,
  );
  assert.ok(profile(15, "maximum").contextTokens < 10000);
  assert.equal(profile(12, "maximum").contextTokens, 0);
  assert.equal(
    contextProfile(
      { context_length: 131072 },
      { memoryGB: 3 },
      { memoryGB: 64 },
      "maximum",
    ).contextLimit,
    "metadata",
  );
  assert.equal(
    contextProfile({ context_length: 777 }, { memoryGB: 3 }, { memoryGB: 64 })
      .contextTokens,
    777,
  );
});
