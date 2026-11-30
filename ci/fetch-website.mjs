import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { get, sha256 } from "./cloud.mjs";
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
const config = JSON.parse(await fs.readFile("website/firebase.json", "utf8"));
delete config.hosting.target;
config.hosting.site = "starklabs-crackedcode";
config.hosting.public = "public";
config.hosting.ignore = ["firebase.json", ".*", "**/node_modules/**"];
await fs.writeFile(out + "/firebase.json", JSON.stringify(config));
console.log(out);
