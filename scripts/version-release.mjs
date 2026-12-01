import fs from "node:fs/promises";
import { compareVersions } from "../server/release-check.mjs";
const next = process.argv[2];
const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));
if (compareVersions(next, pkg.version) <= 0)
  throw Error("Choose a higher unused desktop version");
for (const file of ["package.json", "workbench/package.json"]) {
  const x = JSON.parse(await fs.readFile(file, "utf8"));
  x.version = next;
  await fs.writeFile(file, JSON.stringify(x, null, 2) + "\n");
}
const lock = JSON.parse(await fs.readFile("package-lock.json", "utf8"));
lock.version = next;
lock.packages[""].version = next;
await fs.writeFile("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
// The README's manual install clones the release tag.
const readme = await fs.readFile("README.md", "utf8");
const pinned = "--branch v" + pkg.version + " ";
if (!readme.includes(pinned))
  throw Error("README.md does not pin v" + pkg.version);
await fs.writeFile(
  "README.md",
  readme.replaceAll(pinned, "--branch v" + next + " "),
);
console.log(
  "Selected",
  next,
  "— commit before building the GitHub source release.",
);
