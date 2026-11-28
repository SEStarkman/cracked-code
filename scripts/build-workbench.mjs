import {copyProductionDependencies} from "./production-dependencies.mjs";
import {workbenchManifest} from "./workbench-manifest.mjs";
import {verifyVideoVendor} from "./verify-vendor.mjs";
import { prepareAssets } from "./prepare-assets.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
const root = process.cwd();
await verifyVideoVendor();
const upstream = JSON.parse(
  await fs.readFile("workbench/upstream.json", "utf8"),
);
const cache = path.join(root, ".tmp/workbench-cache");
await fs.mkdir(cache, { recursive: true });
const archive = path.join(cache, path.basename(upstream.url));
try {
  await fs.access(archive);
} catch {
  const r = await fetch(upstream.url);
  if (!r.ok) throw new Error("Workbench download failed");
  const h = await fs.open(archive + ".partial", "w");
  try {
    for await (const b of r.body) await h.write(b);
  } finally {
    await h.close();
  }
  await fs.rename(archive + ".partial", archive);
}
const hash = crypto.createHash("sha256");
for await (const b of (await import("node:fs")).createReadStream(archive))
  hash.update(b);
if (hash.digest("hex") !== upstream.sha256)
  throw new Error("Upstream archive SHA-256 mismatch");
const output = path.resolve(
  root,
  process.env.CRACKEDCODE_WORKBENCH_OUTPUT || ".tmp/workbench",
);
if (!output.startsWith(path.join(root, ".tmp") + path.sep))
  throw new Error(
    "Workbench output must stay in the repository .tmp directory",
  );
await fs.mkdir(output, { recursive: true });
const source = path.join(output, "VSCodium.app");
try {
  await fs.access(source);
} catch {
  execFileSync("ditto", ["-x", "-k", archive, output]);
}
const app = path.join(output, "crackedcode.app");
await fs.rm(app, { recursive: true, force: true });
execFileSync("ditto", [source, app]);
const resources = path.join(app, "Contents/Resources");
const appRoot = path.join(resources, "app");
const productFile = path.join(appRoot, "product.json");
const product = JSON.parse(await fs.readFile(productFile, "utf8"));
Object.assign(product, {
  nameShort: "crackedcode",
  nameLong: "crackedcode",
  applicationName: "crackedcode",
  dataFolderName: ".crackedcode-workbench",
  sharedDataFolderName: ".crackedcode-workbench-shared",
  darwinBundleIdentifier: "com.starklabs.crackedcode.workbench",
  urlProtocol: "crackedcode",
  portable: "crackedcode-portable-data",
  enableTelemetry: false,
});
const releaseConfig = JSON.parse(await fs.readFile("ci/release-config.json", "utf8"));
const desktopRelease = JSON.parse(await fs.readFile("ci/desktop-release.json", "utf8"));
const appVersion = JSON.parse(await fs.readFile("package.json", "utf8")).version;
if (desktopRelease.version !== appVersion) throw Error("Desktop selector and package version differ");
if (releaseConfig.updates.enabled) {
  if (!/^https:\/\/[a-z0-9-]+\.run\.app$/.test(releaseConfig.updates.baseUrl || "")) throw Error("Verified HTTPS update service is required");
  const {compare} = await import("../updates/protocol.mjs");
  if(compare(appVersion, releaseConfig.updates.bootstrapVersion)<0) throw Error("Bump the desktop version for the updater bootstrap");
  product.updateUrl = releaseConfig.updates.baseUrl;
  product.commit = execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8"}).trim();
  product.quality = "stable";
} else delete product.updateUrl;

await fs.writeFile(productFile, JSON.stringify(product, null, 2));
// Keep the upstream welcome actions while removing its marketing tagline.
const messagesFile = path.join(appRoot, "out/nls.messages.json");
const messages = JSON.parse(await fs.readFile(messagesFile, "utf8"));
const withoutTagline = (value) =>
  typeof value === "string"
    ? value === "Editing evolved"
      ? ""
      : value
    : Array.isArray(value)
      ? value.map(withoutTagline)
      : Object.fromEntries(
          Object.entries(value).map(([key, v]) => [key, withoutTagline(v)]),
        );
await fs.writeFile(messagesFile, JSON.stringify(withoutTagline(messages)));

const packageFile = path.join(appRoot, "package.json");
const pkg = JSON.parse(await fs.readFile(packageFile, "utf8"));
pkg.name = "crackedcode";
pkg.productName = "crackedcode";
await fs.writeFile(packageFile, JSON.stringify(pkg, null, 2));
execFileSync("/usr/libexec/PlistBuddy", [
  "-c",
  "Set :CFBundleDisplayName crackedcode",
  path.join(app, "Contents/Info.plist"),
]);
execFileSync("/usr/libexec/PlistBuddy", [
  "-c",
  "Set :CFBundleName crackedcode",
  path.join(app, "Contents/Info.plist"),
]);
execFileSync("/usr/libexec/PlistBuddy", [
  "-c",
  "Set :CFBundleIdentifier com.starklabs.crackedcode.workbench",
  path.join(app, "Contents/Info.plist"),
]);
// The product API keeps the upstream Code - OSS version; the installed app uses our desktop version.
for (const key of ["CFBundleShortVersionString", "CFBundleVersion"])
  execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${appVersion}`, path.join(app, "Contents/Info.plist")]);
// Electron resolves helper bundles from CFBundleName. Rename matching helpers with the app.
const frameworks = path.join(app, "Contents/Frameworks");
for (const name of await fs.readdir(frameworks)) {
  if (!name.startsWith("VSCodium Helper") || !name.endsWith(".app")) continue;
  const renamed = name.replace("VSCodium Helper", "crackedcode Helper");
  const target = path.join(frameworks, renamed);
  await fs.rename(path.join(frameworks, name), target);
  const plist = path.join(target, "Contents/Info.plist");
  const oldExecutable = (
    await fs.readdir(path.join(target, "Contents/MacOS"))
  )[0];
  const newExecutable = oldExecutable.replace(
    "VSCodium Helper",
    "crackedcode Helper",
  );
  await fs.rename(
    path.join(target, "Contents/MacOS", oldExecutable),
    path.join(target, "Contents/MacOS", newExecutable),
  );
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    `Add :CFBundleExecutable string ${newExecutable}`,
    plist,
  ]);
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    `Set :CFBundleName ${newExecutable}`,
    plist,
  ]);
}
const iconName = execFileSync(
  "/usr/libexec/PlistBuddy",
  ["-c", "Print :CFBundleIconFile", path.join(app, "Contents/Info.plist")],
  { encoding: "utf8" },
).trim();
await fs.copyFile(
  "workbench/icon.icns",
  path.join(
    resources,
    iconName.endsWith(".icns") ? iconName : iconName + ".icns",
  ),
);
for (const name of [
  "github-authentication",
  "microsoft-authentication",
  "github",
  "remote-server",
])
  await fs.rm(path.join(appRoot, "extensions", name), {
    recursive: true,
    force: true,
  });
// Keep the empty-editor artwork consistent with crackedcode's own icon.
const watermark =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path d="m82 66-62 62 62 62m92-124 62 62-62 62m-26-148-40 172" fill="none" stroke="#424242" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/></svg>';
for (const folder of [
  "out/media",
  "out/vs/workbench/browser/parts/editor/media",
])
  for (const theme of ["dark", "light", "hcDark", "hcLight"])
    await fs.writeFile(
      path.join(appRoot, folder, `letterpress-${theme}.svg`),
      watermark,
    );
const ext = path.join(appRoot, "extensions/crackedcode-local");
await fs.mkdir(ext, { recursive: true });
await fs.copyFile("LICENSE",path.join(ext,"LICENSE"));
for (const name of ["extension.cjs", "bridge.js", "code.svg", "models.svg"])
  await fs.copyFile("workbench/" + name, path.join(ext, name));
const manifest=await workbenchManifest(root);
await fs.writeFile(
  path.join(ext, "package.json"),
  JSON.stringify(manifest, null, 2),
);
await fs.cp("dist", path.join(ext, "media"), { recursive: true });
await fs.cp("server", path.join(ext, "server"), { recursive: true, filter: p => !p.includes("__pycache__") && !p.endsWith(".pyc") });
await fs.copyFile(
  "workbench/default-settings.json",
  path.join(ext, "profile-defaults.json"),
);
await prepareAssets(path.join(ext, "native-assets"));
execFileSync("/usr/libexec/PlistBuddy", [
  "-c",
  "Set :LSMinimumSystemVersion 14.0",
  path.join(app, "Contents/Info.plist"),
]);
await copyProductionDependencies(root,ext);
await fs.writeFile(
  path.join(resources, "crackedcode-build.json"),
  JSON.stringify(
    {
      upstream,
      builtAt: new Date().toISOString(),
      integration: "workbench/crackedcode-local",
    },
    null,
    2,
  ),
);
await fs.copyFile("LICENSE",path.join(resources,"CRACKEDCODE-LICENSE.txt"));
await fs.copyFile("THIRD_PARTY_NOTICES.md",path.join(resources,"CRACKEDCODE-THIRD-PARTY-NOTICES.md"));
await fs.writeFile(
  path.join(resources, "CRACKEDCODE-NOTICE.txt"),
  "crackedcode integrates a local agent with the VSCodium build of Code - OSS. Original upstream LICENSE.txt and ThirdPartyNotices.txt remain in Contents/Resources/app. No Microsoft Visual Studio Code or Cursor proprietary application code is redistributed.\n",
);
// Distribution bundles use Code - OSS's normal per-user profile, never a machine-specific portable symlink.
if (process.env.CRACKEDCODE_DISTRIBUTION !== "1") {
  const profile =
    process.env.CRACKEDCODE_WORKBENCH_PROFILE ||
    path.join(
      os.homedir(),
      "Library/Application Support/crackedcode-workbench",
    );
  await fs.mkdir(profile, { recursive: true });
  const user = path.join(profile, "user-data/User");
  await fs.mkdir(user, { recursive: true });
  const settingsFile = path.join(user, "settings.json");
  let settings = {};
  try {
    settings = JSON.parse(await fs.readFile(settingsFile, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const defaults = JSON.parse(
    await fs.readFile("workbench/default-settings.json", "utf8"),
  );
  await fs.writeFile(
    settingsFile,
    JSON.stringify({ ...defaults, ...settings }, null, 2),
  );
  const link = path.join(output, "crackedcode-portable-data");
  try {
    const stat = await fs.lstat(link);
    if (!stat.isSymbolicLink())
      throw new Error("Portable profile path exists and is not a symlink");
  } catch (e) {
    if (e.code === "ENOENT") await fs.symlink(profile, link);
    else throw e;
  }
}
// Sign embedded Mach-O executables/libraries before sealing the application.
async function signNative(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const p = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await signNative(p);
      continue;
    }
    const h = await fs.open(p, "r");
    const magic = Buffer.alloc(4);
    try {
      await h.read(magic, 0, 4, 0);
    } finally {
      await h.close();
    }
    if (
      [0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(
        magic.readUInt32LE(0),
      )
    )
      execFileSync("codesign", ["--force", "--sign", "-", p]);
  }
}
await signNative(path.join(ext, "native-assets"));
execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], {
  stdio: "inherit",
});
execFileSync("codesign", ["--verify", "--deep", "--strict", app], {
  stdio: "inherit",
});
console.log(app);
