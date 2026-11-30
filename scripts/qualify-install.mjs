import {librarySelect,libraryCategory} from "./library-select.mjs";
// Real native UI + live public model download. Intentionally not part of the fast unit suite.
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version;
const source = path.resolve(
  process.argv[2] || `.tmp/candidate-${version}/crackedcode.app`,
);
const root = path.resolve(".tmp/qualification-" + Date.now());
await fs.mkdir(root, { recursive: true });
await fs.writeFile(".tmp/install-qualification-latest-root.txt",root);
const app = path.join(root, "Applications/crackedcode.app");
await fs.cp(source, app, { recursive: true, verbatimSymlinks: true });
const workspace = path.join(root, "workspace");
await fs.mkdir(workspace);
await fs.writeFile(
  path.join(workspace, "app.ts"),
  'export const greeting = "hello";\n',
);
const report = {
  version,
  platform: process.platform,
  arch: process.arch,
  bundleSha256: await bundleHash(app),
  startedAt: new Date().toISOString(),
  profile: "empty native user/shared/extension storage",
  personalAssets:
    "discovery and legacy import disabled; empty browser cache; system PATH",
  checks: {},
};
const port = await new Promise((resolve) => {
  const s = http.createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const log = await fs.open(path.join(root, "app.log"), "a");
let child, browser, page, frame;
const args = [
  "--user-data-dir",
  path.join(root, "profile"),
  "--shared-data-dir",
  path.join(root, "shared"),
  "--extensions-dir",
  path.join(root, "extensions"),
  "--disable-workspace-trust",
  "--skip-welcome",
  "--skip-release-notes",
  "--remote-debugging-port=" + port,
  workspace,
];
async function launch() {
  child = spawn(path.join(app, "Contents/MacOS/VSCodium"), args, {
    env: {
      ...process.env,
      CRACKEDCODE_ISOLATED: "1",
      PLAYWRIGHT_BROWSERS_PATH: path.join(root, "empty-browser-cache"),
      PATH: "/usr/bin:/bin",
    },
    stdio: ["ignore", log.fd, log.fd],
  });
  for (let i = 0; i < 150; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!browser) throw new Error("Native workbench did not start");
  page = null;
  for (let i = 0; i < 150 && !page; i++) {
    page = browser.contexts()[0]?.pages()[0];
    if (!page) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(page, "Native window must appear after launch");
  frame = null;
  for (let i = 0; i < 200 && !frame; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator('textarea[aria-label="Message crackedcode"]')
          .count()
          .catch((error) => {
            if (
              /Frame was detached|Execution context was destroyed/.test(
                error.message,
              )
            )
              return 0;
            throw error;
          })
      )
        frame = f;
    if (!frame) await page.waitForTimeout(100);
  }
  assert.ok(frame, "Agent webview must load in empty profile");
}
async function quit() {
  if (browser) {
    try {
      await (await browser.newBrowserCDPSession()).send("Browser.close");
    } catch {}
    await browser.close().catch(() => {});
    browser = null;
  }
  if (child && child.exitCode === null)
    await Promise.race([
      new Promise((r) => child.once("exit", r)),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
}
async function rpc(route, body) {
  return frame.evaluate(
    async ({ route, body }) => {
      const boot = await (await fetch("/api/bootstrap")).json();
      const r = await fetch(
        "/api" + route,
        body === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Crackedcode-Client": boot.clientToken,
              },
              body: JSON.stringify(body),
            },
      );
      return { status: r.status, data: await r.json() };
    },
    { route, body },
  );
}
async function send(text) {
  // Native Git/toast prompts can cover the bottom-right agent composer.
  // Dismiss them through the workbench before exercising a normal Send click.
  if (await page.locator(".notifications-toasts.visible").count()) {
    await page.bringToFront();
    await page.keyboard.press("Escape");
  }
  await frame.getByRole("textbox", { name: "Message crackedcode" }).fill(text);
  await frame
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await frame
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "visible", timeout: 15000 });
}
async function finished() {
  await frame
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "hidden", timeout: 180000 });
}

let libraryFrame;
async function modelLibrary() {
  libraryFrame = null;
  await frame.locator(".model-button").click();
  await frame
    .getByRole("button", { name: "Manage models", exact: true })
    .click();
  for (let i = 0; i < 200 && !libraryFrame; i++) {
    for (const f of page.frames())
      if (
        await f
          .locator(".model-library")
          .isVisible()
          .catch(() => false)
      )
        libraryFrame = f;
    if (!libraryFrame) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(libraryFrame);
  return libraryFrame;
}
async function publicModel(repo, filename, pause = false) {
  const lib = await modelLibrary();
  await lib.getByRole("button", { name: "Discover", exact: true }).click();
  await libraryCategory(lib,'coding');
  await librarySelect(lib,'Model format',"GGUF");
  await lib.getByLabel("Search Hugging Face models").fill(repo);
  await lib
    .locator(".library-item")
    .filter({ has: lib.getByText(repo.split("/")[1], { exact: true }) })
    .getByRole("button", { name: "Choose files", exact: true })
    .click();
  const detail = lib.getByRole("region", { name: "Model download details" });
  await librarySelect(lib,'Model weights',filename);
  await detail
    .getByRole("button", { name: "Download", exact: true })
    .waitFor({ timeout: 90000 });
  await detail.getByRole("button", { name: "Download", exact: true }).click();
  let job;
  if (pause) {
    for (let i = 0; i < 500; i++) {
      job = (await rpc("/model-library/jobs")).data.jobs.find(
        (j) => j.repo === repo,
      );
      if (job?.status === "error") throw Error(job.error);
      if (job?.received > 1024 ** 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(job.received > 0);
    await lib.getByRole("button", { name: "Pause", exact: true }).click();
    await lib
      .getByRole("button", { name: "Resume", exact: true })
      .waitFor({ timeout: 30000 });
    report.checks.pauseResumeBytes = job.received;
    await lib.getByRole("button", { name: "Resume", exact: true }).click();
  }
  for (let i = 0; i < 600; i++) {
    job = (await rpc("/model-library/jobs")).data.jobs.find(
      (j) => j.repo === repo,
    );
    if (job?.status === "error") throw Error(job.error);
    if (job?.status === "complete") break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(job.status, "complete");
  await lib.getByRole("button",{name:"My models",exact:true}).click();
  const row = lib.locator('.library-item[data-model-id="'+job.modelId+'"]');
  await row.getByRole("button", { name: "Load", exact: true }).click();
  await row
    .getByRole("button", { name: "Loaded", exact: true })
    .waitFor({ timeout: 180000 });
  const model = (await rpc("/models")).data.models.find(
    (m) => m.id === job.modelId,
  );
  assert.ok(model);
  return model;
}
try {
  await launch();
  const initial = (await rpc("/models")).data;
  assert.equal(initial.models.length, 0);
  report.checks.emptyLibrary = true;
  const setup = (await rpc("/models/catalog")).data;
  assert.ok(
    setup.assets.runtime &&
      setup.assets.browser &&
      setup.assets.diffusion &&
      setup.assets.tor,
  );
  report.checks.bundledAssets = true;
  const primary = await publicModel(
    "Qwen/Qwen3-4B-GGUF",
    "Qwen3-4B-Q4_K_M.gguf",
    true,
  );
  assert.equal((await fs.stat(primary.path)).size, 2497280256);
  report.checks.verifiedModelDownload = true;
  report.checks.bundledRuntimeLoad = true;
  const lib = await modelLibrary();
  await lib.getByRole("button", { name: "My models", exact: true }).click();
  const diagnosticRow = lib
    .locator(".library-item")
    .filter({ has: lib.getByText(primary.name, { exact: true }) });
  await diagnosticRow
    .getByRole("button", { name: "Test tools", exact: true })
    .click();
  await diagnosticRow
    .getByText("Tool check passed", { exact: true })
    .waitFor({ timeout: 90000 });
  report.checks.virtualModelToolCheck = true;
  await page.screenshot({ path: path.join(root, "setup.png") });
  await send(
    'Read app.ts and use propose_file to change the greeting value to "fresh-install verified". Preserve the export. Do not run commands.',
  );
  await frame
    .getByRole("button", { name: "Apply", exact: true })
    .waitFor({ timeout: 240000 });
  assert.ok(
    !(await fs.readFile(path.join(workspace, "app.ts"), "utf8")).includes(
      "fresh-install verified",
    ),
  );
  await frame.locator(".native-review > button").first().click();
  await page.locator(".monaco-diff-editor").waitFor();
  await page.screenshot({ path: path.join(root, "review.png") });
  await frame.getByRole("button", { name: "Apply", exact: true }).click();
  await finished();
  assert.match(
    await fs.readFile(path.join(workspace, "app.ts"), "utf8"),
    /fresh-install verified/,
  );
  report.checks.reviewedAgentEdit = true;
  const site = http.createServer((req, res) => {
    if (req.url === "/missing") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(
      "<!doctype html><title>Bundled browser verification</title><h1>Browser ready</h1>",
    );
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  try {
    const preview = await rpc("/preview", {
      url: "http://127.0.0.1:" + site.address().port,
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.data.title, "Bundled browser verification");
    assert.ok(preview.data.image?.startsWith("data:image/"));
    report.checks.bundledBrowser = true;
    const missing = await rpc("/preview", {
      url: "http://127.0.0.1:" + site.address().port + "/missing",
    });
    assert.equal(missing.status, 400);
    assert.match(missing.data.error, /HTTP 404/);
    report.checks.browserHttpFailureReported = true;
  } finally {
    await new Promise((r) => site.close(r));
  }
  await send(
    "Use read_document to read https://example.com and return its title. You must use the tool to verify the current page.",
  );
  await finished();
  const bootstrap = (await rpc("/bootstrap")).data;
  const sessionId = bootstrap.sessions[0].id;
  let session = (await rpc("/sessions/" + sessionId)).data;
  assert.ok(
    session.events.some(
      (e) => e.name === "read_document" && e.status === "complete",
    ),
  );
  report.checks.liveDocumentFetch = true;
  const group = frame.locator(".activity-group").last();
  assert.equal(await group.getAttribute("open"), null);
  await group.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  assert.equal(await group.getAttribute("open"), "");
  assert.ok(await group.locator(".tool-event").count());
  await page.keyboard.press("Enter");
  assert.equal(await group.getAttribute("open"), null);
  assert.equal(
    await frame.locator(".message-list > .activity-list").count(),
    0,
  );
  assert.ok(
    session.events
      .filter((e) => e.type === "tool")
      .every((e) =>
        session.messages.some((m) => m.role === "user" && m.id === e.turnId),
      ),
  );
  report.checks.collapsibleOwnedToolHistory = true;
  await send(
    "Use read_document to read https://example.com exactly twelve times in a row, even if identical. Then give the verified title and URL. Do not use other tools.",
  );
  await finished();
  session = (await rpc("/sessions/" + sessionId)).data;
  const repeatedTurn = session.messages.filter((m) => m.role === "user").at(-1);
  const calls = session.events.filter(
    (e) => e.type === "tool" && e.turnId === repeatedTurn.id,
  );
  assert.ok(calls.length > 0 && calls.length <= 8);
  assert.equal(session.messages.at(-1).role, "assistant");
  report.checks.boundedLiveResearchAnswer = { calls: calls.length };

  await send(
    "Use run_command to execute: printf 'command verified' > command-verified.txt. Wait for my approval.",
  );
  await frame
    .getByRole("button", { name: "Run once", exact: true })
    .waitFor({ timeout: 180000 });
  await assert.rejects(
    fs.access(path.join(workspace, "command-verified.txt")),
    { code: "ENOENT" },
  );
  await frame.getByRole("button", { name: "Run once", exact: true }).click();
  await finished();
  assert.equal(
    await fs.readFile(path.join(workspace, "command-verified.txt"), "utf8"),
    "command verified",
  );
  report.checks.approvedCommand = true;

  // Qualify the compact chat model and switching independently of the agent model.
  await publicModel("Qwen/Qwen3-0.6B-GGUF", "Qwen3-0.6B-Q8_0.gguf");
  await send("Reply exactly: compact ready");
  await finished();
  const compactReply = (await rpc("/sessions/" + sessionId)).data.messages.at(
    -1,
  );
  assert.equal(compactReply.role, "assistant");
  assert.match(compactReply.content, /compact ready/i);
  report.checks.compactModelAndSwitch = true;
  await frame.locator(".network-button").click();
  await frame.getByRole("menuitemradio", { name: /Offline/ }).click();
  const external = await rpc("/preview", { url: "https://example.com" });
  assert.equal(external.status, 400);
  assert.match(external.data.error, /External browsing is disabled/);
  report.checks.offlineGuard = true;
  session = (await rpc("/sessions/" + sessionId)).data;
  const count = session.messages.length;
  const width = (await page.locator(".part.auxiliarybar").boundingBox()).width;
  await quit();
  await launch();
  await page.waitForTimeout(500);
  session = (await rpc("/sessions/" + sessionId)).data;
  assert.equal(session.messages.length, count);
  assert.ok(session.events.some((e) => e.proposal?.status === "applied"));
  assert.equal((await rpc("/bootstrap")).data.offline, true);
  assert.equal((await rpc("/models")).data.models.length, 2);
  assert.equal(
    (await page.locator(".part.auxiliarybar").boundingBox()).width,
    width,
  );
  await frame
    .locator(".activity-group")
    .first()
    .locator(":scope > summary")
    .click();
  await frame.locator(".proposal-item").first().click();
  await frame.locator(".native-review > button").first().click();
  await page.locator(".monaco-diff-editor").waitFor();
  await page.waitForTimeout(400);
  assert.match(
    (await page.locator(".monaco-diff-editor").innerText()).replaceAll(
      "\u00a0",
      " ",
    ),
    /fresh-install verified/,
  );
  report.checks.restoredDiffContents = true;
  report.checks.restartHistoryAndModel = true;
  await send("Reply exactly: restart verified");
  await finished();
  const reply = (await rpc("/sessions/" + sessionId)).data.messages.at(-1);
  assert.equal(reply.role, "assistant");
  assert.match(reply.content, /restart verified/i);
  report.checks.offlineInferenceAfterRestart = true;
  await page.screenshot({ path: path.join(root, "restored.png") });
  await quit();
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.checks.immutableBundle = true;
  report.passed = true;
  report.completedAt = new Date().toISOString();
  console.log(
    "Qualified " + source + "; report " + path.join(root, "qualification.json"),
  );
} catch (e) {
  report.passed = false;
  report.error = e.stack;
  if (page && !page.isClosed())
    await page
      .screenshot({ path: path.join(root, "failure.png") })
      .catch(() => {});
  throw e;
} finally {
  await quit();
  await log.close();
  await fs.writeFile(
    path.join(root, "qualification.json"),
    JSON.stringify(report, null, 2),
  );
}
