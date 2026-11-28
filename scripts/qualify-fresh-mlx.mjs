import {candidateApp} from "./qa-inputs.mjs";
// Empty-profile public MLX download, automatic managed runtime setup, reviewed coding edit, offline restart.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
import { librarySelect, libraryCategory } from "./library-select.mjs";
const root = path.resolve(".tmp/fresh-mlx-" + Date.now()),
  app = root + "/Applications/crackedcode.app",
  profile = root + "/profile",
  workspace = root + "/workspace",
  repo =
    process.env.CRACKEDCODE_QA_MLX_REPO ||
    "mlx-community/Qwen3-4B-Instruct-2507-4bit";
await fs.mkdir(root + "/Applications", { recursive: true });
execFileSync("/bin/cp", [
  "-cRp",
  process.argv[2] || candidateApp,
  app,
]);
await fs.mkdir(workspace);
await fs.writeFile(workspace + "/math.py", "def triple(n):\n    return n\n");
const report = {
    root,
    app,
    bundleSha256: await bundleHash(app),
    coldInstall: true,
    assets:
      "No copied models or runtimes. Public model and checksum-pinned managed CPython/wheels download through the app. PATH=/usr/bin:/bin; isolated profile.",
    checks: {},
    startedAt: new Date().toISOString(),
  },
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await fs.writeFile(".tmp/fresh-mlx-latest-root.txt", root);
await save();
const log = await fs.open(root + "/app.log", "a");
let b, p, agent, lib;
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
      "--remote-debugging-port=9379",
      workspace,
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  b = null;
  agent = null;
  for (let i = 0; i < 250 && !b; i++) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:9379");
    } catch {
      await sleep(100);
    }
  }
  assert.ok(b);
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
}
async function quit() {
  if (b) {
    await (
      await b.newBrowserCDPSession()
    )
      .send("Browser.close")
      .catch(() => {});
    await b.close().catch(() => {});
  }
  b = null;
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
async function send(text) {
  await agent.getByLabel("Message crackedcode").fill(text);
  await agent
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ timeout: 15000 });
}
try {
  await launch();
  assert.equal((await rpc("/models")).models.length, 0);
  const store = profile + "/User/globalStorage/starklabs.crackedcode-local";
  assert.equal(
    await fs.access(store + "/coding-runtime").then(
      () => true,
      () => false,
    ),
    false,
  );
  report.checks.emptyModelsAndRuntime = true;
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
  await libraryCategory(lib, "coding");
  await librarySelect(lib, "Model format", "MLX");
  await lib.getByLabel("Search Hugging Face models").fill(repo);
  await lib
    .locator(".library-item")
    .filter({ has: lib.getByText(repo.split("/")[1], { exact: true }) })
    .getByRole("button", { name: "Choose files", exact: true })
    .click();
  await lib
    .getByRole("region", { name: "Model download details" })
    .getByRole("button", { name: "Download", exact: true })
    .click();
  let job;
  for (let i = 0; i < 1800; i++) {
    job = (await rpc("/model-library/jobs")).jobs.find((j) => j.repo === repo);
    if (job?.status === "error") throw Error(job.error);
    if (job?.status === "complete") break;
    await sleep(500);
  }
  assert.equal(job?.status, "complete");
  report.checks.publicMLXDownload = true;
  report.model = { repo, id: job.modelId };
  await save();
  const row = lib
    .locator(".library-item")
    .filter({ has: lib.getByText(repo, { exact: true }) });
  await row.getByRole("button", { name: "Load", exact: true }).click();
  let ready = false;
  for (let i = 0; i < 1800; i++) {
    const m = await rpc("/models");
    if (m.setup?.status === "error") throw Error(m.setup.error);
    if (m.setup?.status === "downloading")
      report.observedRuntimeDownload = true;
    if (m.active?.id === job.modelId) {
      ready = true;
      break;
    }
    await sleep(500);
  }
  assert.ok(ready);
  assert.ok(report.observedRuntimeDownload);
  const manifest = JSON.parse(
    await fs.readFile("server/mlx-runtime.json", "utf8"),
  );
  assert.equal(
    await fs.readFile(
      store + "/coding-runtime/" + manifest.version + "/ready.json",
      "utf8",
    ),
    manifest.version,
  );
  report.checks.automaticManagedRuntime = true;
  await save();
  await send(
    "Read the existing file with read_file, using the relative path math.py. Then use propose_file with path exactly math.py to fix triple(n) so it returns n * 3. Preserve the function name. Do not run commands or tests. Make only this one small reviewed edit.",
  );
  let reviewed = false;
  for (let i = 0; i < 1200; i++) {
    const review = agent.locator(".native-review");
    if (
      await review
        .getByRole("button", { name: "Apply", exact: true })
        .isVisible()
        .catch(() => false)
    ) {
      assert.match(await review.innerText(), /math.py/);
      await review.getByRole("button", { name: "Apply", exact: true }).click();
      reviewed = true;
    }
    if (
      !(await agent
        .getByRole("button", { name: "Stop response", exact: true })
        .isVisible())
    )
      break;
    await sleep(250);
  }
  assert.ok(reviewed);
  assert.match(
    await fs.readFile(workspace + "/math.py", "utf8"),
    /return\s+n\s*\*\s*3/,
  );
  const code = await fs.readFile(workspace + "/math.py", "utf8");
  assert.ok(code.length < 500);
  execFileSync(
    path.join(
      store,
      "coding-runtime",
      manifest.version,
      "python/bin/python3.13",
    ),
    [
      "-B",
      "-c",
      'import runpy; triple=runpy.run_path("math.py")["triple"]; assert triple(7)==21; assert triple(-2)==-6',
    ],
    { cwd: workspace },
  ); // Independent assertions use the app-managed Python, not the machine environment.
  const sessionId = (await rpc("/bootstrap")).sessions[0].id;
  const saved = await rpc("/sessions/" + sessionId);
  assert.ok(saved.events.some((e) => e.proposal?.status === "applied"));
  report.checks.reviewedMLXCodingEdit = true;
  await rpc("/settings", { offline: true });
  await quit();
  await launch();
  assert.equal((await rpc("/bootstrap")).offline, true);
  assert.equal((await rpc("/bootstrap")).selectedModel, job.modelId);
  assert.ok(
    (await rpc("/sessions/" + sessionId)).events.some(
      (e) => e.proposal?.status === "applied",
    ),
  );
  await send(
    "Reply exactly: MLX offline verified. Do not use tools or run commands.",
  );
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ state: "hidden", timeout: 180000 });
  const latest = (await rpc("/sessions/" + sessionId)).messages.at(-1);
  assert.equal(latest.role, "assistant");
  assert.match(latest.content, /MLX offline verified/i);
  assert.equal((await rpc("/models")).active?.id, job.modelId);
  report.checks.offlineInferenceAndHistoryAfterRestart = true;
  await p.screenshot({ path: root + "/verified.png" });
  await quit();
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.checks.immutableBundle = true;
  report.passed = true;
  report.completedAt = new Date().toISOString();
  await save();
  console.log("Fresh MLX coding qualified", root);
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
