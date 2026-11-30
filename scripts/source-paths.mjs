import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";

export function installRoot() {
  if (process.env.CRACKEDCODE_SOURCE_HOME)
    return path.resolve(process.env.CRACKEDCODE_SOURCE_HOME);
  const base =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : process.platform === "win32"
        ? process.env.LOCALAPPDATA
        : process.env.XDG_DATA_HOME ||
          path.join(os.homedir(), ".local", "share");
  return path.join(base, "crackedcode-source");
}

export function binary(dir) {
  if (process.platform === "darwin")
    return path.join(
      dir,
      "crackedcode.app",
      "Contents",
      "MacOS",
      "crackedcode",
    );
  return path.join(
    dir,
    process.platform === "win32" ? "crackedcode.exe" : "crackedcode",
  );
}

export async function readInstalled(root = installRoot()) {
  return JSON.parse(await fs.readFile(path.join(root, "current.json"), "utf8"));
}

export async function run(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(program, args, { stdio: "inherit", ...options });
    proc.once("error", reject);
    proc.once("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(
            Error(
              path.basename(program) + " failed (" + (signal || code) + ")",
            ),
          ),
    );
  });
}

// Invoke npm through Node so Windows never has to evaluate a batch command line.
export async function npmCli() {
  const locations = [
    process.env.npm_execpath,
    path.resolve(
      path.dirname(process.execPath),
      "node_modules/npm/bin/npm-cli.js",
    ),
    path.resolve(
      path.dirname(process.execPath),
      "../lib/node_modules/npm/bin/npm-cli.js",
    ),
    path.resolve(
      path.dirname(process.execPath),
      "../share/nodejs/npm/bin/npm-cli.js",
    ),
  ];
  for (const file of locations)
    if (
      file &&
      (await fs.stat(file).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      return file;
  throw Error(
    "Start the build with npm run desktop:install so it can locate npm.",
  );
}
export async function profileArgs() {
  // Reuse the profile of older Mac workbench installations on their first source launch.
  if (process.platform !== "darwin" || process.env.CRACKEDCODE_ISOLATED === "1")
    return [];
  const portable = path.join(
    os.homedir(),
    "Applications/crackedcode-portable-data",
  );
  const existing = await fs.stat(path.join(portable, "user-data/User")).then(
    (s) => s.isDirectory(),
    () => false,
  );
  const legacy = existing
    ? portable
    : path.join(
        os.homedir(),
        "Library/Application Support/crackedcode-workbench",
      );
  if (
    !(await fs.stat(path.join(legacy, "user-data/User")).then(
      (s) => s.isDirectory(),
      () => false,
    ))
  )
    return [];
  return [
    "--user-data-dir",
    path.join(legacy, "user-data"),
    "--extensions-dir",
    path.join(legacy, "extensions"),
  ];
}

// Extension storage sits below User/globalStorage or User/profiles/<id>/globalStorage.
// Carry the active data directory through a restart, including custom installations.
export function profileForStorage(storage) {
  const global = path.dirname(storage);
  if (path.basename(global) !== "globalStorage") return null;
  let user = path.dirname(global);
  if (path.basename(path.dirname(user)) === "profiles")
    user = path.dirname(path.dirname(user));
  return path.basename(user) === "User" ? path.dirname(user) : null;
}

const nodeName = process.platform === "win32" ? "node.exe" : "node";
const isFile = (file) =>
  fs.stat(file).then(
    (s) => s.isFile(),
    () => false,
  );

// Version managers such as Homebrew, nvm and fnm keep each Node.js release in a
// versioned folder that an upgrade deletes. Record the PATH entry that points
// at this Node (for example /opt/homebrew/bin/node) so later updates keep working.
export async function stableNode(
  execPath = process.execPath,
  searchPath = process.env.PATH || "",
) {
  const real = await fs.realpath(execPath).catch(() => execPath);
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, nodeName);
    if (path.resolve(candidate) === path.resolve(execPath)) return execPath;
    if (
      await fs.realpath(candidate).then(
        (r) => r === real,
        () => false,
      )
    )
      return candidate;
  }
  return execPath;
}

// The recorded Node.js if it still exists, otherwise a Node.js from PATH or the
// usual install locations. A GUI-launched editor has a short PATH, so the
// common Homebrew and system locations are checked too.
export async function usableNode(
  installed,
  searchPath = process.env.PATH || "",
) {
  const candidates = [
    installed.node,
    ...searchPath
      .split(path.delimiter)
      .filter(Boolean)
      .map((dir) => path.join(dir, nodeName)),
    ...(process.platform === "win32"
      ? [
          path.join(
            process.env.ProgramFiles || "C:\\Program Files",
            "nodejs",
            nodeName,
          ),
        ]
      : ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]),
  ];
  for (const file of candidates) if (file && (await isFile(file))) return file;
  throw Error(
    "Node.js is no longer at " +
      installed.node +
      ". Install Node.js 26.13.1 or later, then try the update again.",
  );
}
