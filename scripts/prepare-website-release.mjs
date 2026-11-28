import fs from "node:fs/promises";
import { releaseWebsiteManifest } from "./release-proof.mjs";
const [manifestPath, artifact, checksum, provenance] = process.argv.slice(2);
if (!provenance)
  throw Error(
    "Pass a release manifest and its public HTTPS ZIP, checksum and manifest URLs",
  );
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
const release = releaseWebsiteManifest(manifest, {
  artifact,
  checksum,
  provenance,
});
await fs.writeFile(
  "website/release.json",
  JSON.stringify(release, null, 2) + "\n",
);
console.log(
  "Website download manifest prepared for " +
    release.version +
    "; publish the matching artifacts before deploying the site.",
);
