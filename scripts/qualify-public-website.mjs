// Read-only verification against the actual deployed site and download bytes.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { chromium } from "playwright";
const base = "https://starklabs-crackedcode.web.app";
const root = path.resolve(".tmp/public-website-" + Date.now());
await fs.mkdir(root, { recursive: true });
const report = {
  root,
  url: base,
  checks: {},
  startedAt: new Date().toISOString(),
};
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const response = await page.goto(base);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["cache-control"], /no-cache/);
  assert.match(
    response.headers()["content-security-policy"],
    /default-src 'self'/,
  );
  assert.equal(response.headers()["x-content-type-options"], "nosniff");
  report.checks.realHTTPSAndSecurityHeaders = true;
  const version = await (await page.request.get(base + "/version.json")).json();
  assert.match(version.sourceCommit, /^[a-f0-9]{40}$/);
  if (process.argv[2]) assert.equal(version.sourceCommit, process.argv[2]);
  report.sourceCommit = version.sourceCommit;
  for (const [selector, attribute] of [
    ['script[src*="app.js"]', "src"],
    ['link[href*="style.css"]', "href"],
  ]) {
    const asset = await page.locator(selector).getAttribute(attribute);
    assert.equal(
      new URL(asset, base).searchParams.get("v"),
      version.sourceCommit,
    );
  }
  report.checks.revisionSpecificAssets = true;
  const release = await (await page.request.get(base + "/release.json")).json();
  report.release = release;
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(250);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `Overflow at ${width}`,
    );
    await page.screenshot({ path: root + `/${width}.png`, fullPage: true });
  }
  report.checks.responsivePublicSite = true;
  assert.deepEqual(errors, []);
  report.checks.noBrowserErrors = true;
  if (release.status === "released") {
    const link = page.getByRole("link", { name: /Download for Apple silicon/ });
    await link.waitFor();
    assert.match(
      await page.locator("#release-status").innerText(),
      /^Preview /,
    );
    report.checks.previewDisclosure = true;
    assert.equal(await link.getAttribute("href"), release.artifact);
    const download = await page.request.get(release.artifact);
    assert.equal(download.status(), 200);
    const bytes = await download.body(),
      digest = crypto.createHash("sha256").update(bytes).digest("hex");
    assert.equal(digest, release.sha256);
    const checksum = await page.request.get(release.checksum);
    assert.equal(checksum.status(), 200);
    assert.ok((await checksum.text()).startsWith(digest));
    report.archive = path.join(
      root,
      path.basename(new URL(release.artifact).pathname),
    );
    await fs.writeFile(report.archive, bytes);
    report.checks.publicZIPAndChecksum = true;
  } else {
    assert.equal(release.status, "pending");
    report.checks.pendingDownload = true;
  }
  report.passed = true;
} catch (e) {
  report.error = e.stack;
  throw e;
} finally {
  await fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
  await browser.close();
  console.log(root);
}
