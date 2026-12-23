import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "crackedcode-library-")),
  state = { offline: true };
await test("library manifest planning and cached discovery", async (t) => {
  t.mock.module("../server/state.mjs", { namedExports: { state } });
  t.mock.module("../server/models.mjs", {
    namedExports: { modelsDir: root, discoverModels: async () => [] },
  });
  const { ggufFiles, mlxFiles, librarySearch, libraryPlan } =
    await import("../server/model-library.mjs");
  const sha = "a".repeat(64),
    rev = "b".repeat(40),
    part = (n) => ({
      rfilename: `model-${String(n).padStart(5, "0")}-of-00002.gguf`,
      lfs: { size: 100, sha256: sha },
    });
  assert.throws(() => ggufFiles([part(1)], part(1).rfilename), /incomplete/);
  assert.equal(ggufFiles([part(1), part(2)], part(1).rfilename).length, 2);
  assert.throws(() => ggufFiles([], "../model.gguf"), /Choose model/);
  assert.throws(
    () => ggufFiles([part(1), part(2)], part(1).rfilename, "../mmproj.gguf"),
    /projector/,
  );
  assert.throws(
    () =>
      mlxFiles([
        {
          rfilename: "model-00001-of-00002.safetensors",
          lfs: { size: 100, sha256: sha },
        },
      ]),
    /shards are missing/,
  );
  assert.throws(
    () =>
      mlxFiles([
        {
          rfilename: "model.safetensors",
          lfs: { size: 100, sha256: "unverified" },
        },
      ]),
    /verified hashes/,
  );
  let calls = 0,
    connected = true;
  const old = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls++;
    if (!connected) throw Error("Could not reach Hugging Face");
    if (String(url).includes("/revision/"))
      return new Response(
        JSON.stringify({
          sha: rev,
          pipeline_tag: "automatic-speech-recognition",
          siblings: [
            { rfilename: "model.gguf", lfs: { size: 100, sha256: sha } },
          ],
        }),
      );
    return new Response(
      JSON.stringify([
        {
          id: "org/new",
          createdAt: "2026-11-27",
          lastModified: "2026-11-27",
          pipeline_tag: "text-generation",
        },
        {
          id: "org/old",
          createdAt: "2026-01-01",
          lastModified: "2026-12-01",
          pipeline_tag: "text-generation",
        },
      ]),
    );
  };
  try {
    // The agent's Web switch is off here; model search must still work.
    const search = { format: "GGUF", source: "all", sort: "latest" };
    const r = await librarySearch(search);
    assert.equal(r.entries[0].repo, "org/new");
    assert.equal(r.cached, false);
    connected = false;
    await librarySearch(search);
    assert.equal(calls, 1);
    const cached = await librarySearch({ ...search, fresh: true });
    assert.equal(cached.cached, true);
    assert.equal(cached.entries[0].repo, "org/new");
    await assert.rejects(
      librarySearch({ query: "not-cached", source: "all" }),
      /Could not reach Hugging Face/,
    );
    connected = true;
    const plan = await libraryPlan({
      repo: "org/audio",
      revision: rev,
      format: "GGUF",
      filename: "model.gguf",
    });
    assert.equal(plan.compatible, false);
    assert.match(plan.unavailable, /task is not supported/);
    await assert.rejects(
      libraryPlan({ repo: "../escape", revision: "main", format: "MLX" }),
      /Invalid model/,
    );
  } finally {
    globalThis.fetch = old;
    await fs.rm(root, { recursive: true, force: true });
  }
});
