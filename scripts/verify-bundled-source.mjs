import { workbenchManifest } from "./workbench-manifest.mjs";
// Bind the tested app payload to the source checkout without rebuilding a different signed artifact.
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
const hash = (data) => crypto.createHash("sha256").update(data).digest("hex");
async function files(dir, prefix = "") {
  const out = new Map();
  for (const e of await fs.readdir(path.join(dir, prefix), {
    withFileTypes: true,
  })) {
    if (e.name === "__pycache__" || e.name.endsWith(".pyc")) continue;
    const name = path.posix.join(prefix, e.name);
    if (e.isSymbolicLink())
      throw Error("Unexpected source-payload symlink: " + name);
    if (e.isDirectory())
      for (const [k, v] of await files(dir, name)) out.set(k, v);
    else out.set(name, hash(await fs.readFile(path.join(dir, name))));
  }
  return out;
}
export async function verifyBundledSource(app, source = process.cwd()) {
  const ext = path.join(
      app,
      "Contents/Resources/app/extensions/crackedcode-local",
    ),
    entries = [];
  for (const [local, bundled] of [
    ["server", "server"],
    ["dist", "media"],
  ]) {
    const actual = await files(path.join(ext, bundled)),
      expected = await files(path.join(source, local));
    if (
      actual.size !== expected.size ||
      [...expected].some(([name, digest]) => actual.get(name) !== digest)
    )
      throw Error(
        "Signed bundle does not match current " +
          local +
          " payload; rebuild or select the matching source",
      );
    for (const [name, digest] of expected)
      entries.push([local + "/" + name, digest]);
  }
  for (const [local, bundled] of [
    ["extension.cjs", "extension.cjs"],
    ["bridge.js", "bridge.js"],
    ["code.svg", "code.svg"],
    ["models.svg", "models.svg"],
    ["default-settings.json", "profile-defaults.json"],
  ]) {
    const a = hash(await fs.readFile(path.join(source, "workbench", local))),
      b = hash(await fs.readFile(path.join(ext, bundled)));
    if (a !== b) throw Error("Signed bundle does not match workbench/" + local);
    entries.push(["workbench/" + local, a]);
  }
  const bundled = JSON.parse(
      await fs.readFile(path.join(ext, "package.json"), "utf8"),
    ),
    expectedManifest = await workbenchManifest(source);
  if (JSON.stringify(bundled) !== JSON.stringify(expectedManifest))
    throw Error("Signed extension manifest differs from current source");
  entries.push(["workbench/manifest", hash(JSON.stringify(expectedManifest))]);
  const config = JSON.parse(
    await fs.readFile(path.join(source, "ci/release-config.json"), "utf8"),
  );
  const product = JSON.parse(
    await fs.readFile(
      path.join(app, "Contents/Resources/app/product.json"),
      "utf8",
    ),
  );
  const desktop = JSON.parse(
    await fs.readFile(path.join(source, "ci/desktop-release.json"), "utf8"),
  );
  const plist = await fs.readFile(
    path.join(app, "Contents/Info.plist"),
    "utf8",
  );
  const plistKey = (key) =>
    plist.match(
      new RegExp("<key>" + key + "</key>\\s*<string>([0-9.]+)</string>"),
    )?.[1];
  if (
    plistKey("CFBundleShortVersionString") !== desktop.version ||
    plistKey("CFBundleVersion") !== desktop.version
  )
    throw Error("Native desktop version differs from release selector");
  if (config.updates.enabled) {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: source,
      encoding: "utf8",
    }).trim();
    if (
      product.updateUrl !== config.updates.baseUrl ||
      product.commit !== commit ||
      product.quality !== "stable"
    )
      throw Error(
        "Native update identity differs from the selected source/service",
      );
  } else if (product.updateUrl)
    throw Error("Disabled updater has an unexpected service URL");
  entries.push(
    ["desktop/version", desktop.version],
    [
      "desktop/updater",
      hash(
        JSON.stringify({
          enabled: config.updates.enabled,
          url: product.updateUrl || null,
          commit: config.updates.enabled ? product.commit : null,
        }),
      ),
    ],
  );
  entries.sort(([a], [b]) => a.localeCompare(b));
  return {
    payloadSha256: hash(JSON.stringify(entries)),
    files: entries.length,
    integrationVersion: bundled.version,
  };
}
