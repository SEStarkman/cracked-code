// Keep private qualification contents out of public release metadata.
export function requireFreshMedia(proof, digest) {
  const checks = [
    "emptyModelsAndRuntime",
    "coldCharacterToolsSetup",
    "liveDownloadPauseRestartResume",
    "liveVideoDiscoveryAndVerifiedDependencies",
    "realImageFromDownloadedVariant",
    "realVideoFromSelectedPack",
    "restartModelsSelectionAndOutputs",
    "immutableBundle",
  ];
  if (
    !proof?.passed ||
    proof.bundleSha256 !== digest ||
    proof.coldInstall !== true ||
    checks.some((k) => proof.checks?.[k] !== true)
  )
    throw Error(
      "This exact bundle needs successful cold image/video installation and inference qualification without copied caches",
    );
}
export function publicQualification(proof, sha256) {
  return {
    sha256,
    bundleSha256: proof.bundleSha256,
    passed: proof.passed === true,
    startedAt: proof.startedAt || null,
    completedAt: proof.completedAt || null,
    checks: Object.fromEntries(
      Object.entries(proof.checks || {}).filter(
        ([, value]) => typeof value === "boolean" || typeof value === "number",
      ),
    ),
  };
}
export function releaseWebsiteManifest(
  manifest,
  { artifact, checksum, provenance },
) {
  if (
    !manifest.distributionAllowed ||
    manifest.signing !== "Developer ID" ||
    !manifest.notarized ||
    !manifest.freshInstallPassed ||
    !manifest.archiveInstall?.passed ||
    !manifest.sourceCommit?.match(/^[a-f0-9]{40}$/) ||
    !manifest.sourcePayload?.payloadSha256?.match(/^[a-f0-9]{64}$/) ||
    !manifest.version?.match(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/) ||
    manifest.platform !== "darwin" ||
    manifest.arch !== "arm64" ||
    !manifest.zipSha256?.match(/^[a-f0-9]{64}$/)
  )
    throw Error("Only a verified public release may enable website downloads");
  for (const url of [artifact, checksum, provenance])
    if (new URL(url).protocol !== "https:")
      throw Error("Public artifact URLs must use HTTPS");
  return {
    schema: 1,
    status: "released",
    version: manifest.version,
    platform: manifest.platform,
    arch: manifest.arch,
    distributionAllowed: true,
    signing: manifest.signing,
    notarized: true,
    freshInstallPassed: true,
    sha256: manifest.zipSha256,
    artifact,
    checksum,
    manifest: provenance,
  };
}

export function requireFreshMLX(proof, digest) {
  const checks = [
    "emptyModelsAndRuntime",
    "publicMLXDownload",
    "automaticManagedRuntime",
    "reviewedMLXCodingEdit",
    "offlineInferenceAndHistoryAfterRestart",
    "immutableBundle",
  ];
  if (
    !proof?.passed ||
    proof.bundleSha256 !== digest ||
    proof.coldInstall !== true ||
    checks.some((k) => proof.checks?.[k] !== true)
  )
    throw Error(
      "This exact bundle needs successful cold public MLX installation, coding and offline restart qualification",
    );
}

export function requireArchiveProof(proof, bundleSha256, zipSha256) {
  if (
    !proof?.passed ||
    proof.bundleSha256 !== bundleSha256 ||
    proof.zipSha256 !== zipSha256 ||
    [
      "archiveChecksum",
      "exactQualifiedBundleExtracted",
      "signatureStapleAndGatekeeper",
      "quarantinedInstall",
      "nativeFirstLaunchWithEmptyStorage",
    ].some((k) => proof.checks?.[k] !== true)
  )
    throw Error(
      "Public promotion requires a matching ZIP that passed quarantined native first-launch qualification",
    );
}
