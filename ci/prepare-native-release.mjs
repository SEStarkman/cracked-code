import fs from "node:fs/promises";
import { get, put, snapshot, compareAndSwap, sha256 } from "./cloud.mjs";
import { version } from "../updates/protocol.mjs";
import { bucket, validateNative, mergeCatalog } from "./native-release.mjs";
const action = process.argv[2] || "prepare",
  sourceCommit = process.env.SOURCE_COMMIT;
if (
  !["prepare", "publish"].includes(action) ||
  !/^[a-f0-9]{40}$/.test(sourceCommit || "")
)
  throw Error("Exact source and release action required");
const config = JSON.parse(await fs.readFile("ci/desktop-release.json", "utf8")),
  pkg = JSON.parse(await fs.readFile("package.json", "utf8"));
version(config.version);
if (
  config.schema !== 1 ||
  config.version !== pkg.version ||
  config.channel !== "stable" ||
  JSON.stringify(config.platforms) !== '["darwin-arm64"]'
)
  throw Error("Desktop and package version differ");
const previous = await snapshot(bucket, "releases/catalog.json");
const planObject = "release-plans/" + sourceCommit + "/desktop.json";
let entry;
if (action === "publish") {
  if (!process.env.GCE_METADATA_HOST)
    throw Error("Channel promotion belongs to the Concourse worker identity");
  const plan = JSON.parse(await get(bucket, planObject));
  if (plan.sourceCommit !== sourceCommit || plan.version !== config.version)
    throw Error(
      "Prepared native release plan differs from the selected source/version",
    );
  entry = plan.entry;
} else {
  entry = previous.value?.releases.find((e) => e.version === config.version);
  if (!entry) {
    const legacy = JSON.parse(await get(bucket, "releases/current.json"));
    let index;
    if (legacy.version === config.version) index = legacy;
    else {
      await put(
        bucket,
        "releases/reservations/" + config.version + ".json",
        Buffer.from(JSON.stringify({ version: config.version, sourceCommit })),
      );
      const candidate = await get(
        bucket,
        "releases/candidates/" + config.version + "/" + sourceCommit + ".json",
        { optional: true },
      );
      if (!candidate)
        throw Error(
          "Native candidate missing: build and qualify this exact version/source on the configured macOS release executor before publication.",
        );
      index = JSON.parse(candidate);
      if (index.sourceCommit !== sourceCommit)
        throw Error("Candidate source differs from the reserved release");
    }
    const raw = await get(bucket, index.manifestObject);
    if (sha256(raw) !== index.manifestSha256)
      throw Error("Native manifest checksum mismatch");
    entry = validateNative(
      JSON.parse(raw),
      index,
      await get(bucket, index.zipObject),
      sha256,
    );
  }
  mergeCatalog(previous.value, entry);
  await put(
    bucket,
    planObject,
    Buffer.from(
      JSON.stringify({ sourceCommit, version: config.version, entry }),
    ),
  );
}
const next = mergeCatalog(previous.value, entry);
if (action === "publish") {
  if (!process.env.GCE_METADATA_HOST)
    throw Error("Channel promotion belongs to the Concourse worker identity");
  if (next !== previous.value)
    await compareAndSwap(
      bucket,
      "releases/catalog.json",
      next,
      previous.generation,
    );
  console.log(
    "MAC UPDATE:",
    previous.value?.releases.some((e) => e.version === entry.version)
      ? "UNCHANGED"
      : "PUBLISHED",
    entry.version,
  );
} else
  console.log(
    "Native candidate ready:",
    config.version,
    "source",
    entry.sourceCommit,
  );
