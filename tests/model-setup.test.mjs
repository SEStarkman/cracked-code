import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

test("one-click setup resolves a pinned conversion of the same model and only installs a fitting edition", async (t) => {
  const root = await fs.mkdtemp(path.resolve(".tmp", "cc-setup-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = "upstream/example",
    candidate = "converter/example-gguf",
    rev = "1".repeat(40);
  const lineage = "base_model:quantized:" + repo;
  const source = {
    id: repo,
    sha: rev,
    pipeline_tag: "text-generation",
    siblings: [],
  };
  const derived = {
    id: candidate,
    sha: rev,
    tags: ["gguf", lineage],
    pipeline_tag: "text-generation",
    cardData: { base_model: repo },
    gguf: { architecture: "llama" },
    siblings: [1, 32].map((n) => ({
      rfilename: n + ".gguf",
      lfs: { size: n * 1024 ** 3, sha256: "b".repeat(64) },
    })),
  };
  const unrelated = {
    ...derived,
    id: "other/merged",
    cardData: { base_model: [repo, "other/model"] },
  };
  const mock = (file, namedExports) =>
    t.mock.module("../server/" + file + ".mjs", { namedExports });
  let memoryGB = 16,
    plan;
  mock("models", { modelsDir: root });
  mock("repository-files", {
    repositoryMetadata: async (id, revision) => {
      if (id === repo) return source;
      assert.equal(revision, rev);
      return id === candidate ? derived : unrelated;
    },
    repositoryAccess: async () => null,
  });
  mock("state", { state: { offline: false } });
  mock("hub", {
    hub: async () => Response.json([unrelated, derived]),
    small: async () => assert.fail(),
    urlFor: () => "",
  });
  mock("hardware", {
    supportsCodingRuntime: () => true,
    hardwareInfo: () => ({
      platform: "darwin",
      arch: "arm64",
      osMajor: 25,
      memoryGB,
    }),
    diskInfo: async () => ({ availableBytes: 1e12 }),
    assessHardware: (hardware, bytes) => ({
      compatible: bytes / 1024 ** 3 < hardware.memoryGB,
      unavailable:
        bytes / 1024 ** 3 >= hardware.memoryGB ? "Insufficient memory" : null,
    }),
  });
  mock("media-model-library", {
    mediaLibraryRepository: () => assert.fail(),
    mediaLibraryInstall: () => assert.fail(),
  });
  mock("native-media", { nativeMediaInstall: () => assert.fail() });
  mock("assets", { assetStatus: async () => ({ runtime: true }) });
  mock("model-library", {
    libraryPlan: async (input) => {
      plan = input;
      return { compatible: true, id: "plan" };
    },
    libraryInstall: async (id) => {
      assert.equal(id, "plan");
      return { status: "downloading" };
    },
  });
  const { setupRepository, matchingConversion } =
    await import("../server/model-setup.mjs");
  assert.equal(matchingConversion(unrelated, repo, source.pipeline_tag), false);
  assert.equal(
    matchingConversion(
      { ...derived, pipeline_tag: "image-text-to-text" },
      repo,
      source.pipeline_tag,
    ),
    false,
  );
  const setup = await setupRepository({ repo });
  assert.equal(setup.source, candidate);
  assert.deepEqual(plan, {
    repo: candidate,
    revision: rev,
    format: "GGUF",
    filename: "1.gguf",
    projector: undefined,
  });
  // A size chosen in the list is used as is, or refused; never swapped.
  plan = null;
  const chosen = { repo: candidate, revision: rev };
  await setupRepository({ ...chosen, filename: "1.gguf" });
  assert.equal(plan.filename, "1.gguf");
  plan = null;
  await assert.rejects(
    setupRepository({ ...chosen, filename: "32.gguf" }),
    /Insufficient memory/,
  );
  await assert.rejects(
    setupRepository({ ...chosen, filename: "2.gguf" }),
    /listed sizes/,
  );
  assert.equal(plan, null);
  memoryGB = 0;
  await assert.rejects(setupRepository({ repo }), /Insufficient memory/);
  assert.equal(plan, null);
});
