import { test } from "node:test";
import assert from "node:assert/strict";
import {
  requireArchiveProof,
  requireFreshMedia,
  requireFreshMLX,
  publicQualification,
  releaseWebsiteManifest,
} from "../scripts/release-proof.mjs";
const digest = "a".repeat(64),
  checks = Object.fromEntries(
    [
      "emptyModelsAndRuntime",
      "coldCharacterToolsSetup",
      "liveDownloadPauseRestartResume",
      "liveVideoDiscoveryAndVerifiedDependencies",
      "realImageFromDownloadedVariant",
      "realVideoFromSelectedPack",
      "restartModelsSelectionAndOutputs",
      "immutableBundle",
    ].map((k) => [k, true]),
  );
test("release gate rejects warm-cache, partial and different-bundle media runs", () => {
  const proof = {
    passed: true,
    coldInstall: true,
    bundleSha256: digest,
    checks,
  };
  assert.doesNotThrow(() => requireFreshMedia(proof, digest));
  for (const p of [
    { ...proof, coldInstall: false },
    { ...proof, bundleSha256: "b".repeat(64) },
    { ...proof, checks: { ...checks, realVideoFromSelectedPack: false } },
  ])
    assert.throws(() => requireFreshMedia(p, digest));
});
test("public qualification excludes private paths, photos, prompts and nested results", () => {
  const report = {
    passed: true,
    bundleSha256: digest,
    root: "/Users/private",
    task: { objective: "private prompt" },
    photos: ["private.png"],
    checks: {
      actualVideo: true,
      frames: 48,
      user: { path: "/Users/private" },
      log: "private text",
    },
  };
  const result = publicQualification(report, "b".repeat(64));
  assert.deepEqual(result.checks, { actualVideo: true, frames: 48 });
  assert.ok(!JSON.stringify(result).includes("private"));
});
test("website release requires signed notarized fresh-install proof and HTTPS", () => {
  const m = {
      version: "1.0.0",
      platform: "darwin",
      arch: "arm64",
      distributionAllowed: true,
      signing: "Developer ID",
      notarized: true,
      freshInstallPassed: true,
      archiveInstall: { passed: true },
      sourceCommit: "c".repeat(40),
      sourcePayload: { payloadSha256: "d".repeat(64) },
      zipSha256: digest,
    },
    urls = {
      artifact: "https://example.org/app.zip",
      checksum: "https://example.org/app.sha256",
      provenance: "https://example.org/app.json",
    };
  assert.equal(releaseWebsiteManifest(m, urls).status, "released");
  for (const change of [
    { distributionAllowed: false },
    { notarized: false },
    { freshInstallPassed: false },
    { signing: "ad-hoc" },
    { archiveInstall: { passed: false } },
    { version: "../../outside" },
    { sourceCommit: null },
  ])
    assert.throws(() => releaseWebsiteManifest({ ...m, ...change }, urls));
  assert.throws(() =>
    releaseWebsiteManifest(m, {
      ...urls,
      artifact: "http://example.org/app.zip",
    }),
  );
});

test("MLX release gate requires actual reviewed coding and offline recovery, not only a successful load", () => {
  const checks = Object.fromEntries(
    [
      "emptyModelsAndRuntime",
      "publicMLXDownload",
      "automaticManagedRuntime",
      "reviewedMLXCodingEdit",
      "offlineInferenceAndHistoryAfterRestart",
      "immutableBundle",
    ].map((k) => [k, true]),
  );
  const proof = {
    passed: true,
    bundleSha256: digest,
    coldInstall: true,
    checks,
  };
  assert.doesNotThrow(() => requireFreshMLX(proof, digest));
  assert.throws(() =>
    requireFreshMLX(
      { ...proof, checks: { ...checks, reviewedMLXCodingEdit: false } },
      digest,
    ),
  );
});

test("archive promotion rejects changed ZIPs and untested quarantine launch", () => {
  const checks = Object.fromEntries(
    [
      "archiveChecksum",
      "exactQualifiedBundleExtracted",
      "signatureStapleAndGatekeeper",
      "quarantinedInstall",
      "nativeFirstLaunchWithEmptyStorage",
    ].map((k) => [k, true]),
  );
  const proof = {
    passed: true,
    bundleSha256: digest,
    zipSha256: "b".repeat(64),
    checks,
  };
  assert.doesNotThrow(() => requireArchiveProof(proof, digest, "b".repeat(64)));
  assert.throws(() => requireArchiveProof(proof, digest, "c".repeat(64)));
  assert.throws(() =>
    requireArchiveProof(
      { ...proof, checks: { ...checks, quarantinedInstall: false } },
      digest,
      "b".repeat(64),
    ),
  );
});
