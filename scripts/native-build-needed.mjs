// Decides whether a pull request changes what the native source build uses.
// Version-only edits to the package files don't count: the release workflow
// builds every version on main before publishing it.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const buildFiles =
  /^(\.node-version|workbench\/(source\.json|assets\.json|source-probe\.cjs|icon\.[^/]+)|scripts\/(source-[^/]+|app-launcher|node-support|workbench-manifest)\.mjs|\.github\/workflows\/source-release\.yml)$/;

const withoutVersions = (text) => {
  const data = JSON.parse(text);
  delete data.version;
  if (data.packages?.[""]) delete data.packages[""].version;
  return JSON.stringify(data);
};

export function nativeBuildNeeded(base, head = "HEAD", cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const changed = git("diff", "--name-only", base, head).split("\n");
  if (changed.some((file) => buildFiles.test(file))) return true;
  return ["package.json", "package-lock.json"].some(
    (file) =>
      changed.includes(file) &&
      withoutVersions(git("show", `${base}:${file}`)) !==
        withoutVersions(git("show", `${head}:${file}`)),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log("build=" + nativeBuildNeeded(process.argv[2]));
