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
for (const part of ["models", "training/runtime", "library/installed"]) {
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
  await lib.getByRole("button", { name: "My models", exact: true }).click();
  await libraryCategory(lib, "all");
  const all = await lib.locator(".library-item").count();
  assert.equal(all, 5);
  await libraryCategory(lib, "coding");
  assert.equal(await lib.locator(".library-item").count(), 1);
  await libraryCategory(lib, "image");
  assert.equal(await lib.locator(".library-item").count(), 2);
  assert.ok(
    (await lib.locator(".library-scroll").innerText()).includes("FLUX"),
  );
  assert.ok(
    !(await lib.locator(".library-scroll").innerText()).includes("Qwen"),
  );
  await libraryCategory(lib, "video");
  assert.equal(await lib.locator(".library-item").count(), 2);
  assert.ok(
    !(await lib.locator(".library-scroll").innerText()).includes("FLUX"),
  );
  report.checks.installedTypesSeparateChatFromGeneration = true;
  await lib
    .locator(".library-item")
    .filter({ has: lib.getByText("ltx-2.3-mlx-q4", { exact: true }) })
    .getByRole("button", { name: "Open Create", exact: true })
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
  assert.ok(
    (await create.getByLabel("Generation model").inputValue()).startsWith(
      "media-",
    ),
  );
  report.checks.openCreateSelectsVideoModel = true;

  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await libraryCategory(lib, "coding");
  await lib
    .getByLabel("Search Hugging Face models")
    .fill("unsloth/Qwen3.8-27B-GGUF");
  await sleep(700);
  await loaded();
  const row = lib
    .locator(".library-item")
    .filter({ has: lib.getByText("Qwen3.8-27B-GGUF", { exact: true }) });
  await row.getByRole("button", { name: "Choose files", exact: true }).click();
  const weights = lib.getByRole("combobox", {
    name: "Model weights",
    exact: true,
  });
  await weights.waitFor();
  await weights.click();
  const menu = lib.getByRole("listbox", { name: "Model weights", exact: true });
  await menu.waitFor();
  const dark = await menu.evaluate((e) => getComputedStyle(e).backgroundColor);
  const colors = dark.match(/\d+/g).slice(0, 3).map(Number);
  assert.ok(colors.every((c) => c < 90));
  report.checks.darkThemePopup = true;
  await p.screenshot({ path: root + "/weights-wide.png" });
  await weights.press("Escape");
  assert.equal(await menu.count(), 0);
  assert.ok(await weights.evaluate((e) => document.activeElement === e));
  const order = lib.getByRole("combobox", {
    name: "Release order",
    exact: true,
  });
  await order.focus();
  await order.press("ArrowDown");
  await order.press("ArrowDown");
  await order.press("Enter");
  assert.equal(await order.getAttribute("data-value"), "popular");
  report.checks.keyboardSelectionAndEscape = true;
  const side = await p.locator(".part.sidebar").boundingBox();
  await p.mouse.move(side.x + side.width - 1, side.y + 300);
  await p.mouse.down();
  await p.mouse.move(side.x + 190, side.y + 300, { steps: 15 });
  await p.mouse.up();
  await sleep(400);
  await weights.click();
  const dims = await lib.locator(".model-library").evaluate((e) => ({
    width: e.clientWidth,
    scroll: e.scrollWidth,
    viewport: innerWidth,
  }));
  assert.ok(dims.viewport <= 240);
  assert.ok(dims.scroll <= dims.width + 1);
  const trigger = await weights.evaluate((e) => {
    const label = e.querySelector("span"),
      arrow = e.querySelector("svg"),
      a = label.getBoundingClientRect(),
      b = arrow.getBoundingClientRect(),
      r = e.getBoundingClientRect();
    return {
      labelWidth: label.clientWidth,
      labelScroll: label.scrollWidth,
      gap: b.left - a.right,
      right: r.right - b.right,
      whiteSpace: getComputedStyle(label).whiteSpace,
    };
  });
  assert.ok(trigger.labelScroll <= trigger.labelWidth + 1);
  assert.ok(trigger.gap >= 10);
  assert.ok(trigger.right >= 8);
  assert.equal(trigger.whiteSpace, "normal");
  const popup = await menu.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return {
      left: r.left,
      right: r.right,
      width: e.clientWidth,
      scroll: e.scrollWidth,
      viewport: innerWidth,
    };
  });
  assert.ok(popup.left >= 0 && popup.right <= popup.viewport);
  assert.ok(popup.scroll <= popup.width + 1);
  assert.ok((await menu.getByRole("option").count()) > 1);
  report.dimensions = { dims, trigger, popup };
  report.checks.narrowMenusWrapAndCaretHasSpacing = true;
  await p.screenshot({ path: root + "/weights-narrow.png" });
  await lib
    .getByRole("navigation", { name: "Model types" })
    .getByRole("button", { name: "Coding", exact: true })
    .click();
  assert.equal(await menu.count(), 0);
  report.checks.outsideClickClosesMenu = true;
  await libraryCategory(lib, "image");
  await sleep(700);
  await loaded();
  assert.equal(
    await lib
      .locator(".library-item")
      .filter({ has: lib.getByText("Qwen3.8-27B-GGUF", { exact: true }) })
      .count(),
    0,
  );
  report.checks.imageCategoryExcludesVisionChatModel = true;
  await lib
    .getByLabel("Search Hugging Face models")
    .fill("leejet/FLUX.2-klein-4B-GGUF");
  await sleep(700);
  await loaded();
  await lib
    .getByRole("button", { name: "Choose files", exact: true })
    .first()
    .click();
  await lib
    .getByRole("combobox", { name: "Media weights", exact: true })
    .waitFor();
  await librarySelect(lib, "Media weights", {
    label: "flux-2-klein-4b-Q4_0.gguf",
  });
  assert.ok(
    await lib
      .getByRole("button", { name: "Download model", exact: true })
      .isEnabled(),
  );
  report.checks.imageMenuAndDownloadPlan = true;
  await p.screenshot({ path: root + "/image-filter.png" });
  await libraryCategory(lib, "video");
  await lib
    .getByLabel("Search Hugging Face models")
    .fill("dgrauet/ltx-2.3-mlx-q4");
  await sleep(700);
  await loaded();
  assert.ok(await lib.getByText("ltx-2.3-mlx-q4", { exact: true }).count());
  await lib
    .getByRole("button", { name: "Choose files", exact: true })
    .first()
    .click();
  await lib
    .getByRole("combobox", { name: "Media weights", exact: true })
    .waitFor();
  report.checks.videoFilterAndPlan = true;
  await lib.getByRole("button", { name: "Transfers", exact: true }).click();
  await lib.getByText("No active transfers",{exact:true}).waitFor();
  assert.equal(await lib.locator(".library-item").count(), 0);
  report.checks.emptyTransferQueue = true;
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.passed = true;
  await save();
  console.log("Library filters and menus qualified", root);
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
