import fs from "node:fs/promises";
import path from "node:path";
import { put, sha256 } from "./cloud.mjs";
import { releaseWebsiteManifest } from "../scripts/release-proof.mjs";
const [manifestFile, zipFile] = process.argv.slice(2);
if (!zipFile)
  throw Error("Pass a public-release manifest and its exact tested ZIP");
const manifestBytes = await fs.readFile(manifestFile),
  manifest = JSON.parse(manifestBytes);
releaseWebsiteManifest(manifest, {
  artifact: "https://starklabs-crackedcode.web.app/check.zip",
  checksum: "https://starklabs-crackedcode.web.app/check.sha256",
  provenance: "https://starklabs-crackedcode.web.app/check.json",
});
if (
  !manifest.archiveInstall?.passed ||
  !manifest.sourceCommit?.match(/^[a-f0-9]{40}$/)
)
  throw Error(
    "Native release needs archive-install proof and committed source",
  );
const bytes = await fs.readFile(zipFile);
if (sha256(bytes) !== manifest.zipSha256) throw Error("ZIP checksum differs");
const bucket = "starklabs-crackedcode-release-artifacts",
  prefix = "releases/" + manifest.version + "/" + manifest.zipSha256,
  index = {
    version: manifest.version,
    sourceCommit: manifest.sourceCommit,
    zipObject: prefix + "/" + path.basename(zipFile),
    manifestObject: prefix + "/manifest.json",
    manifestSha256: sha256(manifestBytes),
  };
await put(bucket, index.zipObject, bytes);
await put(bucket, index.manifestObject, manifestBytes);
// Staging is immutable preparation. Only the Concourse publication job advances a channel.
await put(bucket, "releases/candidates/" + manifest.version + "/" + manifest.sourceCommit + ".json", Buffer.from(JSON.stringify(index)));
await put(bucket, "releases/reservations/" + manifest.version + ".json", Buffer.from(JSON.stringify({version:manifest.version,sourceCommit:manifest.sourceCommit})));
console.log("Staged candidate", manifest.version, manifest.sourceCommit, "for Concourse publication; no public pointer changed");
