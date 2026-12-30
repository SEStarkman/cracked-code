import { compareVersions } from "../server/release-check.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import {
  installRoot,
  readInstalled,
  usableNode,
  run,
  binary,
  profileArgs,
} from "./source-paths.mjs";
import { placeMacApp } from "./app-launcher.mjs";

// This helper runs in its own process. The editor can inherit Git overrides
// with missing empty values, which makes every Git command fail before cloning.
// Keep normal Git config files, but isolate the build and relaunch from these
// process-only overrides.
for (const name of Object.keys(process.env)) {
  if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/i.test(name))
    delete process.env[name];
}

const [mode, value, argument] = process.argv.slice(2);
const root = installRoot();
const installed = await readInstalled(root);
if (mode === "--restart") {
  const pid = Number(value);
  const profile = argument;
  if (!Number.isSafeInteger(pid) || pid <= 1) throw Error("Invalid editor PID");
  const deadline = Date.now() + 120000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") break;
      throw error;
    }
    if (Date.now() > deadline) process.exit(0);
    await sleep(500);
  }
  const args = await profileArgs();
  if (profile) {
    if (!path.isAbsolute(profile)) throw Error("Invalid restart profile.");
    const flag = args.indexOf("--user-data-dir");
    if (flag < 0) args.push("--user-data-dir", profile);
    else args[flag + 1] = profile;
  }
  // The extension host runs Electron as Node. A relaunched editor needs a GUI process.
  const inheritedPaths = new Set([
    "VSCODE_APPDATA",
    "VSCODE_PORTABLE",
    "VSCODE_EXTENSIONS",
  ]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        name !== "ELECTRON_RUN_AS_NODE" &&
        (!name.startsWith("VSCODE_") || inheritedPaths.has(name)),
    ),
  );
  // The editor has quit, so its copy in Applications can be replaced now.
  const placed = await placeMacApp(installed.dir, root, {
    wait: 20000,
  }).catch(() => null);
  const program = placed
    ? path.join(placed, "Contents/MacOS/crackedcode")
    : binary(installed.dir);
  const child = spawn(program, args, {
    env,
    stdio: "ignore",
    detached: true,
  });
  await new Promise((resolve, reject) =>
    child.once("spawn", resolve).once("error", reject),
  );
  child.unref();
} else {
  const version = value,
    commit = argument;
  if (
    mode !== "--install" ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !/^[a-f0-9]{40}$/.test(commit)
  )
    throw Error("Invalid source release.");
  if (compareVersions(version, installed.version) <= 0)
    throw Error("The active installation is already up to date.");
  const scratch = await fs.mkdtemp(path.join(root, "update-"));
  try {
    const source = path.join(scratch, "source");
    await run("git", [
      "clone",
      "--depth=1",
      "--quiet",
      "--branch",
      "v" + version,
      "https://github.com/SEStarkman/cracked-code.git",
      source,
    ]);
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: source,
      encoding: "utf8",
    }).trim();
    if (
      head !== commit ||
      JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"))
        .version !== version
    )
      throw Error("The tagged source does not match the announced release.");
    // The recorded Node.js can disappear when a version manager upgrades it.
    const node = await usableNode(installed);
    const env = {
      ...process.env,
      PATH: path.dirname(node) + path.delimiter + process.env.PATH,
    };
    if (node === installed.node) env.npm_execpath = installed.npm;
    // A GUI-launched editor can inherit npm/Electron production settings.
    // The source checkout needs the compiler and the regular Electron startup path.
    delete env.NODE_ENV;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.VSCODE_PORTABLE;
    // Installed system Node runs the verified tag. Never build from the user's open workspace.
    await run(node, [path.join(source, "scripts/source-install.mjs")], {
      cwd: source,
      env,
    });
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
}
