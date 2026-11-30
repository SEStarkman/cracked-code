// Read-only verification against the actual deployed site.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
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
  assert.equal(
    await page.locator("#hero-repository").getAttribute("href"),
    "https://github.com/SEStarkman/cracked-code",
  );
  assert.equal(
    await page.locator("#install-unix").innerText(),
    "curl -fsSL https://starklabs-crackedcode.web.app/install.sh | sh",
  );
  const script = await page.request.get(base + "/install.sh");
  assert.equal(script.status(), 200);
  assert.match(await script.text(), /^#!\/bin\/sh\n/);
  assert.equal(await page.locator('a[href$=".zip"]').count(), 0);
  report.checks.repositoryFirstActions = true;
  report.passed = true;
} catch (e) {
  report.error = e.stack;
  throw e;
} finally {
  await fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
  await browser.close();
  console.log(root);
}
