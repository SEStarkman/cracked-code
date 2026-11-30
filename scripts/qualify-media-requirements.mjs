import { requireQaInput } from "./qa-inputs.mjs";
// Native type filters and dark, wrapping, keyboard-accessible library menus.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
import { librarySelect, libraryCategory } from "./library-select.mjs";
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version,
  root = path.resolve(".tmp/library-ui-" + Date.now()),
  app = root + "/Applications/crackedcode.app",
  profile = root + "/profile",
  global = profile + "/User/globalStorage/starklabs.crackedcode-local";
const mediaCache = requireQaInput(process.argv[3], "public media cache"),
  modelCache = requireQaInput(process.argv[4], "public GGUF cache");
await fs.mkdir(root + "/Applications", { recursive: true });
execFileSync("/bin/cp", [
  "-cRp",
  process.argv[2] || `.tmp/candidate-${version}/crackedcode.app`,
  app,
]);
await fs.mkdir(root + "/workspace");
await fs.mkdir(global + "/models", { recursive: true });
execFileSync("/bin/cp", [
  "-cRp",
  modelCache,
  global + "/models/Qwen--Qwen3-0.6B-GGUF",
]);
await fs.mkdir(global + "/media/native/library", { recursive: true });
const cacheParts = ["models", "training/runtime", "library/installed"];
if (
  await fs.access(path.join(mediaCache, "training/downloads")).then(
    () => true,
    () => false,
  )
)
  cacheParts.push("training/downloads");
for (const part of cacheParts) {
  await fs.mkdir(path.dirname(global + "/media/native/" + part), {
    recursive: true,
  });
  execFileSync("/bin/cp", [
    "-cRp",
    path.resolve(mediaCache, part),
    global + "/media/native/" + part,
  ]);
}
async function receipts(source, target) {
  for (const e of await fs.readdir(source, { withFileTypes: true })) {
    if (e.isDirectory()) {
      await receipts(path.join(source, e.name), path.join(target, e.name));
      continue;
    }
    if (!e.name.endsWith(".verified.json")) continue;
    const s = path.join(source, e.name.slice(0, -14)),
      t = path.join(target, e.name.slice(0, -14)),
      r = JSON.parse(await fs.readFile(path.join(source, e.name), "utf8")),
      a = await fs.stat(s);
    assert.equal(r.mtime, a.mtimeMs);
    r.mtime = (await fs.stat(t)).mtimeMs;
    await fs.writeFile(path.join(target, e.name), JSON.stringify(r));
  }
}
await receipts(
  path.resolve(mediaCache, "models"),
  global + "/media/native/models",
);
const report = {
    root,
    app,
    bundleSha256: await bundleHash(app),
    checks: {},
    assets:
      "Verified public model/runtime cache only; no user conversations or media outputs copied",
  },
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await fs.writeFile(".tmp/library-ui-latest-root.txt", root);
await save();
const log = await fs.open(root + "/app.log", "a");
let b, p, agent, lib;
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
    "--remote-debugging-port=9378",
    root + "/workspace",
  ],
  {
    env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
    stdio: ["ignore", log.fd, log.fd],
  },
);
async function rpc(route) {
  return agent.evaluate(async (route) => {
    const r = await fetch("/api" + route),
      d = await r.json();
    if (!r.ok) throw Error(d.error);
    return d;
  }, route);
}
async function loaded() {
  for (let i = 0; i < 500; i++) {
    if (
      !(await lib.locator("body").innerText()).includes(
        "Searching Hugging Face…",
      ) &&
      (await lib.locator(".library-updated").count())
    )
      return;
    await sleep(200);
  }
  throw Error("Discovery timed out");
}
try {
  for (let i = 0; i < 250 && !b; i++) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:9378");
    } catch {
      await sleep(100);
    }
  }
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
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await libraryCategory(lib, "video");
  const examples = [
    ["Bradley2026/Wan2.1-T2V-1.3B", "Wan 2.1 engine unavailable"],
    ["batteryphil/Wan2.2-TI2V-5B-PRIME-Quant", "GPU backend unavailable"],
    [
      "Iskabdbski2917173/PinkCherry-NSFW_MiniMax-H3",
      "MiniMax H3 engine unavailable",
    ],
  ];
  for (const [repo, label] of examples) {
    await lib.getByLabel("Search Hugging Face models").fill(repo);
    await sleep(800);
    await loaded();
    const row = lib
      .locator(".library-item")
      .filter({ has: lib.getByText(repo.split("/")[1], { exact: true }) });
    await row
      .getByRole("button", { name: "View requirements", exact: true })
      .click();
    await lib.locator(".library-detail").waitFor();
    const detail = lib.locator(".library-detail");
    await detail.getByText(label, { exact: true }).waitFor();
    assert.ok(
      (await detail.innerText()).includes("Working memory cannot be verified"),
    );
    assert.ok(
      await detail
        .getByRole("button", { name: /(Use|Install) LTX/ })
        .isEnabled(),
    );
    await p.screenshot({ path: root + "/" + label.split(" ")[0] + ".png" });
  }
  report.checks.screenshotExamplesHaveDistinctVerifiedReasons = true;
  const side = await p.locator(".part.sidebar").boundingBox();
  await p.mouse.move(side.x + side.width - 1, side.y + 300);
  await p.mouse.down();
  await p.mouse.move(side.x + 190, side.y + 300, { steps: 15 });
  await p.mouse.up();
  await sleep(400);
  const dims = await lib.locator(".model-library").evaluate((e) => ({
    width: e.clientWidth,
    scroll: e.scrollWidth,
    viewport: innerWidth,
  }));
  assert.ok(dims.viewport <= 240);
  assert.ok(dims.scroll <= dims.width + 1);
  report.dimensions = dims;
  await p.screenshot({ path: root + "/requirements-narrow.png" });
  report.checks.narrowRequirementsWrap = true;
  const alternative = lib
    .locator(".library-detail")
    .getByRole("button", { name: /(Use|Install) LTX/ });
  if ((await alternative.innerText()).startsWith("Install")) {
    await alternative.click();
    for (
      let i = 0;
      i < 100 &&
      (await lib
        .getByRole("button", { name: /^Transfers/ })
        .getAttribute("aria-pressed")) !== "true";
      i++
    )
      await sleep(100);
    assert.equal(
      await lib
        .getByRole("button", { name: /^Transfers/ })
        .getAttribute("aria-pressed"),
      "true",
    );
    report.checks.installActionOpensDownloads = true;
    let native;
    for (let i = 0; i < 300; i++) {
      native = await rpc("/media/native/status");
      if (native.packs.find((p) => p.id === "ltx")?.installed) break;
      const failure = native.packs.find((p) => p.id === "ltx")?.download;
      if (failure?.status === "error") throw Error(failure.error);
      await sleep(500);
    }
    assert.ok(
      native.packs.find((p) => p.id === "ltx")?.installed,
      "Supported LTX setup must complete using verified public companions",
    );
    report.checks.supportedInstallerCompletes = true;
    await lib.getByRole("button", { name: "Discover", exact: true }).click();
    await lib
      .locator(".library-detail")
      .getByRole("button", { name: /Use LTX/ })
      .waitFor();
  }
  await lib
    .locator(".library-detail")
    .getByRole("button", { name: /Use LTX/ })
    .click();
  let create;
  for (let i = 0; i < 200 && !create; i++) {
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
  await create.getByRole("tab", { name: "Video", exact: true }).waitFor();
  for (
    let i = 0;
    i < 100 &&
    (await create
      .getByRole("tab", { name: "Video", exact: true })
      .getAttribute("aria-selected")) !== "true";
    i++
  )
    await sleep(100);
  assert.equal(
    await create
      .getByRole("tab", { name: "Video", exact: true })
      .getAttribute("aria-selected"),
    "true",
  );
  assert.equal(await create.getByLabel("Generation model").inputValue(), "ltx");
  report.checks.supportedAlternativeOpensVideo = true;
  await lib
    .getByLabel("Search Hugging Face models")
    .fill("dgrauet/ltx-2.3-mlx-q4");
  await sleep(800);
  await loaded();
  await lib
    .locator(".library-item")
    .getByRole("button", { name: "Choose files", exact: true })
    .first()
    .click();
  await lib
    .getByRole("combobox", { name: "Media weights", exact: true })
    .waitFor();
  assert.ok(
    (await lib.locator(".library-requirements").innerText()).includes(
      "GB budget after macOS",
    ),
  );
  assert.ok(
    await lib
      .getByRole("button", { name: /^(Download model|Use model)$/ })
      .isEnabled(),
  );
  report.checks.supportedModelShowsMemoryStorageRuntimeAndFiles = true;
  if (process.argv.includes("--repair-runtime")) {
    const manifest = JSON.parse(
      await fs.readFile("server/training-runtime.json", "utf8"),
    );
    const base =
      global +
      "/media/native/training/runtime/" +
      manifest.version +
      "/python/lib/python3.13/site-packages";
    const metadata = (await fs.readdir(base)).find((n) =>
      /^mflux-.*\.dist-info$/.test(n),
    );
    assert.ok(metadata);
    await fs.rename(
      base + "/" + metadata + "/METADATA",
      base + "/" + metadata + "/METADATA.qa-backup",
    );
    const status = await rpc("/media/native/status"),
      ltx = status.packs.find((p) => p.id === "ltx");
    assert.ok(ltx.filesInstalled);
    assert.equal(ltx.installed, false);
    assert.match(
      ltx.requirements.find((r) => r.id === "engine").detail,
      /mflux==/,
    );
    await lib
      .getByRole("button", { name: "Close media details", exact: true })
      .click();
    await lib
      .locator(".library-item")
      .getByRole("button", { name: "Choose files", exact: true })
      .first()
      .click();
    await lib
      .getByRole("button", { name: "Install engine", exact: true })
      .waitFor();
    await lib
      .getByRole("button", { name: "Install engine", exact: true })
      .click();
    let repaired;
    for (let i = 0; i < 600; i++) {
      repaired = await rpc("/media/native/status");
      const pack = repaired.packs.find((p) => p.id === "ltx");
      if (pack.installed) break;
      if (pack.download?.status === "failed") throw Error(pack.download.error);
      await sleep(500);
    }
    assert.ok(repaired.packs.find((p) => p.id === "ltx")?.installed);
    report.checks.missingManagedPackageNamedAndRepaired = true;
  }
  if (process.argv.includes("--generate")) {
    async function generated(kind) {
      const started = Date.now();
      await create
        .getByRole("tab", {
          name: kind === "video" ? "Video" : "Image",
          exact: true,
        })
        .click();
      await create
        .getByLabel("Generation model")
        .selectOption(kind === "video" ? "ltx" : "klein");
      if (kind === "video") {
        await create.getByLabel("Video length").selectOption("2");
        await create.getByLabel("Video resolution").selectOption("512x320");
      }
      await create
        .getByLabel("Creation prompt")
        .fill(
          kind === "video"
            ? "A red ceramic ball rolls slowly across a wooden table, fixed camera, continuous 2 second landscape video."
            : "A red ceramic ball on a wooden table, natural window light.",
        );
      await create
        .getByRole("button", { name: "Generate", exact: true })
        .click();
      for (let i = 0; i < 1200; i++) {
        const j = (await rpc("/media/native/jobs")).jobs.find(
          (j) => j.kind === kind && j.createdAt >= started,
        );
        if (j?.status === "failed" || j?.status === "error")
          throw Error(j.error);
        if (j?.status === "complete") {
          assert.equal(
            j.outputs[0].mime,
            kind === "video" ? "video/mp4" : "image/png",
          );
          return j;
        }
        await sleep(500);
      }
      throw Error("Generation timed out");
    }
    report.image = await generated("image");
    report.video = await generated("video");
    await create.getByLabel("Generated video").waitFor();
    report.playback = await create
      .getByLabel("Generated video")
      .evaluate(async (v) => {
        await v.play();
        return {
          width: v.videoWidth,
          height: v.videoHeight,
          duration: v.duration,
        };
      });
    assert.ok(report.playback.duration >= 1.9);
    report.checks.finalBundleImageAndVideoGeneration = true;
    await p.screenshot({ path: root + "/generated-video.png" });
  }
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.passed = true;
  await save();
  console.log("Media requirements qualified", root);
} catch (e) {
  report.error = e.stack;
  report.passed = false;
  if (p && !p.isClosed())
    await p.screenshot({ path: root + "/failure.png" }).catch(() => {});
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
  }
  await log.close();
}
