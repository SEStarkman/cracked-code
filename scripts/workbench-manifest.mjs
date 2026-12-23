import fs from "node:fs/promises";
import path from "node:path";
const read = async (root, name) =>
  JSON.parse(await fs.readFile(path.join(root, "workbench", name), "utf8"));
export const workbenchManifest = (root = process.cwd()) =>
  read(root, "package.json");
// The editor turns the agent extension off until a folder is trusted. Defaults
// live in an extension without code, which stays on, so an untrusted folder
// never falls back to the upstream AI chat, sign-in and welcome screens.
export async function defaultsManifest(root = process.cwd()) {
  const manifest = await read(root, "defaults-package.json");
  manifest.version = (await workbenchManifest(root)).version;
  manifest.contributes.configurationDefaults = await read(
    root,
    "default-settings.json",
  );
  for (const key of [
    "workbench.welcomePage.walkthroughs.openOnInstall",
    "workbench.enableExperiments",
    "telemetry.telemetryLevel",
    "update.mode",
    "extensions.autoCheckUpdates",
    "extensions.autoUpdate",
  ])
    delete manifest.contributes.configurationDefaults[key];
  return manifest;
}
