import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { get, sha256 } from "./cloud.mjs";
import { releaseWebsiteManifest } from "../scripts/release-proof.mjs";
const commit = process.env.SOURCE_COMMIT;
if (!/^[a-f0-9]{40}$/.test(commit || ""))
  throw Error("Exact source commit required");
const bucket = "starklabs-crackedcode-release-artifacts",
  out = path.resolve(process.argv[2] || ".tmp/site-deploy");
await fs.mkdir(out, { recursive: true });
const m = JSON.parse(await get(bucket, "web/" + commit + "/manifest.json"));
if (m.sourceCommit !== commit) throw Error("Staged source does not match");
const bytes = await get(bucket, m.object);
if (sha256(bytes) !== m.sha256) throw Error("Website archive checksum differs");
const tar = out + "/site.tar.gz";
await fs.writeFile(tar, bytes);
const entries = execFileSync("tar", ["-tzf", tar], { encoding: "utf8" })
  .trim()
  .split("\n");
if (entries.some((n) => n.startsWith("/") || n.split("/").includes("..")))
  throw Error("Unsafe artifact path");
await fs.mkdir(out + "/public", { recursive: true });
execFileSync("tar", ["-xzf", tar, "-C", out + "/public"]);
await fs.unlink(tar);
const releaseCatalogBytes = await get(bucket, "releases/catalog.json", {
  optional: true,
});
const releaseCatalog = releaseCatalogBytes
  ? JSON.parse(releaseCatalogBytes)
  : null;
const indexBytes = releaseCatalog
  ? Buffer.from(
      JSON.stringify(
        releaseCatalog.releases.find((e) => e.version === releaseCatalog.latest)
          .index,
      ),
    )
  : await get(bucket, "releases/current.json", {
      optional: true,
    });
if (indexBytes) {
  const index = JSON.parse(indexBytes),
    manifestBytes = await get(bucket, index.manifestObject),
    release = JSON.parse(manifestBytes);
  if (sha256(manifestBytes) !== index.manifestSha256)
    throw Error("Native manifest checksum differs");
  const base =
    "https://starklabs-crackedcode.web.app/downloads/" +
    release.version +
    "/" +
    release.zipSha256;
  const filename =
    "crackedcode-" + release.version + "-macos-arm64-release.zip";
  const web = releaseWebsiteManifest(release, {
    artifact: base + "/" + filename,
    checksum: base + "/" + filename + ".sha256",
    provenance: base + "/manifest.json",
  });
  const zip = await get(bucket, index.zipObject);
  if (sha256(zip) !== release.zipSha256)
    throw Error("Native ZIP checksum differs");
  const destination =
    out + "/public/downloads/" + release.version + "/" + release.zipSha256;
  await fs.mkdir(destination, { recursive: true });
  await fs.writeFile(destination + "/" + filename, zip);
  await fs.writeFile(
    destination + "/" + filename + ".sha256",
    release.zipSha256 + "  " + filename + "\n",
  );
  await fs.writeFile(destination + "/manifest.json", manifestBytes);
  await fs.writeFile(out + "/public/release.json", JSON.stringify(web));
  console.log(
    "Included qualified native release",
    release.version,
    release.zipSha256,
  );
}
if (releaseCatalog) {
  await fs.mkdir(out + "/public/updates", { recursive: true });
  await fs.writeFile(
    out + "/public/updates/releases.json",
    JSON.stringify({
      ...releaseCatalog,
      releases: releaseCatalog.releases.map(({ index, ...entry }) => entry),
    }),
  );
}
const config = JSON.parse(await fs.readFile("website/firebase.json", "utf8"));
delete config.hosting.target;
config.hosting.site = "starklabs-crackedcode";
config.hosting.public = "public";
config.hosting.ignore = ["firebase.json", ".*", "**/node_modules/**"];
await fs.writeFile(out + "/firebase.json", JSON.stringify(config));
console.log(out);
