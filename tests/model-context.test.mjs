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
test("automatic context respects trained limit, KV memory and conservative qualification cap", () => {
  assert.equal(
    contextProfile(cfg, { memoryGB: 8 }, { memoryGB: 64 }).contextTokens,
    32768,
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
