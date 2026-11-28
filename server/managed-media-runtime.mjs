import fs from "node:fs/promises";
import path from "node:path";
// Inspect only the app-owned runtime; never inspect or repair the user's Python environment.
export async function managedMediaRuntimeStatus(runtime, manifest) {
  const ready = await fs
    .readFile(path.join(runtime, "ready.json"), "utf8")
    .then(JSON.parse)
    .catch(() => null);
  const pythonReady = await fs
    .access(path.join(runtime, "python/bin/python3.13"), fs.constants.X_OK)
    .then(
      () => true,
      () => false,
    );
  if (ready?.version !== manifest.version || !pythonReady)
    return {
      ready: false,
      missingPackages: [],
      reason: "Managed media tools are not installed",
    };
  const site = path.join(runtime, "python/lib/python3.13/site-packages");
  const names = await fs.readdir(site).catch(() => []),
    normalize = (s) => s.toLowerCase().replace(/[-_.]+/g, "-");
  const missingPackages = [];
  for (const p of manifest.packages) {
    const expected = normalize(
      p.filename.split("-").slice(0, 2).join("-") + ".dist-info",
    );
    const actual = names.find((n) => normalize(n) === expected);
    if (
      !actual ||
      !(await fs.access(path.join(site, actual, "METADATA")).then(
        () => true,
        () => false,
      ))
    )
      missingPackages.push({ name: p.name, version: p.version });
  }
  return {
    ready: missingPackages.length === 0,
    missingPackages,
    reason: missingPackages.length
      ? "Missing managed packages: " +
        missingPackages
          .slice(0, 6)
          .map((p) => p.name + "==" + p.version)
          .join(", ") +
        (missingPackages.length > 6
          ? " and " + (missingPackages.length - 6) + " more"
          : "")
      : null,
  };
}
