import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyBundledSource } from "../scripts/verify-bundled-source.mjs";
import { workbenchManifest } from "../scripts/workbench-manifest.mjs";
test("source attestation rejects changed compiled UI, server payload and extension metadata", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cc-release-source-")),
    source = path.join(root, "source"),
    app = path.join(root, "test.app"),
    ext = path.join(app, "Contents/Resources/app/extensions/crackedcode-local");
  const write = async (p, s) => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, s);
  };
  try {
    await write(source + "/server/a.mjs", "export const value=1;");
    await write(source + "/dist/index.html", "<main>app</main>");
    await write(
      source + "/workbench/package.json",
      JSON.stringify({
        version: "1.0.0",
        contributes: { commands: [{ command: "open" }] },
      }),
    );
    await write(
      source + "/workbench/default-settings.json",
      '{"editor.fontSize":14}',
    );
    for (const f of ["extension.cjs", "bridge.js", "code.svg", "models.svg"])
      await write(source + "/workbench/" + f, "fixture " + f);
    await fs.mkdir(ext, { recursive: true });
    await fs.cp(source + "/server", ext + "/server", { recursive: true });
    await fs.cp(source + "/dist", ext + "/media", { recursive: true });
    for (const f of ["extension.cjs", "bridge.js", "code.svg", "models.svg"])
      await fs.copyFile(source + "/workbench/" + f, ext + "/" + f);
    await fs.copyFile(
      source + "/workbench/default-settings.json",
      ext + "/profile-defaults.json",
    );
    await write(
      ext + "/package.json",
      JSON.stringify(await workbenchManifest(source)),
    );
    await write(
      source + "/ci/release-config.json",
      JSON.stringify({ updates: { enabled: false } }),
    );
    await write(
      source + "/ci/desktop-release.json",
      JSON.stringify({ version: "1.0.0" }),
    );
    const product = app + "/Contents/Resources/app/product.json",
      plist = app + "/Contents/Info.plist";
    await write(product, "{}");
    await write(
      plist,
      "<plist><dict><key>CFBundleVersion</key><string>1.0.0</string><key>CFBundleShortVersionString</key><string>1.0.0</string></dict></plist>",
    );
    assert.ok((await verifyBundledSource(app, source)).payloadSha256);
    await write(
      product,
      JSON.stringify({ updateUrl: "https://unapproved.example" }),
    );
    await assert.rejects(
      verifyBundledSource(app, source),
      /unexpected service URL/,
    );
    await write(product, "{}");
    await write(
      source + "/ci/desktop-release.json",
      JSON.stringify({ version: "1.0.1" }),
    );
    await assert.rejects(
      verifyBundledSource(app, source),
      /desktop version differs/,
    );
    await write(
      source + "/ci/desktop-release.json",
      JSON.stringify({ version: "1.0.0" }),
    );
    await write(source + "/dist/index.html", "<main>changed</main>");
    await assert.rejects(verifyBundledSource(app, source), /dist payload/);
    await write(source + "/dist/index.html", "<main>app</main>");
    await write(ext + "/server/extra.mjs", "unreviewed extra");
    await assert.rejects(verifyBundledSource(app, source), /server payload/);
    await fs.unlink(ext + "/server/extra.mjs");
    await write(
      source + "/workbench/package.json",
      JSON.stringify({
        version: "1.0.0",
        contributes: { commands: [{ command: "changed" }] },
      }),
    );
    await assert.rejects(verifyBundledSource(app, source), /manifest differs/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
