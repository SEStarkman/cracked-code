import { chromium } from "playwright";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
const root = ".tmp/website-" + Date.now();
await fs.mkdir(root, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 1000 },
  deviceScaleFactor: 1,
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
const hosting = JSON.parse(await fs.readFile("website/firebase.json", "utf8"));
const security = Object.fromEntries(
  hosting.hosting.headers[0].headers.map((h) => [h.key, h.value]),
);
await page.route("http://127.0.0.1:5180/**", async (route) => {
  const response = await route.fetch();
  await route.fulfill({
    response,
    headers: { ...response.headers(), ...security },
  });
});
const report = { root, checks: {} };
try {
  await page.goto("http://127.0.0.1:5180");
  await page.getByRole("heading", { level: 1 }).waitFor();
  assert.equal(
    await page
      .getByRole("link", { name: "Download for Apple silicon", exact: true })
      .count(),
    0,
  );
  assert.ok(
    await page
      .getByText("Download not available yet", { exact: true })
      .isVisible(),
  );
  assert.equal(
    await page.locator("#hero-download").getAttribute("href"),
    "#download",
  );
  report.checks.unqualifiedDownloadUnavailable = true;
  const first = await page.locator("#selection-name").innerText();
  await page.waitForTimeout(2800);
  assert.notEqual(await page.locator("#selection-name").innerText(), first);
  await page.getByRole("button", { name: "Pause model animation" }).click();
  const paused = await page.locator("#selection-name").innerText();
  await page.waitForTimeout(2800);
  assert.equal(await page.locator("#selection-name").innerText(), paused);
  report.checks.verticalAnimationAndPause = true;
  await page.screenshot({ path: root + "/desktop.png", fullPage: true });
  await page.screenshot({ path: root + "/hero.png" });
  await page.getByRole("tab", { name: "Image", exact: true }).click();
  assert.match(await page.locator("#selection-name").innerText(), /FLUX/);
  assert.equal(
    await page.locator(".model-row").count(),
    1,
    "A single model must not be repeated as multiple results",
  );
  await page
    .getByRole("tab", { name: "Image", exact: true })
    .press("ArrowRight");
  assert.equal(
    await page
      .getByRole("tab", { name: "Video", exact: true })
      .getAttribute("aria-selected"),
    "true",
  );
  assert.match(await page.locator("#selection-name").innerText(), /LTX/);
  await page.getByRole("tab", { name: "Video", exact: true }).press("Home");
  assert.equal(
    await page
      .getByRole("tab", { name: "All", exact: true })
      .getAttribute("aria-selected"),
    "true",
  );
  report.checks.typeTabsAndKeyboard = true;
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.ok(await page.getByRole("heading", { level: 1 }).isVisible());
    await page.screenshot({
      path: root + `/width-${width}.png`,
      fullPage: true,
    });
  }
  report.checks.responsiveNoHorizontalOverflow = true;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await page.getByRole("button", { name: "Play model animation" }).waitFor();
  const still = await page.locator("#selection-name").innerText();
  await page.waitForTimeout(2900);
  assert.equal(await page.locator("#selection-name").innerText(), still);
  report.checks.reducedMotion = true;
  await page
    .getByText("Do I need Python, LM Studio, or ComfyUI?", { exact: true })
    .click();
  assert.ok(
    await page
      .getByText("The app manages its inference runtimes.", { exact: false })
      .isVisible(),
  );
  report.checks.requirementsDisclosure = true;
  await page.route("**/release.json", (r) =>
    r.fulfill({
      json: {
        status: "released",
        version: "0.12.0",
        distributionAllowed: true,
        signing: "Developer ID",
        notarized: true,
        freshInstallPassed: false,
        sha256: "a".repeat(64),
        platform: "darwin",
        arch: "arm64",
        artifact: "https://example.com/a.zip",
        checksum: "https://example.com/a.sha256",
        manifest: "https://example.com/a.json",
      },
    }),
  );
  await page.reload();
  assert.equal(await page.locator("#download-link").isVisible(), false);
  assert.equal(
    await page.locator("#hero-download").getAttribute("href"),
    "#download",
  );
  report.checks.incompleteReleaseRejected = true;
  await page.unroute("**/release.json");
  await page.route("**/release.json", (r) =>
    r.fulfill({
      json: {
        status: "released",
        version: "0.12.0",
        distributionAllowed: true,
        signing: "Developer ID",
        notarized: true,
        freshInstallPassed: true,
        sha256: "a".repeat(64),
        platform: "darwin",
        arch: "arm64",
        artifact: "https://example.com/a.zip",
        checksum: "https://example.com/a.sha256",
        manifest: "https://example.com/a.json",
      },
    }),
  );
  await page.reload();
  await page
    .getByRole("link", { name: "Download for Apple silicon", exact: true })
    .waitFor();
  assert.equal(
    await page.locator("#download-link").getAttribute("href"),
    "https://example.com/a.zip",
  );
  assert.equal(
    await page.locator("#hero-download").getAttribute("href"),
    "https://example.com/a.zip",
  );
  report.checks.qualifiedManifestEnablesLink = true;
  await page.unroute("**/release.json");
  assert.deepEqual(errors, []);
  report.checks.noBrowserErrors = true;
  report.passed = true;
  console.log(JSON.stringify(report));
} finally {
  await fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
  await browser.close();
}
