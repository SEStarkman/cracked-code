// Puts the installed build where people look for apps, and removes old builds.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { profileArgs, run } from "./source-paths.mjs";

const exists = (file) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

// Whether another program is running from this folder. The updater runs from
// inside the app it replaces, and crash reporters can outlive a closed app, so
// neither counts. Windows refuses to rename a folder in use, so pruning finds
// out there instead.
function inUse(folder) {
  if (process.platform === "win32") return false;
  return execFileSync("ps", ["-axww", "-o", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .some(
      (line) =>
        line.includes(folder + path.sep) &&
        !line.includes("chrome_crashpad_handler") &&
        Number.parseInt(line, 10) !== process.pid,
    );
}

// Test installs set CRACKEDCODE_SOURCE_HOME and must not touch the real menus.
function menuFolders(...usual) {
  if (process.env.CRACKEDCODE_APPS_DIR)
    return [path.resolve(process.env.CRACKEDCODE_APPS_DIR)];
  return process.env.CRACKEDCODE_SOURCE_HOME ? [] : usual;
}

function bundleId(app) {
  try {
    return execFileSync(
      "/usr/bin/plutil",
      [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        path.join(app, "Contents/Info.plist"),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return "";
  }
}

// Copies the build to Applications under a path that never changes, so Dock
// icons survive updates. The copy shares its disk blocks with the build. A
// running app is left alone; it is replaced the next time it restarts.
// Returns the app's path, or null when it is not there. With wait, the app is
// closing: give its last processes that long, then return null if they remain.
export async function placeMacApp(dir, root, { wait = 0 } = {}) {
  if (process.platform !== "darwin") return null;
  // Older installs keep their profile elsewhere, which only the launcher knows.
  if ((await profileArgs()).length) return null;
  const receipt = path.join(root, "app.json");
  const placed = await fs
    .readFile(receipt, "utf8")
    .then(JSON.parse)
    .catch(() => null);
  if (placed?.build === dir && (await exists(placed.app))) return placed.app;
  for (const folder of menuFolders(
    "/Applications",
    path.join(os.homedir(), "Applications"),
  )) {
    if (folder !== "/Applications") await fs.mkdir(folder, { recursive: true });
    const app = path.join(folder, "crackedcode.app");
    const writable = await fs.access(folder, fs.constants.W_OK).then(
      () => true,
      () => false,
    );
    const present = await exists(app);
    if (
      !writable ||
      (present && !bundleId(app).startsWith("com.starklabs.crackedcode"))
    )
      continue;
    const deadline = Date.now() + wait;
    while (present && inUse(app)) {
      if (Date.now() >= deadline) return wait ? null : app;
      await sleep(250);
    }
    const id = randomUUID();
    const next = path.join(folder, `.crackedcode-${id}.app`);
    const old = path.join(folder, `.crackedcode-old-${id}.app`);
    try {
      await run("/bin/cp", ["-Rc", path.join(dir, "crackedcode.app"), next]);
      if (present) await fs.rename(app, old);
      await fs.rename(next, app);
    } finally {
      await fs.rm(next, { recursive: true, force: true });
      if (await exists(app)) await fs.rm(old, { recursive: true, force: true });
    }
    await fs.writeFile(receipt, JSON.stringify({ app, build: dir }));
    return app;
  }
  return null;
}

async function addStartMenuShortcut(dir, root, repo) {
  const [folder] = menuFolders(
    path.join(
      process.env.APPDATA || "",
      "Microsoft/Windows/Start Menu/Programs",
    ),
  );
  if (!folder) return null;
  await fs.mkdir(folder, { recursive: true });
  const icon = path.join(root, "crackedcode.ico");
  await fs.copyFile(path.join(repo, "workbench/icon.ico"), icon);
  // Paths travel in the environment so PowerShell never parses them.
  await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CC_LINK); $s.TargetPath = $env:CC_APP; $s.IconLocation = $env:CC_ICON; $s.Save()",
    ],
    {
      env: {
        ...process.env,
        CC_LINK: path.join(folder, "crackedcode.lnk"),
        CC_APP: path.join(dir, "crackedcode.exe"),
        CC_ICON: icon,
      },
    },
  );
  return "the Start menu";
}

export function desktopEntry(program, icon) {
  const quoted = program
    .replace(/[\\"`$]/g, "\\$&")
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "%%");
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=crackedcode",
    "Comment=Code editor for local models",
    `Exec="${quoted}" %F`,
    `Icon=${icon}`,
    "Terminal=false",
    "Categories=Development;IDE;",
    "StartupWMClass=crackedcode",
    "",
  ].join("\n");
}

async function addDesktopEntry(dir, root, repo) {
  const [folder] = menuFolders(
    path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"),
      "applications",
    ),
  );
  if (!folder) return null;
  await fs.mkdir(folder, { recursive: true });
  const icon = path.join(root, "crackedcode.svg");
  await fs.copyFile(path.join(repo, "workbench/icon.svg"), icon);
  await fs.writeFile(
    path.join(folder, "crackedcode.desktop"),
    desktopEntry(path.join(dir, "crackedcode"), icon),
  );
  return "the app menu";
}

// Returns where the app can now be opened from, or null.
export async function addToApps(dir, root, repo) {
  if (process.platform === "win32")
    return addStartMenuShortcut(dir, root, repo);
  if (process.platform === "linux") return addDesktopEntry(dir, root, repo);
  const app = await placeMacApp(dir, root);
  return app && "Applications";
}

// Keeps the listed builds and any that are still running.
export async function pruneBuilds(root, keep) {
  const builds = path.join(root, "builds");
  const kept = new Set(keep.filter(Boolean).map((dir) => path.basename(dir)));
  const removed = [];
  for (const name of await fs.readdir(builds)) {
    const leftover = name.startsWith(".old-");
    if (
      kept.has(name) ||
      (!leftover && !/^\d+\.\d+\.\d+-[0-9a-f-]{36}$/.test(name)) ||
      inUse(path.join(builds, name))
    )
      continue;
    // Renaming first means a build is either whole or gone, never half deleted.
    const trash = path.join(builds, leftover ? name : ".old-" + name);
    try {
      if (!leftover) await fs.rename(path.join(builds, name), trash);
      await fs.rm(trash, { recursive: true, force: true, maxRetries: 4 });
      removed.push(name);
    } catch {}
  }
  return removed;
}
