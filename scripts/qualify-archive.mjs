// Verify the distributable archive itself, then launch its quarantined extracted app in empty storage.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash, fileHash } from "./artifact.mjs";
const [archiveFile, manifestFile] = process.argv.slice(2);
if (!manifestFile) throw Error("Pass the ZIP and its release manifest");
const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
if (
  manifest.signing !== "Developer ID" ||
  !manifest.notarized ||
  !manifest.freshInstallPassed
)
  throw Error(
    "Only a signed, notarized, qualified candidate archive can pass the install gate",
  );
assert.equal(await fileHash(archiveFile), manifest.zipSha256);
const root = path.resolve(".tmp/archive-install-" + Date.now()),
  apps = root + "/Applications",
  profile = root + "/profile",
  workspace = root + "/workspace";
await fs.mkdir(apps, { recursive: true });
await fs.mkdir(workspace);
const report = {
    root,
    zipSha256: manifest.zipSha256,
    bundleSha256: manifest.bundleSha256,
    checks: { archiveChecksum: true },
    startedAt: new Date().toISOString(),
  },
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
await save();
let b, installedApp;
const log = await fs.open(root + "/app.log", "a"),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const entries = execFileSync("/usr/bin/zipinfo", ["-1", archiveFile], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 ** 2,
  })
    .trim()
    .split("\n");
  assert.ok(
    entries.every((e) => !e.startsWith("/") && !e.split("/").includes("..")),
  );
  execFileSync("/usr/bin/ditto", ["-x", "-k", archiveFile, apps]);
  const extractedApp = apps + "/crackedcode.app";
  if (process.argv.includes("--applications")) {
    installedApp = path.join(
      os.homedir(),
      "Applications",
      "crackedcode Install Test-" + Date.now() + ".app",
    );
    await fs.mkdir(path.dirname(installedApp), { recursive: true });
    await assert.rejects(fs.access(installedApp));
    await fs.rename(extractedApp, installedApp);
    report.installedApp = installedApp;
    report.checks.installedInApplications = true;
  }
  const app = installedApp || extractedApp;
  assert.equal(await bundleHash(app), manifest.bundleSha256);
  report.checks.exactQualifiedBundleExtracted = true;
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  execFileSync("/usr/bin/xcrun", ["stapler", "validate", app]);
  execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
  report.checks.signatureStapleAndGatekeeper = true;
  // Set quarantine as a browser download would. Never clear it or disable Gatekeeper.
  execFileSync("/usr/bin/xattr", [
    "-w",
    "com.apple.quarantine",
    `0083;${Math.floor(Date.now() / 1000).toString(16)};crackedcode-release-test;`,
    app,
  ]);
  assert.ok(
    execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", app], {
      encoding: "utf8",
    }).trim(),
  );
  report.checks.quarantinedInstall = true;
  await save();
  const launchStarted = Date.now();
  spawn(
    "/usr/bin/open",
    [
      "-n",
      "-a",
      app,
      "--env",
      "CRACKEDCODE_ISOLATED=1",
      "--env",
      "PATH=/usr/bin:/bin",
      "--args",
      "--user-data-dir",
      profile,
      "--shared-data-dir",
      root + "/shared",
      "--extensions-dir",
      root + "/extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      "--remote-debugging-port=9380",
      workspace,
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  for (let i = 0; i < 1800 && !b; i++) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:9380");
    } catch {
      await sleep(100);
    }
  }
  assert.ok(b, "Quarantined app must launch without removing quarantine");
  report.startupElapsedMs = Date.now() - launchStarted;
  report.checks.applicationOpenedThroughLaunchServices = true;
  let agent, page;
  for (let i = 0; i < 300 && !agent; i++) {
    page = b.contexts()[0].pages()[0];
    if (page)
      for (const f of page.frames())
        if (
          await f
            .locator('textarea[aria-label="Message crackedcode"]')
            .count()
            .catch(() => 0)
        )
          agent = f;
    if (!agent) await sleep(100);
  }
  assert.ok(agent);
  const state = await agent.evaluate(async () => ({
    models: await (await fetch("/api/models")).json(),
    boot: await (await fetch("/api/bootstrap")).json(),
    media: await (await fetch("/api/media/native/status")).json(),
  }));
  assert.equal(state.models.models.length, 0);
  assert.equal(state.boot.sessions.length, 0);
  assert.equal(state.media.packs.filter((p) => p.installed).length, 0);
  report.checks.nativeFirstLaunchWithEmptyStorage = true;
  await page.screenshot({ path: root + "/first-launch.png" });
  assert.equal(await bundleHash(app), manifest.bundleSha256);
  report.passed = true;
  report.completedAt = new Date().toISOString();
  console.log("Release archive install qualified", root);
} catch (e) {
  report.passed = false;
  report.error = e.stack;
  throw e;
} finally {
  await save();
  if (b) {
    await (
      await b.newBrowserCDPSession()
    )
      .send("Browser.close")
      .catch(() => {});
    await b.close().catch(() => {});
    if (installedApp) {
      await fs.rename(installedApp, apps + "/crackedcode.app");
      report.checks.installedAppReturnedToQA = true;
      await save();
    }
  }
  await log.close();
}
