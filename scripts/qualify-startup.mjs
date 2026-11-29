import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const root = path.resolve(".tmp/signed-startup-" + Date.now()),
  app = root + "/Applications/crackedcode.app";
await fs.mkdir(root + "/Applications", { recursive: true });
await fs.mkdir(root + "/workspace");
execFileSync("/bin/cp", ["-cRp", process.argv[2], app]);
const report = {
    root,
    bundleSha256: await bundleHash(app),
    startedAt: new Date().toISOString(),
    checks: {},
  },
  log = await fs.open(root + "/app.log", "a"),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let b;
try {
  spawn(
    app + "/Contents/MacOS/VSCodium",
    [
      "--user-data-dir",
      root + "/profile",
      "--shared-data-dir",
      root + "/shared",
      "--extensions-dir",
      root + "/extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      "--remote-debugging-port=9381",
      root + "/workspace",
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  for (let i = 0; i < 250 && !b; i++) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:9381");
    } catch {
      await sleep(100);
    }
  }
  assert.ok(b);
  let agent, p;
  for (let i = 0; i < 250 && !agent; i++) {
    p = b.contexts()[0].pages()[0];
    if (p)
      for (const f of p.frames())
        if (
          await f
            .locator('textarea[aria-label="Message crackedcode"]')
            .count()
            .catch(() => 0)
        )
          agent = f;
    if (!agent) await sleep(100);
  }
  assert.ok(agent, "Signed extension host and agent backend must start");
  const data = await agent.evaluate(async () => ({
    boot: await (await fetch("/api/bootstrap")).json(),
    models: await (await fetch("/api/models")).json(),
  }));
  assert.equal(data.boot.sessions.length, 0);
  assert.equal(data.models.models.length, 0);
  report.checks.signedExtensionHostAndBackend = true;
  report.checks.emptyStorage = true;
  if (process.argv.includes("--updates")) {
    await agent.evaluate(() => fetch("/api/settings", {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({offline:true}),
    }));
    await p.locator(".part.editor").click({position:{x:30,y:80}});
    await p.keyboard.press("F1");
    const command = p.locator(".quick-input-widget input");
    await command.fill(">crackedcode: Check for Updates");
    await command.press("Enter");
    await p.getByText("Update checks are unavailable in Offline mode.", {exact:true}).waitFor();
    report.checks.nativeUpdateCommandRespectsOffline = true;
  }

  await p.screenshot({ path: root + "/startup.png" });
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.passed = true;
  report.completedAt = new Date().toISOString();
  console.log(root + "/report.json");
} catch (e) {
  report.passed = false;
  report.error = e.stack;
  throw e;
} finally {
  await fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
  if (b) {
    await (
      await b.newBrowserCDPSession()
    )
      .send("Browser.close")
      .catch(() => {});
    await b.close().catch(() => {});
  }
  await log.close();
}
