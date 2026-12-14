import test from "node:test";
import assert from "node:assert/strict";
import { hubModels, trustedPublisher } from "../server/trusted-publishers.mjs";

const base = (repo) => ["base_model:" + repo, "base_model:quantized:" + repo];

test("labs are trusted; converters only for conversions of a lab's model", () => {
  assert.equal(trustedPublisher("Qwen/Qwen3-8B"), true);
  assert.equal(trustedPublisher("qwen/Qwen3-8B"), true);
  assert.equal(trustedPublisher("random/Qwen3-8B-GGUF"), false);
  assert.equal(
    trustedPublisher({ id: "bartowski/x-GGUF", tags: base("Qwen/x") }),
    true,
  );
  assert.equal(
    trustedPublisher({ id: "bartowski/y-GGUF", tags: base("someone/y") }),
    false,
  );
  assert.equal(trustedPublisher({ id: "unsloth/z-GGUF", tags: [] }), false);
  assert.equal(
    trustedPublisher({
      id: "mlx-community/x-Uncensored-v2-8bit",
      tags: base("Qwen/x"),
    }),
    false,
  );
  assert.equal(trustedPublisher("black-forest-labs/FLUX", "media"), true);
  assert.equal(trustedPublisher("black-forest-labs/FLUX"), false);
});

test("trusted search drops look-alike uploads and keeps newest first", async (t) => {
  const models = [
    { id: "someone/Ergo-GGUF", createdAt: "2026-12-02" },
    { id: "Amazon-FMR/Ergo", createdAt: "2026-12-01" },
    {
      id: "unsloth/Ergo-GGUF",
      createdAt: "2026-12-03",
      tags: base("Amazon-FMR/Ergo"),
    },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json(models));
  const params = new URLSearchParams({ sort: "createdAt", limit: "24" });
  const trusted = await hubModels(params, { kind: "coding", trusted: true });
  assert.deepEqual(
    trusted.models.map((m) => m.id),
    ["unsloth/Ergo-GGUF", "Amazon-FMR/Ergo"],
  );
  const all = await hubModels(params, { kind: "coding", trusted: false });
  assert.equal(all.models.length, 3);
});
