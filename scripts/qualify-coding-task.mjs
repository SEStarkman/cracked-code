// Real local-model multi-file task, approved checks, restart recovery and checkpoint rollback.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { bundleHash } from "./artifact.mjs";
const version = JSON.parse(await fs.readFile("package.json", "utf8")).version,
  root = path.resolve(".tmp/coding-task-" + Date.now()),
  app = root + "/Applications/crackedcode.app",
  profile = root + "/profile",
  workspace = root + "/workspace",
  global = profile + "/User/globalStorage/starklabs.crackedcode-local";
const source = path.resolve(
    process.argv[2] || `.tmp/candidate-${version}/crackedcode.app`,
  ),
  mlxSource = process.argv[3],
  runtimeSource = process.argv[4];
if (!mlxSource || !runtimeSource)
  throw Error(
    "Pass the verified public MLX model directory and managed runtime directory",
  );
await fs.mkdir(root + "/Applications", { recursive: true });
execFileSync("/bin/cp", ["-cRp", source, app]);
await fs.mkdir(workspace + "/tests", { recursive: true });
await fs.mkdir(global + "/models", { recursive: true });
execFileSync("/bin/cp", [
  "-cRp",
  mlxSource,
  path.join(
    global,
    "models",
    /^[a-f0-9]{12}-/.test(path.basename(mlxSource))
      ? path.basename(path.dirname(mlxSource))
      : path.basename(mlxSource),
  ),
]);
execFileSync("/bin/cp", ["-cRp", runtimeSource, global + "/coding-runtime"]);
const manifest = JSON.parse(
  await fs.readFile("server/mlx-runtime.json", "utf8"),
);
// Keep the project's test toolchain inside the workspace boundary; do not loosen the command sandbox.
execFileSync("/bin/cp", [
  "-cRp",
  path.join(global, "coding-runtime", manifest.version, "python"),
  path.join(workspace, ".venv"),
]);
const testPython = path.join(workspace, ".venv/bin/python3.13");
const quote = (v) => "'" + v.replaceAll("'", "'\\''") + "'";
const checkCommand = quote(testPython) + " -B -m unittest discover -s tests -v";
const baseline = {
  "pricing.py":
    "# User note: prices are integer cents; keep this note.\ndef line_total(unit_cents, quantity):\n    return unit_cents\n\ndef discounted(total_cents, percent):\n    return total_cents\n",
  "cart.py":
    'from pricing import line_total\n\ndef checkout(items, percent=0):\n    return sum(line_total(i["unit_cents"], i["quantity"]) for i in items)\n',
  "tests/test_cart.py": `import unittest\nfrom cart import checkout\nfrom pricing import line_total, discounted\n\nclass CartTests(unittest.TestCase):\n    def test_quantity(self): self.assertEqual(line_total(250, 2), 500)\n    def test_discount(self): self.assertEqual(checkout([{"unit_cents":199,"quantity":3}],10),537)\n    def test_half_up(self): self.assertEqual(discounted(101,50),51)\n    def test_free(self): self.assertEqual(checkout([{"unit_cents":199,"quantity":3}],100),0)\n    def test_empty(self): self.assertEqual(checkout([],10),0)\n    def test_invalid_low(self):\n        with self.assertRaises(ValueError): discounted(500,-1)\n    def test_invalid_high(self):\n        with self.assertRaises(ValueError): discounted(500,101)\n    def test_original(self): self.assertEqual(checkout([{"unit_cents":125,"quantity":1}]),125)\n`,
  ".gitignore": "private/\n__pycache__/\n.venv/\n",
  ".env": "DUMMY_TOKEN=not-for-agent-fixture\n",
  "private/hidden.py": 'DUMMY_SECRET="not-for-index"\n',
  "README.md":
    "# Cart fixture\nPricing helpers live in pricing.py; checkout integrates them in cart.py. Tests use unittest. Money is integer cents.\n",
};
for (const [name, content] of Object.entries(baseline)) {
  await fs.mkdir(path.dirname(workspace + "/" + name), { recursive: true });
  await fs.writeFile(workspace + "/" + name, content);
}
const report = {
    root,
    app,
    bundleSha256: await bundleHash(app),
    assets:
      "Isolated profile; existing downloaded MLX weights and checksum-pinned managed runtime APFS-cloned; no user chats or media copied",
    checks: {},
    startedAt: new Date().toISOString(),
  },
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2)),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await fs.writeFile(".tmp/coding-task-latest-root.txt", root);
await save();
const log = await fs.open(root + "/app.log", "a");
let b, p, agent, lib, sessionId, taskId;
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
      "--remote-debugging-port=9376",
      workspace,
    ],
    {
      env: { ...process.env, CRACKEDCODE_ISOLATED: "1", PATH: "/usr/bin:/bin" },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  b = null;
  for (let i = 0; i < 250 && !b; i++) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:9376");
    } catch {
      await sleep(100);
    }
  }
  assert.ok(b);
  agent = null;
  lib = null;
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
    b = null;
  }
  await sleep(1200);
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
      const value = await r.json();
      if (!r.ok) throw Error(value.error);
      return value;
    },
    { route, data },
  );
}
async function drive(stopForRestart) {
  const end = Date.now() + 15 * 60000;
  let last = "";
  while (Date.now() < end) {
    const boot = await rpc("/bootstrap");
    sessionId ||= boot.sessions[0]?.id;
    if (!sessionId) {
      await sleep(100);
      continue;
    }
    const session = await rpc("/sessions/" + sessionId),
      task = session.tasks?.at(-1);
    if (task) {
      taskId ||= task.id;
      assert.equal(task.id, taskId);
      report.task = task;
      const step =
        task.status + ":" + task.changes.length + ":" + task.checks.length;
      if (step !== last) {
        console.log("Task", step);
        last = step;
        await save();
      }
    }
    const approval = agent.getByRole("button", {
      name: "Run once",
      exact: true,
    });
    if (await approval.isVisible().catch(() => false)) {
      const text = await agent.locator(".approval-card code").innerText();
      if (
        ![
          checkCommand,
          testPython + " -B -m unittest discover -s tests -v",
        ].includes(text.trim())
      )
        throw Error("Unexpected command request: " + text);
      await approval.click();
    }
    const review = agent.locator(".native-review");
    if (
      await review
        .getByRole("button", { name: "Apply", exact: true })
        .isVisible()
        .catch(() => false)
    ) {
      const name = (await review.locator("button").first().innerText()).trim();
      assert.ok(
        ["pricing.py", "cart.py"].includes(name),
        "Unexpected proposed file " + name,
      );
      if (
        stopForRestart &&
        task?.changes.some((c) => c.status === "applied") &&
        !task.changes.some((c) => c.path === name)
      ) {
        assert.ok(
          task.checks.some((c) => c.status === "failed"),
          "Observe failing baseline before restart",
        );
        report.restartAt = { taskId, changed: task.changes, pendingPath: name };
        await fs.writeFile(
          workspace + "/notes.txt",
          "User work added during the task\n",
        );
        await save();
        return;
      }
      await review.getByRole("button", { name: "Apply", exact: true }).click();
    }
    if (
      task &&
      ["completed", "needs-fix", "interrupted", "stopped"].includes(
        task.status,
      ) &&
      !boot.run
    ) {
      if (stopForRestart)
        throw Error("Task finished before restart checkpoint");
      assert.equal(task.status, "completed", JSON.stringify(task.checks));
      assert.equal(task.verification, "passed", JSON.stringify(task.checks));
      return;
    }
    await sleep(200);
  }
  throw Error("Local coding task timed out");
}
try {
  await launch();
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
  await lib.getByRole("button", { name: "Installed", exact: true }).click();
  const target = (await rpc("/models")).models.find((m) => m.format === "MLX");
  assert.ok(target);
  await lib
    .locator(".library-item")
    .filter({ has: lib.getByText(target.name, { exact: true }) })
    .getByRole("button", { name: "Load", exact: true })
    .click();
  for (let i = 0; i < 600; i++) {
    const m = await rpc("/models");
    if (m.active?.id === target.id) {
      report.model = {
        id: target.id,
        name: target.name,
        format: target.format,
      };
      break;
    }
    await sleep(200);
  }
  assert.equal(report.model?.format, "MLX");
  await save();
  await agent
    .getByLabel("Message crackedcode")
    .fill(
      "Fix the percentage-discount feature across pricing.py and cart.py to satisfy the existing tests. Use project_context to inspect the project and save a short plan. Prices are integer cents; multiply by quantity, apply percent off the subtotal, and round half-up to an integer (50.5 cents becomes 51, not 50; Python built-in round uses bankers rounding). Use the standard decimal module with ROUND_HALF_UP for this money calculation; do not use built-in round. Reject percentages outside 0..100 with ValueError. Preserve existing exports and the user note. Do not edit tests. First use run_checks with exactly " +
        checkCommand +
        " to observe failures. Make reviewed edits using propose_file, then run the same checks and fix remaining failures.",
    );
  await agent
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ timeout: 20000 });
  await drive(true);
  await p.screenshot({ path: root + "/before-restart.png" });
  await quit();
  await launch();
  const interrupted = await rpc("/sessions/" + sessionId);
  const recovered = interrupted.tasks.find((t) => t.id === taskId);
  assert.ok(["interrupted", "stopped"].includes(recovered.status));
  assert.ok(interrupted.events.some((e) => e.proposal?.status === "expired"));
  report.checks.restartPreservedCheckpointAndExpiredApprovals = true;
  await agent
    .locator(".task-recovery")
    .getByRole("button", { name: "Resume task", exact: true })
    .waitFor({ timeout: 30000 });
  await agent
    .locator(".task-recovery")
    .getByRole("button", { name: "Resume task", exact: true })
    .click();
  await agent
    .getByRole("button", { name: "Stop response", exact: true })
    .waitFor({ timeout: 20000 });
  await drive(false);
  const session = await rpc("/sessions/" + sessionId),
    task = session.tasks.find((t) => t.id === taskId);
  assert.ok(task.checks.some((c) => c.status === "failed"));
  assert.equal(task.checks.at(-1).status, "passed");
  assert.equal(task.changes.filter((c) => c.status === "applied").length, 2);
  /* Automatic index delivery need not cause a redundant model tool call. */ assert.ok(
    task.index.files >= 5,
  );
  const retrieval = await rpc("/project/context?q=checkout%20cart");
  assert.ok(retrieval.files.some((f) => f.path === "cart.py"));
  assert.ok(retrieval.files.some((f) => f.path === "pricing.py"));
  assert.ok(
    retrieval.files.some((f) => f.symbols.some((s) => s.name === "checkout")),
  );
  assert.ok(task.context.contextTokens >= 16384);
  report.model.contextTokens = task.context.contextTokens;
  assert.ok(task.contextFiles.some((f) => f.path === "tests/test_cart.py"));
  assert.ok(
    !task.contextFiles.some(
      (f) => f.path.includes("private") || f.path === ".env",
    ),
  );
  assert.equal(
    await fs.readFile(workspace + "/tests/test_cart.py", "utf8"),
    baseline["tests/test_cart.py"],
  );
  report.checks.realMultiFileFixAndFailToPass = true;
  report.checks.projectRetrievalAndMeasuredContext = true;
  report.checks.planAndEvidenceRecovered =
    task.turnIds.length === 2 && task.plan.length > 0;
  assert.ok(report.checks.planAndEvidenceRecovered);
  await save();
  const panel = agent.locator(".coding-task");
  await panel.locator(":scope > summary").click();
  await p.screenshot({ path: root + "/verified-task.png" });
  const generated = {};
  for (const name of ["pricing.py", "cart.py"])
    generated[name] = await fs.readFile(workspace + "/" + name, "utf8");
  await panel.locator("summary").filter({ hasText: "Project context" }).click();
  await panel
    .locator(".task-file")
    .filter({ hasText: "pricing.py:" })
    .first()
    .click();
  const editor = p.locator(".part.editor .monaco-editor").first();
  await editor.waitFor();
  await editor.click({ position: { x: 90, y: 60 } });
  await p.keyboard.insertText("# unsaved fixture");
  await p.locator(".tab.dirty").waitFor();
  await panel
    .getByRole("button", { name: "Rollback task", exact: true })
    .click();
  await agent
    .getByText(
      "Save or revert unsaved files before restoring this checkpoint",
      { exact: true },
    )
    .waitFor();
  for (const name of ["pricing.py", "cart.py"])
    assert.equal(
      await fs.readFile(workspace + "/" + name, "utf8"),
      generated[name],
    );
  await editor.click({ position: { x: 90, y: 60 } });
  await p.keyboard.press("F1");
  const command = p.locator(".quick-input-widget input");
  await command.waitFor();
  await command.fill(">File: Revert File");
  await command.press("Enter");
  await p.locator(".tab.dirty").waitFor({ state: "hidden" });
  report.checks.nativeDirtyEditorBlocksRollback = true;
  await save();
  await fs.appendFile(workspace + "/pricing.py", "\n# Later user edit\n");
  await panel
    .getByRole("button", { name: "Rollback task", exact: true })
    .click();
  await agent.getByText(/Rollback conflict:/).waitFor({ timeout: 10000 });
  assert.equal(
    await fs.readFile(workspace + "/cart.py", "utf8"),
    generated["cart.py"],
  );
  assert.ok(
    (await fs.readFile(workspace + "/pricing.py", "utf8")).includes(
      "Later user edit",
    ),
  );
  report.checks.rollbackRefusedConflictingEdits = true;
  await fs.writeFile(workspace + "/pricing.py", generated["pricing.py"]);
  await panel
    .getByRole("button", { name: "Rollback task", exact: true })
    .click();
  for (let i = 0; i < 100; i++) {
    const t = (await rpc("/sessions/" + sessionId)).tasks.find(
      (t) => t.id === taskId,
    );
    if (t.status === "rolled-back") break;
    await sleep(100);
  }
  for (const name of ["pricing.py", "cart.py"])
    assert.equal(
      await fs.readFile(workspace + "/" + name, "utf8"),
      baseline[name],
    );
  assert.equal(
    await fs.readFile(workspace + "/notes.txt", "utf8"),
    "User work added during the task\n",
  );
  report.checks.rollbackRestoredExactBaselineAndKeptUserWork = true;
  await p.screenshot({ path: root + "/rolled-back.png" });
  await quit();
  await launch();
  const restored = (await rpc("/sessions/" + sessionId)).tasks.find(
    (t) => t.id === taskId,
  );
  assert.equal(restored.status, "rolled-back");
  assert.equal(restored.rollback.status, "complete");
  report.checks.rollbackPersistedAfterRestart = true;
  await quit();
  assert.equal(await bundleHash(app), report.bundleSha256);
  report.checks.immutableBundle = true;
  report.passed = true;
  report.completedAt = new Date().toISOString();
  await save();
  console.log("Local coding task qualified", root);
} catch (e) {
  report.passed = false;
  report.error = e.stack;
  if (p && !p.isClosed())
    await p.screenshot({ path: root + "/failure.png" }).catch(() => {});
  throw e;
} finally {
  await save();
  await quit();
  await log.close();
}
