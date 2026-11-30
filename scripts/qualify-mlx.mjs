import { candidateApp, requireQaInput } from "./qa-inputs.mjs";
// Real native MLX setup, agent review and model switching during media inference.
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { constants } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const mlxCache = requireQaInput(process.argv[3], "public MLX cache"),
  ggufCache = requireQaInput(process.argv[4], "public GGUF cache"),
  mediaCache = requireQaInput(process.argv[5], "public media cache");
const root = path.resolve(".tmp/mlx-native-" + Date.now()),
  app = root + "/Applications/crackedcode.app",
  profile = root + "/profile",
  global = profile + "/User/globalStorage/starklabs.crackedcode-local",
  workspace = root + "/workspace";
const clone = async (a, b) => {
  await fs.mkdir(path.dirname(b), { recursive: true });
  execFileSync("/bin/cp", ["-cRp", a, b]);
};
await clone(process.argv[2] || candidateApp, app);
await fs.mkdir(workspace);
await fs.writeFile(workspace + "/app.ts", 'export const greeting = "hello";\n');
await clone(mlxCache, global + "/models/fixture/Qwen3.8-27B-8bit");
await clone(ggufCache, global + "/models/Qwen--Qwen3-0.6B-GGUF");
const mediaOrigin = mediaCache;
for (const dir of [
  "models",
  "training/runtime/mlx-media-mflux0.24.0-ltx0.18.0-py3.13.18",
])
  await clone(mediaOrigin + "/" + dir, global + "/media/native/" + dir);
const report = {
  root,
  app,
  bundleSha256: await bundleHash(app),
  checks: {},
  setup:
    "empty coding runtime; actual automatic download/install; explicit public QA weights copied with APFS cloning; no user Python",
  media:
    "existing pinned public model/runtime cache; no characters or user media copied",
};
const save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await fs.writeFile(".tmp/mlx-native-latest-root.txt", root);
await save();
let browser, page, agent, media, child;
const site = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<html><body><canvas width="640" height="400"></canvas><script>const c=document.querySelector("canvas").getContext("2d");c.fillStyle="white";c.fillRect(0,0,640,400);c.fillStyle="red";c.fillRect(65,60,180,180);c.fillStyle="blue";c.beginPath();c.arc(470,150,90,0,2*Math.PI);c.fill();c.fillStyle="black";c.font="64px sans-serif";c.fillText("73",270,350);</script></body></html>',
  );
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const log = await fs.open(root + "/app.log", "a");
async function launch() {
  child = spawn(
    app + "/Contents/MacOS/VSCodium",
    [
      "--user-data-dir",
      profile,
      "--shared-data-dir",
      root + "/shared",
      "--extensions-dir",
      root + "/extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      "--remote-debugging-port=9361",
      workspace,
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  for (let i = 0; i < 200 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9361");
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
  for (let i = 0; i < 250 && !agent; i++) {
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
}
async function rpc(route, body) {
  return agent.evaluate(
    async ({ route, body }) => {
      const b = await (await fetch("/api/bootstrap")).json();
      const r = await fetch("/api" + route, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Crackedcode-Client": b.clientToken,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      return d;
    },
    { route, body },
  );
}
let libraryFrame;
async function library() {
  libraryFrame = null;
  for (const f of page.frames())
    if (
      await f
        .locator(".model-library")
        .isVisible()
        .catch(() => false)
    )
      libraryFrame = f;
  if (!libraryFrame) {
    await page
      .locator('.activitybar .action-label[aria-label="Model Library"]')
      .click();
    for (let i = 0; i < 150 && !libraryFrame; i++) {
      for (const f of page.frames())
        if (
          await f
            .locator(".model-library")
            .isVisible()
            .catch(() => false)
        )
          libraryFrame = f;
      if (!libraryFrame) await sleep(100);
    }
  }
  assert.ok(libraryFrame);
  await libraryFrame
    .getByRole("button", { name: "My models", exact: true })
    .click();
}
async function load(name) {
  await library();
  const row = libraryFrame
    .locator(".library-item")
    .filter({ has: libraryFrame.getByText(name, { exact: true }) });
  if (await row.getByRole("button", { name: "Load", exact: true }).count())
    await row.getByRole("button", { name: "Load", exact: true }).click();
  for (let i = 0; i < 500; i++) {
    const d = await rpc("/models");
    if (d.setup?.status === "downloading")
      report.checks.automaticMLXDownloadObserved = true;
    if (d.setup?.status === "installing")
      report.checks.automaticMLXInstallObserved = true;
    const expected = d.models.find((m) => m.name === name)?.id;
    if (d.active?.id === expected && expected) {
      await row.getByRole("button", { name: "Loaded", exact: true }).waitFor();
      return expected;
    }
    if (!d.loading && d.error) throw Error(d.error);
    await sleep(1000);
  }
  throw Error("Model load timeout");
}
async function send(prompt) {
  if (await page.locator(".notifications-toasts.visible").count()) {
    await page.bringToFront();
    await page.keyboard.press("Escape");
  }
  await agent
    .getByRole("textbox", { name: "Message crackedcode" })
    .fill(prompt);
  await agent
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "visible", timeout: 15000 });
}
async function finished() {
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "hidden", timeout: 240000 });
  const b = await rpc("/bootstrap"),
    s = await rpc("/sessions/" + b.sessions[0].id);
  const m = s.messages.at(-1);
  assert.equal(m.role, "assistant", JSON.stringify(m));
  assert.ok(!m.interrupted);
  assert.ok(m.content.trim());
  return m.content;
}
async function waitMedia(id) {
  for (let i = 0; i < 900; i++) {
    const j = (await rpc("/media/native/jobs")).jobs.find((j) => j.id === id);
    if (j.status === "complete") return j;
    if (["failed", "cancelled", "interrupted"].includes(j.status))
      throw Error(j.error || j.status);
    await sleep(1500);
  }
  throw Error("Media timeout");
}
try {
  await launch();
  await library();
  const initial = await rpc("/models");
  assert.equal(initial.active, null);
  assert.equal((await rpc("/bootstrap")).sessions.length, 0);
  const mlx = await load("Qwen3.8 27B 8bit", true);
  report.mlx = mlx;
  await save();
  await send("What is 7 plus 5? Reply briefly.");
  report.chat = await finished();
  assert.match(report.chat, /12/);
  report.checks.nativeMLXChat = true;
  await rpc("/settings", { offline: true });
  await send(
    `Use browse_page to open http://127.0.0.1:${site.address().port}/ and inspect the canvas screenshot. Name the two shapes and their colors left to right, and the printed number. The drawing has no DOM text.`,
  );
  report.nativeVision = await finished();
  assert.match(report.nativeVision, /73/);
  assert.match(report.nativeVision, /red/i);
  assert.match(report.nativeVision, /blue/i);
  report.checks.nativeBrowserScreenshotVision = true;
  report.checks.offlineMLX = true;
  await save();
  await send(
    'Read app.ts and use propose_file to set greeting to "MLX verified". Preserve the export. Do not run commands.',
  );
  await agent
    .getByRole("button", { name: "Apply", exact: true })
    .waitFor({ timeout: 240000 });
  assert.doesNotMatch(
    await fs.readFile(workspace + "/app.ts", "utf8"),
    /MLX verified/,
  );
  await agent.getByRole("button", { name: "Apply", exact: true }).click();
  await finished();
  assert.match(
    await fs.readFile(workspace + "/app.ts", "utf8"),
    /MLX verified/,
  );
  report.checks.nativeReviewedAgentEdit = true;
  await save();
  await page
    .getByRole("button", { name: /Create Image or Video/ })
    .first()
    .click();
  for (let i = 0; i < 150 && !media; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator(".media-studio")
          .count()
          .catch(() => 0)
      )
        media = f;
    if (!media) await sleep(100);
  }
  assert.ok(media);
  await media.getByRole("status").filter({ hasText: "On device" }).waitFor();
  const image = await rpc("/media/native/jobs", {
    kind: "image",
    prompt:
      "A red wooden cabin beside a blue lake, daylight, crisp landscape photograph",
    references: [],
    advanced: { width: 512, height: 320, seed: 73, steps: 4 },
  });
  report.image = await waitMedia(image.id);
  assert.equal(report.image.outputs[0].mime, "image/png");
  report.checks.imageWithMLXLoaded = true;
  const video = await rpc("/media/native/jobs", {
    kind: "video",
    prompt:
      "A continuous 8 second landscape video of a red wooden cabin beside a blue lake, gentle water ripples, fixed camera, no cuts",
    references: [report.image.outputs[0].id],
    quality: "preview",
    advanced: { seed: 73 },
  });
  report.videoId = video.id;
  for (let i = 0; i < 400; i++) {
    const j = (await rpc("/media/native/jobs")).jobs.find(
      (j) => j.id === video.id,
    );
    if (
      j.status === "running" &&
      /Generating continuous video|Denoising video|Refining video|Continuing motion/.test(
        j.stage,
      ) &&
      j.progress?.step >= 1
    ) {
      report.liveVideoBeforeSwitch = j.stage;
      break;
    }
    await sleep(500);
  }
  assert.ok(report.liveVideoBeforeSwitch);
  // UI model switching must leave the independently owned diffusion worker alive.
  await page.bringToFront();
  await page.keyboard.press("Meta+Alt+m");
  await sleep(700); // reveal/focus the agent and its model dialog
  const gguf = await load(
    (await rpc("/models")).models.find((m) => m.format === "GGUF").name,
  );
  report.gguf = gguf;
  assert.equal(
    (await rpc("/media/native/jobs")).jobs.find((j) => j.id === video.id)
      .status,
    "running",
  );
  await send("Reply with the result of 7 plus 5.");
  report.concurrentGGUFChat = await finished();
  assert.match(report.concurrentGGUFChat, /12/);
  await load("Qwen3.8 27B 8bit");
  assert.equal(
    (await rpc("/media/native/jobs")).jobs.find((j) => j.id === video.id)
      .status,
    "running",
  );
  await send("Reply with the result of 8 plus 5.");
  report.concurrentMLXChat = await finished();
  assert.match(report.concurrentMLXChat, /13/);
  assert.equal((await rpc("/models")).active.id, mlx);
  report.checks.GGUFtoMLXSwitchDuringVideo = true;
  await save();
  report.video = await waitMedia(video.id);
  assert.equal(report.video.outputs[0].mime, "video/mp4");
  assert.equal(report.video.duration, 8);
  assert.equal(report.video.model, "ltx");
  assert.equal((await rpc("/models")).active.id, mlx);
  report.checks.videoSurvivesModelSwitch = true;
  await media
    .locator(".media-studio")
    .screenshot({ path: root + "/media.png" });
  await page.screenshot({ path: root + "/native.png" });
  await rpc("/settings", { offline: true }).catch(() => {});
  report.passed = true;
  await save();
  console.log("MLX native qualification passed", root);
} finally {
  await save();
  if (browser) {
    await (
      await browser.newBrowserCDPSession()
    )
      .send("Browser.close")
      .catch(() => {});
    await browser.close().catch(() => {});
  }
  await sleep(1000);
  await log.close();
  await new Promise((r) => site.close(r));
}
