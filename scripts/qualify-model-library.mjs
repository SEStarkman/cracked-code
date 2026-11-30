import {librarySelect,libraryCategory} from "./library-select.mjs";
// Real native sidebar, public downloads, restart/resume, loading and responsive layout.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version,
  root = path.resolve(".tmp/model-library-" + Date.now()),
  app = root + "/Applications/crackedcode.app",
  workspace = root + "/workspace";
await fs.mkdir(root + "/Applications", { recursive: true });
execFileSync("/bin/cp", [
  "-cRp",
  process.argv[2] || `.tmp/candidate-${version}/crackedcode.app`,
  app,
]);
await fs.mkdir(workspace);
await fs.writeFile(workspace + "/math.js", "export const add=(a,b)=>a+b;\n");
const report = {
    root,
    app,
    version,
    bundleSha256: await bundleHash(app),
    checks: {},
    profile:
      "empty native profile; no personal model/runtime paths; actual public downloads",
  },
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await fs.writeFile(".tmp/library/latest-root.txt", root);
await save();
const log = await fs.open(root + "/app.log", "a");
let browser, page, lib, agent, child;
async function launch() {
  child = spawn(
    app + "/Contents/MacOS/VSCodium",
    [
      "--user-data-dir",
      root + "/profile",
      "--shared-data-dir",
      root + "/shared",
      "--extensions-dir",
      root + "/extensions",
      "--disable-workspace-trust",
      "--skip-welcome",
      "--skip-release-notes",
      "--remote-debugging-port=9371",
      workspace,
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  for (let i = 0; i < 250 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9371");
    } catch {
      await sleep(100);
    }
  }
  assert.ok(browser);
  for (let i = 0; i < 200 && !page; i++) {
    page = browser.contexts()[0].pages()[0];
    if (!page) await sleep(100);
  }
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
  await sleep(700);
  if (
    !(await page
      .locator('.activitybar .action-label[aria-label="Model Library"]')
      .count())
  )
    throw Error("Model Library activity icon missing");
  let visibleLibrary=false;
  for(const f of page.frames())if(await f.locator('.model-library').isVisible().catch(()=>false))visibleLibrary=true;
  if(!visibleLibrary)await page.locator('.activitybar .action-label[aria-label="Model Library"]').click();
  for (let i = 0; i < 150 && !lib; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator(".model-library")
          .count()
          .catch(() => 0)
      )
        lib = f;
    if (!lib) await sleep(100);
  }
  assert.ok(lib);
  await lib.getByRole("button", { name: "My models", exact: true }).waitFor();
  await sleep(700);
  assert.equal(
    await agent.getByRole("dialog", { name: "Local models" }).isVisible(),
    false,
    "Opening library must close legacy model popup",
  );
}
async function quit() {
  if (browser) {
    await (
      await browser.newBrowserCDPSession()
    )
      .send("Browser.close")
      .catch(() => {});
    await browser.close().catch(() => {});
  }
  browser = page = lib = agent = null;
  await sleep(1000);
}
async function rpc(route, body) {
  return lib.evaluate(
    async ({ route, body }) => {
      const b = await (await fetch("/api/bootstrap")).json(),
        r = await fetch("/api" + route, {
          method: body ? "POST" : "GET",
          headers: {
            "Content-Type": "application/json",
            "X-Crackedcode-Client": b.clientToken,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      return data;
    },
    { route, body },
  );
}
async function choose(repo, format) {
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await libraryCategory(lib,'coding');
  await librarySelect(lib,'Model format',format);
  await lib.getByLabel("Search Hugging Face models").fill(repo);
  await lib
    .locator(".library-item")
    .filter({ has: lib.getByText(repo.split("/")[1], { exact: true }) })
    .getByRole("button", { name: "Choose files", exact: true })
    .click();
  const detail = lib.getByRole("region", { name: "Model download details" });
  await detail
    .getByRole("button", { name: "Download", exact: true })
    .waitFor({ timeout: 60000 });
  await detail
    .getByRole("button", { name: "Download", exact: true })
    .isEnabled()
    .then((ok) => assert.ok(ok));
  return detail;
}
async function waitDownload(format) {
  for (let i = 0; i < 900; i++) {
    const j = (await rpc("/model-library/jobs")).jobs.find(
      (j) => j.format === format,
    );
    if (j?.status === "error") throw Error(j.error);
    if (j?.status === "complete") return j;
    await sleep(500);
  }
  throw Error("Download timeout");
}
async function loadDownloaded(job) {
  await lib.getByRole("button", { name:"My models",exact:true }).click();
  const row=lib.locator('.library-item[data-model-id="'+job.modelId+'"]');
  await row.getByRole("button", { name: "Load", exact: true }).click();
  for (let i = 0; i < 500; i++) {
    const d = await rpc("/models");
    if (d.active?.id === job.modelId)
      return d.models.find((m) => m.id === job.modelId);
    if (!d.loading && d.error) throw Error(d.error);
    await sleep(500);
  }
  throw Error("Model loading timeout");
}
async function chat(prompt, expected) {
  await agent
    .getByRole("textbox", { name: "Message crackedcode" })
    .fill(prompt);
  await agent
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "visible", timeout: 15000 });
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "hidden", timeout: 180000 });
  const b = await rpc("/bootstrap"),
    s = await rpc("/sessions/" + b.sessions[0].id);
  assert.equal(s.messages.at(-1).role, "assistant");
  assert.match(s.messages.at(-1).content, expected);
  return s.messages.at(-1).content;
}
try {
  await launch();
  assert.equal((await rpc("/models")).models.length, 0);
  report.checks.nativeActivityBar = true;
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  for (let i = 0; i < 100; i++) {
    const rows = await lib.locator(".library-item").count();
    if (rows > 5 && (await lib.locator(".library-updated").count())) break;
    await sleep(250);
  }
  assert.ok(await lib.locator(".library-updated").count());
  report.checks.liveLatestReleases = true;
  await page.screenshot({ path: root + "/discover.png" });
  const detail = await choose("Qwen/Qwen3-0.6B-GGUF", "GGUF");
  await page.screenshot({ path: root + "/gguf-plan.png" });
  await detail.getByRole("button", { name: "Download", exact: true }).click();
  let partial;
  for (let i = 0; i < 500; i++) {
    partial = (await rpc("/model-library/jobs")).jobs.find(
      (j) => j.format === "GGUF",
    );
    if (partial?.received > 2 * 1024 ** 2) break;
    if (partial?.status === "error") throw Error(partial.error);
    await sleep(50);
  }
  assert.ok(partial.received > 0);
  await lib.getByRole("button", { name: "Pause", exact: true }).click();
  await lib
    .getByRole("button", { name: "Resume", exact: true })
    .waitFor({ timeout: 10000 });
  report.partialBytes = partial.received;
  await save();
  await quit();
  await launch();
  await lib.getByRole("button", { name: /^Transfers/ }).click();
  await lib.getByRole("button", { name: "Resume", exact: true }).click();
  report.gguf = await waitDownload("GGUF");
  report.checks.restartResumeVerified = true;
  report.ggufModel = await loadDownloaded(report.gguf);
  report.ggufReply = await chat("What is 7 plus 5? Reply briefly.", /12/);
  report.checks.GGUFDownloadAndChat = true;
  await save();
  const mlxDetail = await choose("mlx-community/Qwen3-0.6B-4bit", "MLX");
  await mlxDetail
    .getByRole("button", { name: "Download", exact: true })
    .click();
  report.mlx = await waitDownload("MLX");
  report.mlxModel = await loadDownloaded(report.mlx);
  assert.equal(report.mlxModel.name, "Qwen3 0.6B 4bit");
  report.mlxReply = await chat("What is 8 plus 5? Reply briefly.", /13/);
  report.checks.completeMLXDownloadAndChat = true;
  await lib.getByRole("button", { name: "My models", exact: true }).click();
  assert.equal(await lib.getByLabel("Search installed models").inputValue(), "");
  assert.equal(await lib.locator(".library-item").count(), 2);
  report.checks.installedSearchIndependent = true;
  await page.screenshot({ path: root + "/installed.png" });
  await rpc("/settings", { offline: true });
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await lib
    .getByRole("button", { name: "Refresh library", exact: true })
    .click();
  await lib.getByText(/Saved results/).waitFor();
  report.checks.offlineCachedDiscovery = true;
  await lib.getByRole("button", { name: "My models", exact: true }).click();
  report.offlineReply = await chat("What is 6 plus 7? Reply briefly.", /13/);
  const sidebar = await page.locator(".part.sidebar").boundingBox();
  assert.ok(sidebar);
  await page.mouse.move(sidebar.x + sidebar.width - 1, sidebar.y + 250);
  await page.mouse.down();
  await page.mouse.move(sidebar.x + 190, sidebar.y + 250, { steps: 15 });
  await page.mouse.up();
  await sleep(500);
  const narrow = await lib
    .locator(".model-library")
    .evaluate((e) => ({
      width: e.clientWidth,
      scroll: e.scrollWidth,
      body: document.documentElement.scrollWidth,
      viewport: innerWidth,
    }));
  assert.ok(narrow.width <= 240, JSON.stringify(narrow));
  assert.ok(narrow.scroll <= narrow.width + 1, JSON.stringify(narrow));
  report.narrow = narrow;
  await page.screenshot({ path: root + "/narrow.png" });
  report.checks.nativeResizeNoOverflow = true;
  await quit();
  await launch();
  const models = (await rpc("/models")).models;
  assert.equal(models.length, 2);
  assert.equal(
    (await rpc("/model-library/jobs")).jobs.filter(
      (j) => j.status === "complete",
    ).length,
    2,
  );
  assert.equal((await rpc("/bootstrap")).selectedModel, report.mlx.modelId);
  report.checks.installedAndDownloadHistoryPersisted = true;
  report.passed = true;
  await save();
  console.log("Model Library qualified", root);
} finally {
  await save();
  await quit();
  await log.close();
}
