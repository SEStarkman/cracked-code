// Local website check. Start `node ci/preview.mjs` first; it serves website/ on port 5180.
import { chromium } from "playwright";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
const root = ".tmp/website-" + Date.now();
const base = "http://127.0.0.1:5180";
await fs.mkdir(root, { recursive: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  deviceScaleFactor: 1,
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
const report = { root, checks: {} };
try {
  const response = await page.goto(base);
  assert.match(
    response.headers()["content-security-policy"],
    /default-src 'self'/,
  );
  await page.getByRole("heading", { level: 1 }).waitFor();
  const repository = "https://github.com/SEStarkman/cracked-code";
  assert.equal(
    await page.locator("#hero-repository").getAttribute("href"),
    repository,
  );
  assert.equal(await page.locator('a[href$=".zip"]').count(), 0);
  report.checks.repositoryDownload = true;

  const command = "curl -fsSL https://starklabs-crackedcode.web.app/install.sh | sh";
  assert.equal(await page.locator("#install-unix").innerText(), command);
  const unix = await page.request.get(base + "/install.sh");
  assert.equal(unix.status(), 200);
  assert.match(await unix.text(), /^#!\/bin\/sh\n/);
  const windows = await page.request.get(base + "/install.ps1");
  assert.equal(windows.status(), 200);
  assert.match(await windows.text(), /irm https:\/\/starklabs-crackedcode\.web\.app\/install\.ps1 \| iex/);
  report.checks.installScriptsServed = true;

  const copy = page.getByRole("button", { name: "Copy install command" });
  await copy.click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command);
  await page.getByRole("button", { name: "Copied" }).waitFor();
  await page.getByRole("button", { name: "Copy install command" }).waitFor();
  await page.getByRole("button", { name: "Copy manual install commands" }).click();
  assert.match(
    await page.evaluate(() => navigator.clipboard.readText()),
    /^git clone https:\/\/github\.com\/SEStarkman\/cracked-code\.git\ncd cracked-code\nnpm run desktop:install\nnpm run desktop$/,
  );
  report.checks.iconCopyButtons = true;

  await page.evaluate(() => document.fonts.ready);
  assert.ok(
    await page.evaluate(
      () =>
        document.fonts.check('17px "Red Hat Text"') &&
        document.fonts.check('600 42px "Red Hat Display"') &&
        document.fonts.check('15px "Red Hat Mono"') &&
        [...document.fonts].every((f) => f.status === "loaded"),
    ),
  );
  report.checks.selfHostedFonts = true;

  await page.locator("img").evaluateAll((imgs) =>
    Promise.all(imgs.map((i) => (i.loading = "eager", i.decode()))),
  );
  assert.ok(
    await page.locator("img").evaluateAll((imgs) => imgs.every((i) => i.naturalWidth > 0)),
  );
  report.checks.screenshotsLoad = true;
  await page.screenshot({ path: root + "/desktop.png", fullPage: true });

  for (const width of [390, 320, 768]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `Overflow at ${width}`,
    );
    assert.ok(await page.getByRole("heading", { level: 1 }).isVisible());
    assert.ok(await copy.isVisible());
    await page.screenshot({
      path: root + `/width-${width}.png`,
      fullPage: true,
    });
  }
  report.checks.responsiveNoHorizontalOverflow = true;

  assert.deepEqual(errors, []);
  report.checks.noBrowserErrors = true;
  report.passed = true;
  console.log(JSON.stringify(report));
} finally {
  await fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
  await browser.close();
}
