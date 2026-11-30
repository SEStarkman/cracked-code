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
