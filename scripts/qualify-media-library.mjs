import { librarySelect, libraryCategory } from "./library-select.mjs";
// Native live discovery, real new image-weight download, and image/video inference.
// Optional cache is pinned public media weights/runtime only; no user media or characters.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { constants } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version,
  source = path.resolve(
    process.argv[2] || `.tmp/candidate-${version}/crackedcode.app`,
  ),
  cache = process.argv[3],
  cold = process.argv.includes("--cold");
if (!cache && !cold)
  throw Error(
    "Pass --cold for a fresh public download or a verified public native-media cache",
  );
const root = path.resolve(
    ".tmp/" + (cold ? "fresh-media-" : "media-library-") + Date.now(),
  ),
  app = root + "/Applications/crackedcode.app",
  profile = root + "/profile",
  media = profile + "/User/globalStorage/starklabs.crackedcode-local/media",
  port = 9374;
await fs.mkdir(root + "/Applications", { recursive: true });
execFileSync("/bin/cp", ["-cRp", source, app]);
await fs.mkdir(root + "/workspace");
await fs.mkdir(".tmp/media-library", { recursive: true });
await fs.writeFile(".tmp/media-library/latest-root.txt", root);
const catalog = JSON.parse(
    await fs.readFile("server/native-media-catalog.json", "utf8"),
  ),
  runtime = JSON.parse(
    await fs.readFile("server/training-runtime.json", "utf8"),
  );
if (!cold) {
  for (const p of catalog.filter((p) => ["klein", "ltx"].includes(p.id)))
    for (const a of p.files) {
      const src = path.join(cache, "models", p.id, a.filename),
        dest = path.join(media, "native/models", p.id, a.filename),
        r = JSON.parse(await fs.readFile(src + ".verified.json", "utf8")),
        s = await fs.stat(src);
      assert.equal(s.size, a.size);
      assert.equal(r.sha256, a.sha256);
      assert.equal(r.mtime, s.mtimeMs);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(src, dest, constants.COPYFILE_FICLONE);
      await fs.writeFile(
        dest + ".verified.json",
        JSON.stringify({
          sha256: a.sha256,
          mtime: (await fs.stat(dest)).mtimeMs,
        }),
      );
    }
  await fs.mkdir(path.join(media, "native/training/runtime"), {
    recursive: true,
  });
  execFileSync("/bin/cp", [
    "-cRp",
    path.join(cache, "training/runtime", runtime.version),
    path.join(media, "native/training/runtime", runtime.version),
  ]);
}
const report = {
    root,
    app,
    bundleSha256: await bundleHash(app),
    assets: cold
      ? "Empty native profile; ALL model weights and managed Python/wheels downloaded from public pinned URLs; no copied caches, user photos, characters, chats or Python environment"
      : "Existing checksum-pinned public companion weights and managed runtime copied with APFS clones; new Q4 image diffusion weights downloaded live; no user photos, characters, chats or Python environment",
    coldInstall: cold,
    startedAt: new Date().toISOString(),
    checks: {},
  },
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await save();
const log = await fs.open(root + "/app.log", "a");
let b, p, agent, lib, create;
async function launch() {
  spawn(
    app + "/Contents/MacOS/VSCodium",
    [
      "--user-data-dir",
      profile,
      "--shared-data-dir",
      root + "/shared",
      "--extensions-dir",
      root + "/extensions",
      "--disable-workspace-trust",
      "--skip-welcome",
      "--skip-release-notes",
      "--remote-debugging-port=" + port,
      root + "/workspace",
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  b = null;
  for (let i = 0; i < 250 && !b; i++) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:" + port);
    } catch {
      await sleep(100);
    }
  }
  assert.ok(b);
  p = null;
  agent = null;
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
  assert.ok(agent);
  lib = null;
  create = null;
}
async function quit() {
  if (b) {
    await (
      await b.newBrowserCDPSession()
    )
      .send("Browser.close")
      .catch(() => {});
    await b.close().catch(() => {});
    b = null;
  }
  await sleep(1000);
}
async function rpc(route, data) {
  return agent.evaluate(
    async ({ route, data }) => {
      const boot = await (await fetch("/api/bootstrap")).json();
      const r = await fetch("/api" + route, {
        method: data ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Crackedcode-Client": boot.clientToken,
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      return d;
    },
    { route, data },
  );
}
async function library() {
  await agent.locator(".model-button").click();
  await agent
    .getByRole("button", { name: "Manage models", exact: true })
    .click();
  for (let i = 0; i < 200 && !lib; i++) {
    for (const f of p.frames())
      if (
        await f
          .locator(".model-library")
          .isVisible()
          .catch(() => false)
      )
        lib = f;
    if (!lib) await sleep(100);
  }
  assert.ok(lib);
}
async function search(task, repo) {
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await libraryCategory(lib, task);
  await lib.getByLabel("Search Hugging Face models").fill(repo);
  await sleep(700);
  const row = lib
    .locator(".library-item")
    .filter({ has: lib.getByText(repo.split("/")[1], { exact: true }) });
  await row.getByText(/Estimated fit/).waitFor({ timeout: 90000 });
  await row.getByRole("button", { name: "Choose files", exact: true }).click();
  await lib.getByLabel("Media weights").waitFor();
  return lib.getByRole("region", { name: "Media download details" });
}
async function pack(id, condition, timeout = cold ? 1800000 : 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const s = (await rpc("/media/native/status")).packs.find(
      (p) => p.id === id,
    );
    if (s?.download?.status === "error") throw Error(s.download.error);
    if (await condition(s)) return s;
    await sleep(200);
  }
  throw Error("Media pack timed out " + id);
}
async function findCreate() {
  for (let i = 0; i < 250 && !create; i++) {
    for (const f of p.frames())
      if (
        await f
          .locator(".media-studio")
          .isVisible()
          .catch(() => false)
      )
        create = f;
    if (!create) await sleep(100);
  }
  assert.ok(create);
  await create.getByLabel("Creation prompt").waitFor();
}
async function finished(id) {
  const end = Date.now() + 600000;
  while (Date.now() < end) {
    const j = (await rpc("/media/native/jobs")).jobs.find((j) => j.id === id);
    if (["failed", "cancelled", "interrupted"].includes(j?.status))
      throw Error(j.error || j.status);
    if (j?.status === "complete") return j;
    await sleep(1000);
  }
  throw Error("Generation timed out");
}
try {
  await launch();
  if (cold) {
    assert.equal((await rpc("/models")).models.length, 0);
    assert.equal(
      (await rpc("/media/native/status")).packs.filter((p) => p.installed)
        .length,
      0,
    );
    assert.equal((await rpc("/media/training/status")).ready, false);
    report.checks.emptyModelsAndRuntime = true;
    await save();
  }
  await library();
  await search("image", "leejet/FLUX.2-klein-4B-GGUF");
  await librarySelect(lib, "Media weights", {
    label: "flux-2-klein-4b-Q4_0.gguf",
  });
  const details = await rpc("/model-library/media/repository", {
    repo: "leejet/FLUX.2-klein-4B-GGUF",
    revision: "3b1f5a9dc3abb32238b053aeb3d823c30afdacbd",
    task: "image",
  });
  const image = details.variants.find((v) => v.filename.includes("Q4_0"));
  assert.ok(image.compatible);
  report.imageModel = image;
  report.checks.liveImageDiscoveryAndCompanions = true;
  await p.screenshot({ path: root + "/image-download.png" });
  await lib
    .getByRole("region", { name: "Media download details" })
    .getByRole("button", { name: /^(Download model|Install engine & model)$/ })
    .click();
  await pack(
    image.id,
    async (p) =>
      p?.download &&
      ((
        await fs
          .stat(
            path.join(
              media,
              "native/models",
              image.id,
              image.filename + ".partial",
            ),
          )
          .catch(() => null)
      )?.size || 0) > 1048576,
  );
  await lib
    .getByRole("button", { name: "Transfers", exact: false })
    .first()
    .click();
  const row = lib.locator(".library-item").filter({
    has: lib.getByText(/FLUX.2-klein-4B-GGUF · flux-2-klein-4b-Q4_0.gguf/),
  });
  await row.getByRole("button", { name: /Pause/ }).click();
  const paused = await pack(image.id, (p) => p?.download?.status === "paused");
  assert.ok(paused.download.bytes > 1048576);
  report.downloadPausedBytes = paused.download.bytes;
  await quit();
  await launch();
  await library();
  await lib
    .getByRole("button", { name: "Transfers", exact: false })
    .first()
    .click();
  await lib
    .locator(".library-item")
    .filter({
      has: lib.getByText(/FLUX.2-klein-4B-GGUF · flux-2-klein-4b-Q4_0.gguf/),
    })
    .getByRole("button", { name: "Resume", exact: true })
    .click();
  await pack(image.id, (p) => p?.installed, cold ? 1800000 : 300000);
  report.checks.liveDownloadPauseRestartResume = true;
  await save();
  await search("video", "dgrauet/ltx-2.3-mlx-q4");
  const videoDetail = await rpc("/model-library/media/repository", {
    repo: "dgrauet/ltx-2.3-mlx-q4",
    revision: "f306259444116d71927188af2fbbf7fdc1a8089a",
    task: "video",
  });
  const video = videoDetail.variants[0];
  assert.equal(video.files, 28);
  assert.ok(video.compatible);
  report.videoModel = video;
  await lib
    .getByRole("region", { name: "Media download details" })
    .getByRole("button", { name: /^(Download model|Install engine & model)$/ })
    .click();
  await pack(video.id, (p) => p?.installed, cold ? 1800000 : 180000);
  report.checks.liveVideoDiscoveryAndVerifiedDependencies = true;
  await lib.getByRole("button", { name: "My models", exact: true }).click();
  await libraryCategory(lib, "image");
  const imageRow = lib.locator(".library-item").filter({
    has: lib.getByText(/FLUX.2-klein-4B-GGUF · flux-2-klein-4b-Q4_0.gguf/),
  });
  await imageRow
    .getByRole("button", { name: "Open Create", exact: true })
    .click();
  await findCreate();
  await create.getByLabel("Generation model").selectOption(image.id);
  await create
    .getByLabel("Creation prompt")
    .fill(
      "A red ceramic ball on a wooden table, soft natural window light, detailed photograph.",
    );
  await create.getByRole("button", { name: "Generate", exact: true }).click();
  let job;
  for (let i = 0; i < 150 && !job; i++) {
    job = (await rpc("/media/native/jobs")).jobs.find(
      (j) => j.imageModel === image.id && j.kind === "image",
    );
    if (!job) await sleep(100);
  }
  assert.ok(job);
  report.image = await finished(job.id);
  assert.ok(report.image.modelSnapshots.some((p) => p.id === image.id));
  assert.equal(report.image.outputs[0].mime, "image/png");
  await create
    .getByAltText(/Generated/)
    .first()
    .waitFor({ timeout: 30000 })
    .catch(() => {});
  await p.screenshot({ path: root + "/generated-image.png" });
  report.checks.realImageFromDownloadedVariant = true;
  await save();
  await create.getByRole("tab", { name: "Video", exact: true }).click();
  await create.getByLabel("Generation model").selectOption(video.id);
  await create.getByLabel("Video length").selectOption("2");
  await create.getByLabel("Video resolution").selectOption("512x320");
  await create
    .getByLabel("Creation prompt")
    .fill(
      "A red ball rolls gently across a wooden table in a continuous 2 second landscape video, fixed camera, natural light.",
    );
  await create.getByRole("button", { name: "Generate", exact: true }).click();
  let videoJob;
  for (let i = 0; i < 150 && !videoJob; i++) {
    videoJob = (await rpc("/media/native/jobs")).jobs.find(
      (j) => j.videoModel === video.id && j.kind === "video",
    );
    if (!videoJob) await sleep(100);
  }
  assert.ok(videoJob);
  report.video = await finished(videoJob.id);
  assert.ok(report.video.modelSnapshots.some((p) => p.id === video.id));
  assert.equal(report.video.outputs[0].mime, "video/mp4");
  await create.getByLabel("Generated video").waitFor();
  const playback = await create
    .getByLabel("Generated video")
    .evaluate(async (v) => {
      await v.play();
      return {
        width: v.videoWidth,
        height: v.videoHeight,
        duration: v.duration,
      };
    });
  assert.ok(playback.duration > 1);
  assert.equal(playback.width, 512);
  report.playback = playback;
  report.checks.realVideoFromSelectedPack = true;
  await p.screenshot({ path: root + "/generated-video.png" });
  await save();
  // Unsupported models remain visible and are never green or offered as runnable downloads.
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await libraryCategory(lib, "image");
  await lib
    .getByLabel("Search Hugging Face models")
    .fill("black-forest-labs/FLUX.2-dev");
  await sleep(1000);
  const unsupported = await rpc(
    "/model-library/search?" +
      new URLSearchParams({
        task: "image",
        q: "black-forest-labs/FLUX.2-dev",
        fit: "fits",
        sort: "popular",
      }),
  );
  assert.equal(unsupported.entries.length, 0);
  report.checks.unsupportedExcluded = true;
  const state = await rpc("/media/native/status");
  assert.equal(state.selection.image, image.id);
  assert.equal(state.selection.video, video.id);
  if (cold) {
    await create
      .getByRole("button", { name: "Train character", exact: true })
      .click();
    await create
      .getByRole("dialog", { name: "Train character" })
      .getByRole("button", { name: /^(Download tools|Resume download)$/ })
      .click();
    const deadline = Date.now() + 1800000;
    let ready = false;
    while (Date.now() < deadline) {
      const status = await rpc("/media/training/status");
      if (status.setup?.status === "failed") throw Error(status.setup.error);
      const packs = (await rpc("/media/native/status")).packs;
      if (status.ready && packs.some((p) => p.id === "klein" && p.installed)) {
        ready = true;
        break;
      }
      await sleep(1000);
    }
    assert.ok(ready, "Cold character tools and model snapshots must install");
    report.checks.coldCharacterToolsSetup = true;
    await create
      .getByRole("button", { name: "Close character training" })
      .click();
    await save();
  }
  await rpc("/settings", { offline: true });
  const cached = await rpc(
    "/model-library/search?" +
      new URLSearchParams({
        task: "image",
        q: "leejet/FLUX.2-klein-4B-GGUF",
        fit: "fits",
        sort: "latest",
        limit: "24",
      }),
  );
  assert.equal(cached.cached, true);
  assert.ok(
    cached.entries.some((e) => e.repo === "leejet/FLUX.2-klein-4B-GGUF"),
  );
  report.checks.offlineDiscoveryCache = true;
  await quit();
  await launch();
  const restored = await rpc("/media/native/status");
  assert.equal(restored.selection.image, image.id);
  assert.equal(restored.selection.video, video.id);
  assert.equal(
    (await rpc("/media/native/jobs")).jobs.filter(
      (j) => j.status === "complete",
    ).length,
    2,
  );
  assert.equal((await rpc("/bootstrap")).sessions.length, 0);
  report.checks.restartModelsSelectionAndOutputs = true;
  await quit();
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.checks.immutableBundle = true;
  report.passed = true;
  report.completedAt = new Date().toISOString();
  await save();
  console.log("Media discovery and generation qualified", root);
} catch (e) {
  report.error = e.stack;
  report.passed = false;
  if (p && !p.isClosed())
    await p.screenshot({ path: root + "/failure.png" }).catch(() => {});
  throw e;
} finally {
  await save();
  await quit();
  await log.close();
}
