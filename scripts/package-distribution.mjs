import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { bundleHash, fileHash } from "./artifact.mjs";
import {
  requireArchiveProof,
  requireFreshMedia,
  requireFreshMLX,
  publicQualification,
} from "./release-proof.mjs";
import { verifyBundledSource } from "./verify-bundled-source.mjs";
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version;
const app = path.resolve(
  process.argv[2] || `.tmp/candidate-${version}/crackedcode.app`,
);
const proofFile = process.argv[3];
if (!proofFile)
  throw new Error(
    "Pass the successful qualification.json for this exact bundle",
  );
const proof = JSON.parse(await fs.readFile(proofFile, "utf8"));
const digest = await bundleHash(app);
const sourcePayload = await verifyBundledSource(app);
if (sourcePayload.integrationVersion !== version)
  throw Error("Integration version differs from release version");
if (!proof.passed || proof.bundleSha256 !== digest)
  throw new Error(
    "This exact bundle has not passed clean-install qualification",
  );
const characterProofIndex = process.argv.indexOf("--character-proof");
if (characterProofIndex < 0 || !process.argv[characterProofIndex + 1])
  throw new Error(
    "Pass --character-proof with the successful native character-training report for this exact bundle",
  );
const characterProof = JSON.parse(
  await fs.readFile(process.argv[characterProofIndex + 1], "utf8"),
);
if (
  !characterProof.passed ||
  characterProof.bundleSha256 !== digest ||
  !characterProof.checks?.actual500StepTrainingAndAllTensorValidation ||
  !characterProof.checks?.resumedOptimizerProgress ||
  !characterProof.checks?.realTwelveSecondContinuousVideo ||
  !characterProof.checks?.codingResponseDuringVideo ||
  !characterProof.checks?.codingModelKeptLoaded ||
  !characterProof.checks?.nativeMP4ExportByteIdentical ||
  !characterProof.checks?.sampledVideoFramesVisuallyInspected ||
  !characterProof.checks?.narrowCreateLayout
)
  throw new Error(
    "This exact bundle has not passed real character training, recovery, and continuous higher-resolution video qualification",
  );
const freshIndex = process.argv.indexOf("--fresh-media-proof");
if (freshIndex < 0 || !process.argv[freshIndex + 1])
  throw Error(
    "Pass --fresh-media-proof with cold image/video setup qualification",
  );
const freshFile = process.argv[freshIndex + 1],
  freshProof = JSON.parse(await fs.readFile(freshFile, "utf8"));
requireFreshMedia(freshProof, digest);
const mlxIndex = process.argv.indexOf("--fresh-mlx-proof");
if (mlxIndex < 0 || !process.argv[mlxIndex + 1])
  throw Error(
    "Pass --fresh-mlx-proof with public-only MLX download/runtime/coding qualification",
  );
const mlxFile = process.argv[mlxIndex + 1],
  mlxProof = JSON.parse(await fs.readFile(mlxFile, "utf8"));
requireFreshMLX(mlxProof, digest);
let sourceCommit = null;
try {
  sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch {}
if (process.argv.includes("--release")) {
  if (
    !sourceCommit ||
    execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()
  )
    throw Error(
      "Public release requires committed, clean source and an immutable source revision",
    );
}
execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
const details = spawnSync("codesign", ["-dv", "--verbose=4", app], {
  encoding: "utf8",
});
const developerID = /^Authority=Developer ID Application:/m.test(
  details.stderr || "",
);
let gatekeeperAccepted = false,
  notarized = false;
try {
  execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app], {
    stdio: "ignore",
  });
  gatekeeperAccepted = true;
} catch {}
try {
  execFileSync("xcrun", ["stapler", "validate", app], { stdio: "ignore" });
  notarized = true;
} catch {}
// Gatekeeper assessment must succeed in addition to a stapled ticket.
if (
  process.argv.includes("--release") &&
  (!developerID || !notarized || !gatekeeperAccepted)
)
  throw new Error(
    "Public distribution blocked: Developer ID signing and notarization are required",
  );

const release = process.argv.includes("--release");
const archiveIndex = process.argv.indexOf("--archive"),
  archiveSource = archiveIndex < 0 ? null : process.argv[archiveIndex + 1];
const archiveProofIndex = process.argv.indexOf("--archive-proof");
let archiveProof = null;
if (release) {
  if (
    !archiveSource ||
    archiveProofIndex < 0 ||
    !process.argv[archiveProofIndex + 1]
  )
    throw Error(
      "Public promotion requires --archive <tested ZIP> and --archive-proof <quarantined install report>",
    );
  archiveProof = JSON.parse(
    await fs.readFile(process.argv[archiveProofIndex + 1], "utf8"),
  );
  requireArchiveProof(archiveProof, digest, await fileHash(archiveSource));
}
const name = `crackedcode-${version}-macos-arm64-${release ? "release" : "test-candidate"}`;
const directory = path.resolve(
  ".tmp/distributions",
  version,
  digest.slice(0, 12) + (release ? "-release" : "-candidate-" + Date.now()),
);
await fs.mkdir(directory, { recursive: true });
const zip = path.join(directory, name + ".zip");
try {
  await fs.access(zip);
  throw Error("Archive already exists; never overwrite a release candidate");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
if (archiveSource)
  await fs.copyFile(archiveSource, zip, fs.constants.COPYFILE_EXCL);
else
  execFileSync("ditto", [
    "-c",
    "-k",
    "--sequesterRsrc",
    "--keepParent",
    app,
    zip,
  ]);
const checksum = await fileHash(zip);
await fs.writeFile(zip + ".sha256", `${checksum}  ${path.basename(zip)}\n`);
const manifest = {
  version,
  platform: "darwin",
  arch: "arm64",
  minimumMacOS: "14.0",
  minimumRAMGB: 8,
  distributionAllowed:
    release && developerID && notarized && gatekeeperAccepted,
  archiveInstall: archiveProof
    ? publicQualification(
        archiveProof,
        await fileHash(process.argv[archiveProofIndex + 1]),
      )
    : null,
  signing: developerID ? "Developer ID" : "ad-hoc",
  notarized,
  bundleSha256: digest,
  zipSha256: checksum,
  qualifiedAt: proof.completedAt,
  sourceCommit,
  sourcePayload,
  freshInstallPassed: true,
  qualification: publicQualification(proof, await fileHash(proofFile)),
  freshMedia: publicQualification(freshProof, await fileHash(freshFile)),
  freshMLX: publicQualification(mlxProof, await fileHash(mlxFile)),
  upstream: JSON.parse(await fs.readFile("workbench/upstream.json", "utf8")),
  assets: JSON.parse(await fs.readFile("workbench/assets.json", "utf8")),
  models: JSON.parse(await fs.readFile("server/model-catalog.json", "utf8")),
  characterTraining: {
    qualification: publicQualification(
      characterProof,
      await fileHash(process.argv[characterProofIndex + 1]),
    ),
    runtime: JSON.parse(
      await fs.readFile("server/training-runtime.json", "utf8"),
    ),
    models: JSON.parse(
      await fs.readFile("server/training-model-catalog.json", "utf8"),
    ),
  },
  nativeMedia: {
    minimumMacOS: "26.0",
    qualityProfiles: (await import("../server/video-profiles.mjs"))
      .videoProfiles,
    videoSnapshots: JSON.parse(
      await fs.readFile("server/local-video-catalog.json", "utf8"),
    ),
    videoSource: JSON.parse(
      await fs.readFile("server/vendor/ltx/PROVENANCE.json", "utf8"),
    ),
    models: JSON.parse(
      await fs.readFile("server/native-media-catalog.json", "utf8"),
    ),
  },
};
await fs.writeFile(
  path.join(directory, name + ".manifest.json"),
  JSON.stringify(manifest, null, 2),
);
console.log(
  zip +
    "\nSHA-256 " +
    checksum +
    "\nPublic distribution allowed: " +
    manifest.distributionAllowed,
);
