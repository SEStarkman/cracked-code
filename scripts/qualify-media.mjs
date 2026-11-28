import {candidateApp} from "./qa-inputs.mjs";
// Native UI + actual bundled diffusion inference. Model cache must contain verified pinned packs.
import fs from "node:fs/promises";
import path from "node:path";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const source = path.resolve(
    process.argv[2] || candidateApp,
  ),
  cache = process.argv[3];
if (!cache) throw Error("Pass the verified native models directory");
const root = path.resolve(".tmp/native-ui-" + Date.now()),
  app = path.join(root, "Applications/crackedcode.app"),
  workspace = path.join(root, "workspace"),
  profile = path.join(root, "profile"),
  media = path.join(
    profile,
    "User/globalStorage/starklabs.crackedcode-local/media",
  );
await fs.cp(source, app, {
  recursive: true,
  verbatimSymlinks: true,
  mode: constants.COPYFILE_FICLONE,
});
await fs.mkdir(workspace);
await fs.writeFile(
  path.join(workspace, "app.ts"),
  "export const nativeMediaTest = true;\n",
);
await fs.writeFile(".tmp/native-ui-latest-root.txt", root);
const report = {
    root,
    app,
    bundleSha256: await bundleHash(app),
    startedAt: new Date().toISOString(),
    checks: {},
  },
  save = () =>
    fs.writeFile(
      path.join(root, "report.json"),
      JSON.stringify(report, null, 2),
    ),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser, page, frame, child;
const log = await fs.open(path.join(root, "app.log"), "a"),
  port = 9357,
  args = [
    "--user-data-dir",
    profile,
    "--shared-data-dir",
    path.join(root, "shared"),
    "--extensions-dir",
    path.join(root, "extensions"),
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-workspace-trust",
    "--remote-debugging-port=" + port,
    workspace,
  ];
async function launch() {
  child = spawn(path.join(app, "Contents/MacOS/VSCodium"), args, {
    env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
    stdio: ["ignore", log.fd, log.fd],
  });
  for (let i = 0; i < 200 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    } catch {
      await sleep(100);
    }
  }
  assert.ok(browser);
  for (let i = 0; i < 200 && !page; i++) {
    page = browser.contexts()[0].pages()[0];
    if (!page) await sleep(100);
  }
  assert.ok(page);
  let ready = false;
  for (let i = 0; i < 200 && !ready; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator('textarea[aria-label="Message crackedcode"]')
          .count()
          .catch(() => 0)
      )
        ready = true;
    if (!ready) await sleep(100);
  }
  assert.ok(ready);
}
async function create() {
  await page.bringToFront();
  await page
    .getByRole("button", { name: /Create Image or Video/ })
    .first()
    .click();
  for (let i = 0; i < 200 && !frame; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator(".media-studio")
          .count()
          .catch(() => 0)
      )
        frame = f;
    if (!frame) await sleep(100);
  }
  assert.ok(frame);
  await frame.getByRole("status").filter({ hasText: "On device" }).waitFor();
}
async function quit() {
  if (browser) {
    try {
      await (await browser.newBrowserCDPSession()).send("Browser.close");
    } catch {}
    await browser.close().catch(() => {});
    browser = page = frame = null;
  }
  await sleep(1000);
}
async function rpc(route) {
  return frame.evaluate(
    async (route) => await (await fetch("/api" + route)).json(),
    route,
  );
}
async function waitJob(prompt) {
  for (let i = 0; i < 240; i++) {
    const j = (await rpc("/media/native/jobs")).jobs.find(
      (j) => j.prompt === prompt,
    );
    if (j?.status === "running" && j.progress?.step < j.progress?.total) {
      const progress = frame.locator(".media-preview-empty small");
      if (await progress.count()) {
        assert.match(await progress.innerText(), /steps/);
        report.checks.liveNativeProgress = true;
      }
    }
    if (j?.status === "failed") throw Error(j.error);
    if (j?.status === "complete") return j;
    await sleep(2000);
  }
  throw Error("Generation timed out");
}
async function settings(values) {
  const d = frame.locator(".media-advanced");
  if ((await d.getAttribute("open")) === null)
    await d.locator("summary").click();
  for (const [key, value] of Object.entries(values))
    await frame
      .getByRole("spinbutton", { name: key, exact: true })
      .fill(String(value));
  await d.locator("summary").click();
}
async function generate(prompt) {
  await frame.getByRole("textbox", { name: "Creation prompt" }).fill(prompt);
  await frame.getByRole("button", { name: "Generate", exact: true }).click();
  return waitJob(prompt);
}
try {
  await launch();
  await create();
  let s = await rpc("/media/native/status");
  assert.ok(s.available);
  assert.ok(s.packs.every((p) => !p.installed));
  report.checks.freshNativeEngine = true;
  await frame.getByRole("button", { name: "Models", exact: true }).click();
  const row = frame
    .locator(".media-model-entry")
    .filter({ has: frame.getByText("FLUX.2 Klein 4B", { exact: true }) });
  await row.getByRole("button", { name: "Download", exact: true }).click();
  await row.getByRole("button", { name: "Pause", exact: true }).waitFor();
  await row.getByRole("button", { name: "Pause", exact: true }).click();
  await row
    .getByRole("button", { name: "Resume", exact: true })
    .waitFor({ timeout: 30000 });
  report.checks.nativeDownloadControls = true;
  await page.keyboard.press("Escape");
  assert.equal(await frame.getByRole("dialog").count(), 0);
  report.checks.modelsKeyboard = true;
  await quit();
  const catalog = JSON.parse(
    await fs.readFile("server/native-media-catalog.json", "utf8"),
  );
  for (const p of catalog)
    for (const a of p.files) {
      const from = path.join(path.resolve(cache), p.id, a.filename),
        receipt = JSON.parse(
          await fs.readFile(from + ".verified.json", "utf8"),
        ),
        stat = await fs.stat(from);
      assert.equal(receipt.sha256, a.sha256);
      assert.equal(receipt.mtime, stat.mtimeMs);
      assert.equal(stat.size, a.size);
      const to = path.join(media, "native/models", p.id, a.filename);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to, constants.COPYFILE_FICLONE);
      const copied = await fs.stat(to);
      await fs.writeFile(
        to + ".verified.json",
        JSON.stringify({ sha256: a.sha256, mtime: copied.mtimeMs }),
      );
    }
  await launch();
  await create();
  s = await rpc("/media/native/status");
  assert.ok(s.packs.every((p) => p.installed));
  report.checks.completeManagedPacks = true;
  await settings({ Width: 512, Height: 512, Seed: 73 });
  const imagePrompt =
    "A photorealistic portrait of a fictional adult woman with brown eyes, short curly auburn hair and freckles, teal shirt, studio background, waist-up";
  const image = await generate(imagePrompt);
  report.image = image;
  await frame.getByAltText("Generated image").waitFor();
  await frame
    .locator(".media-studio")
    .screenshot({ path: path.join(root, "image.png") });
  await save();
  await frame.getByRole("button", { name: "Export", exact: true }).click();
  await fs.writeFile(
    path.join(root, "awaiting-export"),
    "native-image-export.png",
  );
  console.log("Awaiting native export: " + root);
  for (let i = 0; i < 180; i++) {
    if (
      await fs.access(path.join(workspace, "native-image-export.png")).then(
        () => true,
        () => false,
      )
    )
      break;
    await sleep(1000);
  }
  assert.deepEqual(
    await fs.readFile(path.join(workspace, "native-image-export.png")),
    await fs.readFile(path.join(media, "assets", image.outputs[0].id + ".png")),
  );
  report.checks.nativeExport = true;
  console.log("Native export passed");
  await frame
    .getByRole("button", { name: "Use as reference", exact: true })
    .click();
  await frame
    .getByRole("button", { name: "Save character", exact: true })
    .click();
  await frame
    .getByRole("textbox", { name: "Character name", exact: true })
    .fill("Auburn character");
  await frame.getByRole("button", { name: "Save", exact: true }).click();
  for (let i = 0; i < 100; i++) {
    if (
      (await frame
        .getByRole("combobox", { name: "Character", exact: true })
        .inputValue()) !== ""
    )
      break;
    await sleep(100);
  }
  assert.ok(
    await frame
      .getByRole("combobox", { name: "Character", exact: true })
      .inputValue(),
  );
  report.checks.savedCharacter = true;
  const editedPrompt =
    "Show the same woman smiling on a city street in a yellow raincoat. Keep her facial features and hair unchanged.";
  report.edited = await generate(editedPrompt);
  assert.equal(report.edited.references[0], image.outputs[0].id);
  await frame.getByAltText("Generated image").waitFor();
  await frame
    .locator(".media-studio")
    .screenshot({ path: path.join(root, "reference.png") });
  report.checks.referenceGuidedImage = true;
  await save();
  await frame.getByRole("tab", { name: "Video", exact: true }).click();
  await settings({ Width: 384, Height: 384, Steps: 30, Frames: 9, Seed: 79 });
  const videoPrompt =
    "The same woman turns slightly toward the camera and smiles, natural gentle movement.";
  const video = await generate(videoPrompt);
  report.video = video;
  assert.equal(video.outputs[0].mime, "video/webm");
  assert.equal(video.outputs[1].mime, "image/png");
  await frame.getByLabel("Generated video").waitFor();
  await frame.getByLabel("Generated video").evaluate((v) => v.play());
  await frame
    .locator(".media-studio")
    .screenshot({ path: path.join(root, "video.png") });
  report.checks.nativeCharacterToVideo = true;
  await save();
  console.log("Native UI generation passed");
  const primary = page.getByRole("button", { name: /Toggle Primary Side Bar/ });
  if (await primary.count()) await primary.first().click();
  const secondary = page.getByRole("button", {
    name: /Hide Secondary Side Bar/,
  });
  if (await secondary.count()) await secondary.first().click();
  await page.setViewportSize({ width: 650, height: 1000 });
  await sleep(300);
  const size = await frame.evaluate(() => ({
    width: innerWidth,
    scroll: document.querySelector(".media-studio").scrollWidth,
    client: document.querySelector(".media-studio").clientWidth,
  }));
  assert.ok(size.width > 260 && size.width <= 650);
  assert.ok(size.scroll <= size.client + 1);
  await frame
    .locator(".media-studio")
    .screenshot({ path: path.join(root, "narrow.png") });
  report.checks.narrowRenderedLayout = size;
  await quit();
  await launch();
  await create();
  const restored = await rpc("/media/native/jobs");
  assert.ok(restored.characters.some((c) => c.name === "Auburn character"));
  assert.ok(
    restored.jobs.some((j) => j.id === video.id && j.status === "complete"),
  );
  await frame
    .locator(".media-history>button")
    .filter({ hasText: videoPrompt })
    .click();
  await frame.getByLabel("Generated video").waitFor();
  await frame.getByLabel("Generated video").evaluate((v) => v.play());
  report.checks.historyCharactersAndPlaybackAfterRestart = true;
  await quit();
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.passed = true;
  report.completedAt = new Date().toISOString();
  await save();
  console.log("Native Create acceptance passed: " + root);
} catch (e) {
  report.error = e.stack;
  await save();
  console.error(e.stack);
  process.exitCode = 1;
} finally {
  await quit();
  if (child?.exitCode === null) child.kill("SIGTERM");
  await log.close();
}
