import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildWorkbench } from "./source-workbench.mjs";
import {
  run,
  installRoot,
  readInstalled,
  binary,
  npmCli,
  profileArgs,
} from "./source-paths.mjs";
import { compareVersions } from "../server/release-check.mjs";
import { probe } from "./source-probe.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = installRoot();
const previous = await readInstalled(root).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (process.argv.includes("--start")) {
  if (!previous) throw Error("Run npm run desktop:install first.");
  const app = spawn(
    binary(previous.dir),
    [...(await profileArgs()), ...process.argv.slice(3)],
    { stdio: "ignore", detached: true },
  );
  await new Promise((resolve, reject) =>
    app.once("spawn", resolve).once("error", reject),
  );
  app.unref();
} else {
  process.chdir(repo);
  const version = JSON.parse(await fs.readFile("package.json", "utf8")).version;
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major !== 24 || minor < 18)
    throw Error("Use Node.js 24.18 or a later 24.x release.");
  const npm = await npmCli();
  await fs.mkdir(path.join(root, "builds"), { recursive: true });
  const lock = path.join(root, "install.lock");
  await fs.mkdir(lock).catch((error) => {
    if (error.code === "EEXIST")
      throw Error(
        "Another installation is in progress. If it was interrupted, see docs/releases.md.",
      );
    throw error;
  });
  let work, candidate;
  try {
    const installed = await readInstalled(root).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (installed && compareVersions(version, installed.version) < 0)
      throw Error("A newer version is already installed.");
    await fs.writeFile(path.join(lock, "pid"), String(process.pid));
    await fs.mkdir(path.join(repo, ".tmp"), { recursive: true });
    work = await fs.mkdtemp(path.join(repo, ".tmp", "editor-build-"));
    await run(process.execPath, [npm, "ci", "--include=dev", "--no-fund", "--no-audit"], {
      cwd: repo,
    });
    await run(process.execPath, [npm, "run", "build"], { cwd: repo });
    const { dir } = await buildWorkbench(repo, work);
    candidate = path.join(root, "builds", version + "-" + randomUUID());
    try {
      await fs.rename(dir, candidate);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      await fs.cp(dir, candidate, {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      });
    }
    await probe(candidate, version, work);
    const receipt = {
      version,
      dir: candidate,
      previous: installed?.dir || null,
      node: process.execPath,
      npm,
    };
    const temp = path.join(lock, "current.json");
    await fs.writeFile(temp, JSON.stringify(receipt, null, 2));
    await fs.rename(temp, path.join(root, "current.json"));
    candidate = null;
    console.log(
      "Installed crackedcode " + version + ". Start it with npm run desktop.",
    );
  } finally {
    try {
      if (candidate)
        await fs.rm(candidate, { recursive: true, force: true, maxRetries: 4 });
      if (work)
        await fs.rm(work, { recursive: true, force: true, maxRetries: 4 });
    } finally {
      await fs.rm(lock, { recursive: true, force: true });
    }
  }
}
