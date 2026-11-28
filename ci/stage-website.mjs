import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { put, sha256 } from "./cloud.mjs";
const dir = path.resolve(process.argv[2] || ".tmp/site-build"),
  version = JSON.parse(await fs.readFile(dir + "/version.json", "utf8")),
  bucket = "starklabs-crackedcode-release-artifacts";
const archive = path.resolve(".tmp/site-" + version.sourceCommit + ".tar.gz");
await fs.mkdir(".tmp", { recursive: true });
execFileSync("tar", [
  "--sort=name",
  "--mtime=@0",
  "--owner=0",
  "--group=0",
  "--numeric-owner",
  "-czf",
  archive,
  "-C",
  dir,
  ".",
]);
const bytes = await fs.readFile(archive),
  manifest = {
    sourceCommit: version.sourceCommit,
    sha256: sha256(bytes),
    object: "web/" + version.sourceCommit + "/site.tar.gz",
  };
await put(bucket, manifest.object, bytes);
await put(
  bucket,
  "web/" + version.sourceCommit + "/manifest.json",
  Buffer.from(JSON.stringify(manifest)),
);
console.log("Staged immutable website", version.sourceCommit, manifest.sha256);
