import { loadQualificationState } from "./qualification-state.mjs";
// Serial native acceptance; only immutable signed bytes and public cold-install assets.
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { bundleHash } from "./artifact.mjs";
const app = path.resolve(process.argv[2]),
  receiptFile = process.argv[3];
if (!receiptFile)
  throw Error("Pass the signed app and its notarization receipt");
const resumeIndex = process.argv.indexOf("--resume");
const root =
  resumeIndex >= 0
    ? path.resolve(process.argv[resumeIndex + 1])
    : path.resolve(".tmp/release-qualification-" + Date.now());
await fs.mkdir(root, { recursive: true });
const report = await loadQualificationState(root + "/report.json", {
    root,
    app,
    resume: resumeIndex >= 0,
  }),
  save = () =>
    fs.writeFile(root + "/report.json", JSON.stringify(report, null, 2));
await fs.writeFile(".tmp/release-qualification-latest-root.txt", root);
await save();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let receipt;
for (let i = 0; i < 3600; i++) {
  receipt = JSON.parse(await fs.readFile(receiptFile, "utf8"));
  if (receipt.phase === "signed-and-notarized") break;
  if (
    receipt.notaryStatus &&
    !["In Progress", "Accepted"].includes(receipt.notaryStatus)
  )
    throw Error("Notarization failed");
  await sleep(1000);
}
assert.equal(receipt.phase, "signed-and-notarized");
report.bundleSha256 = await bundleHash(app);
assert.equal(report.bundleSha256, receipt.bundleSha256);
execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", app]);
await save();
async function step(name, script, args, pointer, proofName = "report.json") {
  if (report.steps[name]?.status === "passed") {
    const prior = JSON.parse(
      await fs.readFile(report.steps[name].proof, "utf8"),
    );
    assert.equal(prior.passed, true);
    assert.equal(prior.bundleSha256, report.bundleSha256);
    assert.equal(
      await bundleHash(
        prior.app ||
          path.join(report.steps[name].root, "Applications/crackedcode.app"),
      ),
      report.bundleSha256,
    );
    console.log("Reused verified immutable step", name);
    return report.steps[name].root;
  }
  console.log("Starting", name);
  report.steps[name] = { status: "running" };
  await save();
  const logfile = root + "/" + name + ".log",
    h = await fs.open(logfile, "a");
  const code = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script, app, ...args], {
      stdio: ["ignore", h.fd, h.fd],
    });
    p.on("error", reject);
    p.on("close", resolve);
  });
  await h.close();
  if (code !== 0) {
    report.steps[name] = { status: "failed", logfile, exitCode: code };
    await save();
    throw Error(name + " failed; inspect " + logfile);
  }
  const dir = (await fs.readFile(pointer, "utf8")).trim(),
    proof = JSON.parse(await fs.readFile(path.join(dir, proofName), "utf8"));
  assert.equal(proof.passed, true);
  assert.equal(proof.bundleSha256, report.bundleSha256);
  report.steps[name] = {
    status: "passed",
    root: dir,
    proof: path.join(dir, proofName),
    logfile,
  };
  await save();
  console.log("Passed", name);
  return dir;
}
try {
  const mlx = await step(
    "fresh-mlx",
    "scripts/qualify-fresh-mlx.mjs",
    [],
    ".tmp/fresh-mlx-latest-root.txt",
  );
  await step(
    "fresh-gguf",
    "scripts/qualify-install.mjs",
    [],
    ".tmp/install-qualification-latest-root.txt",
    "qualification.json",
  );
  await step(
    "fresh-media",
    "scripts/qualify-media-library.mjs",
    ["--cold"],
    ".tmp/media-library/latest-root.txt",
  );
  const store = mlx + "/profile/User/globalStorage/starklabs.crackedcode-local",
    modelRoot = store + "/models/mlx-community--Qwen3-4B-Instruct-2507-4bit",
    revision = (await fs.readdir(modelRoot, { withFileTypes: true })).find(
      (d) => d.isDirectory(),
    );
  assert.ok(revision);
  await step(
    "multi-file-recovery",
    "scripts/qualify-coding-task.mjs",
    [path.join(modelRoot, revision.name), store + "/coding-runtime"],
    ".tmp/coding-task-latest-root.txt",
  );
  assert.equal(await bundleHash(app), report.bundleSha256);
  delete report.error;
  report.passed = true;
  report.completedAt = new Date().toISOString();
  await save();
  console.log("Signed cold-install release qualification passed:", root);
} catch (e) {
  report.passed = false;
  report.error = e.stack;
  await save();
  throw e;
}
