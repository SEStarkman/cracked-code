import test from "node:test";
import assert from "node:assert/strict";
import {
  mediaEngineRequirement,
  mediaRequirements,
} from "../server/media-requirements.mjs";
const env = {
  hardware: { platform: "darwin", arch: "arm64", osMajor: 25, memoryGB: 64 },
  diskBytes: 100 * 1024 ** 3,
};
test("video diagnostics distinguish checkpoint loaders, custom GPU kernels, adapters and unknown architectures", () => {
  const diagnose = (files, tags = [], meta = {}) =>
    mediaEngineRequirement(
      { siblings: files.map((rfilename) => ({ rfilename })), tags },
      meta,
    );
  assert.match(diagnose(["Wan2.1_VAE.pth"]).reason, /original Wan checkpoints/);
  assert.equal(diagnose(["prime_infer_runtime.py"]).code, "gpu-backend");
  assert.match(
    diagnose(["prime_infer_runtime.py"]).reason,
    /will not add CUDA or ROCm/,
  );
  assert.equal(diagnose([], ["minimax-h3"]).family, "MiniMax H3");
  assert.equal(diagnose(["adapter_config.json"]).code, "adapter");
  assert.match(
    diagnose([], [], { index: { _class_name: "WanPipeline" } }).reason,
    /WanPipeline/,
  );
  assert.equal(diagnose([]).code, "unknown-layout");
  assert.equal(
    diagnose([], [], { config: null, index: null }).code,
    "unknown-layout",
  );
});
test("requirements independently expose simultaneous memory, storage and runtime blockers", () => {
  const r = mediaRequirements(
    { pipeline: "ltx", status: "too-large", memoryGB: 64, budgetGB: 20 },
    { ...env, diskBytes: 1024 ** 3 },
    { engineReady: false, files: 28, size: 10 * 1024 ** 3 },
  );
  assert.equal(r.find((r) => r.id === "memory").status, "blocked");
  assert.equal(r.find((r) => r.id === "disk").status, "blocked");
  assert.equal(r.find((r) => r.id === "engine").status, "missing");
  assert.equal(r.find((r) => r.id === "models").status, "missing");
  const unsupported = mediaRequirements({ reason: "Missing Wan engine" }, env);
  assert.equal(unsupported.find((r) => r.id === "memory").status, "unknown");
  assert.match(
    unsupported.find((r) => r.id === "engine").detail,
    /Missing Wan/,
  );
  assert.equal(
    mediaRequirements(
      { pipeline: "ltx", memoryGB: 1, budgetGB: 10 },
      { ...env, hardware: { ...env.hardware, arch: "x64" } },
    )[0].status,
    "blocked",
  );
});

test("an unavailable bundled engine is blocked rather than offering a package install", () => {
  const r = mediaRequirements(
    { pipeline: "klein", memoryGB: 24, budgetGB: 50 },
    env,
    { engineReady: false, engineAvailable: false, files: 3, size: 1024 },
  );
  const engine = r.find((r) => r.id === "engine");
  assert.equal(engine.status, "blocked");
  assert.equal(engine.repairApp, true);
  const otherPlatform = mediaRequirements(
    { pipeline: "qwen-image-21", memoryGB: 24, budgetGB: 50 },
    { ...env, hardware: { ...env.hardware, arch: "x64" } },
    { engineAvailable: false, files: 3, size: 1024 },
  );
  assert.equal(
    otherPlatform.find((r) => r.id === "engine").repairApp,
    undefined,
  );
});
