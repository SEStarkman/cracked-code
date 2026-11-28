import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
const out = path.resolve(process.argv[2] || ".tmp/site-build"),
  sourceCommit =
    process.env.SOURCE_COMMIT ||
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (!/^[a-f0-9]{40}$/.test(sourceCommit))
  throw Error("An exact source commit is required");
await fs.mkdir(out, { recursive: true });
for (const f of [
  "index.html",
  "style.css",
  "app.js",
  "icon.svg",
  "release.json",
])
  await fs.copyFile("website/" + f, path.join(out, f));
// Fixed asset names need a new cache key for every deployed source revision.
const htmlFile = path.join(out, "index.html");
let html = await fs.readFile(htmlFile, "utf8");
for (const asset of ["app.js", "style.css"])
  html = html.replaceAll(
    '"' + asset + '"',
    '"' + asset + "?v=" + sourceCommit + '"',
  );
await fs.writeFile(htmlFile, html);
await fs.writeFile(
  path.join(out, "version.json"),
  JSON.stringify({ sourceCommit, product: "crackedcode" }) + "\n",
);
console.log(out);
