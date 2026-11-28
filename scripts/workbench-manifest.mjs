import fs from "node:fs/promises";
import path from "node:path";
export async function workbenchManifest(root = process.cwd()) {
  const manifest = JSON.parse(
    await fs.readFile(path.join(root, "workbench/package.json"), "utf8"),
  );
  manifest.contributes.configurationDefaults = JSON.parse(
    await fs.readFile(
      path.join(root, "workbench/default-settings.json"),
      "utf8",
    ),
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
