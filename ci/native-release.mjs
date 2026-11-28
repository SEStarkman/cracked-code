import { compare, release, site } from "../updates/protocol.mjs";
import { releaseWebsiteManifest } from "../scripts/release-proof.mjs";
export const bucket = "starklabs-crackedcode-release-artifacts";
export function validateNative(manifest, index, bytes, hash) {
  releaseWebsiteManifest(manifest, {
    artifact: site + "/check.zip",
    checksum: site + "/check.sha256",
    provenance: site + "/check.json",
  });
  if (
    manifest.version !== index.version ||
    manifest.sourceCommit !== index.sourceCommit ||
    hash(bytes) !== manifest.zipSha256
  )
    throw Error("Candidate identity or ZIP differs");
  const url = `${site}/downloads/${manifest.version}/${manifest.zipSha256}/crackedcode-${manifest.version}-macos-arm64-release.zip`;
  return release({
    version: manifest.version,
    sourceCommit: manifest.sourceCommit,
    sha256: manifest.zipSha256,
    size: bytes.length,
    publishedAt: manifest.qualifiedAt,
    url,
    index,
  });
}
export function mergeCatalog(prior, entry) {
  const entries = prior?.releases || [];
  const same = entries.find((e) => e.version === entry.version);
  if (same) {
    if (JSON.stringify(same) !== JSON.stringify(entry))
      throw Error("Published version is immutable");
    return prior;
  }
  if (entries.some((e) => e.sourceCommit === entry.sourceCommit))
    throw Error("Source already owns a different desktop version");
  if (prior && compare(entry.version, prior.latest) < 0)
    throw Error("Refusing to roll the update channel backward");
  return {
    schema: 1,
    latest: entry.version,
    releases: [...entries, entry].sort((a, b) => compare(b.version, a.version)),
  };
}
