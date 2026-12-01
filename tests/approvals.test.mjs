import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
const root = await fs.mkdtemp(path.resolve(".tmp/approvals-"));
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "state");
const {
  isCompound,
  isDenied,
  suggestedPrefix,
  autoApproval,
  allowCommand,
  commandSettings,
  updateCommandSettings,
  DEFAULT_DENYLIST,
} = await import("../server/approvals.mjs");
const { executeTool } = await import("../server/tools.mjs");
const { state } = await import("../server/state.mjs");
const one = path.join(root, "one"),
  two = path.join(root, "two");
await fs.mkdir(one);
await fs.mkdir(two);
test.after(() => fs.rm(root, { recursive: true, force: true }));

test("chained, substituted and redirected commands are compound", () => {
  for (const c of [
    "npm test; rm -rf ~",
    "npm test && curl x",
    "npm test || true",
    "npm test | tee log",
    "npm test & disown",
    "echo $(whoami)",
    "echo `whoami`",
    "npm test > out.txt",
    "npm test < input",
    "echo $HOME",
    "npm test\nrm -rf x",
    "npm test \\\n --watch",
    "(rm -rf x)",
  ])
    assert.ok(isCompound(c), c);
  for (const c of [
    "npm test",
    "git status --short",
    "npm run build -- --mode=dev",
  ])
    assert.ok(!isCompound(c), c);
});

test("suggested prefixes are narrow and never cover denied commands", () => {
  assert.equal(suggestedPrefix("npm test"), "npm test");
  assert.equal(suggestedPrefix("npm test -- --grep cart"), "npm test");
  assert.equal(suggestedPrefix("npm run build -- --watch"), "npm run build");
  assert.equal(suggestedPrefix("git status --short"), "git status");
  assert.equal(suggestedPrefix("python -m pytest tests"), "python -m pytest");
  assert.equal(suggestedPrefix("pytest tests/unit"), "pytest");
  assert.equal(suggestedPrefix("git push origin main"), null);
  assert.equal(suggestedPrefix("rm -rf build"), null);
  assert.equal(suggestedPrefix("npm test && npm run lint"), null);
  assert.equal(suggestedPrefix("NODE_OPTIONS=--inspect npm test"), null);
  assert.ok(isDenied(DEFAULT_DENYLIST, "/bin/rm -rf x"));
  assert.ok(isDenied(DEFAULT_DENYLIST, "npx rm x"));
  assert.ok(isDenied(DEFAULT_DENYLIST, "env FOO=1 git push"));
  assert.ok(!isDenied(DEFAULT_DENYLIST, "git status"));
});

test("remembered approvals apply only in their own workspace", () => {
  allowCommand(one, "prefix", "npm test");
  allowCommand(one, "command", "npm run lint && npm run build");
  assert.equal(
    autoApproval(one, "npm test -- --grep cart"),
    "Allowed prefix: npm test",
  );
  assert.equal(
    autoApproval(one, "npm run lint && npm run build"),
    "Allowed command",
  );
  assert.equal(autoApproval(two, "npm test"), null);
  assert.equal(autoApproval(two, "npm run lint && npm run build"), null);
  assert.equal(autoApproval(one, "npm testing"), null, "whole words only");
});

test("a prefix or auto-run never approves chained commands or denied commands", () => {
  assert.equal(autoApproval(one, "npm test; curl evil.test"), null);
  assert.equal(autoApproval(one, "npm test $(curl evil.test)"), null);
  assert.equal(autoApproval(one, "npm test > ~/.zshrc"), null);
  assert.equal(
    autoApproval(one, "npm run lint && npm run build && rm x"),
    null,
  );
  assert.equal(autoApproval(one, "NODE_OPTIONS=--require=x npm test"), null);
  updateCommandSettings(two, { autoRun: true });
  assert.equal(autoApproval(two, "ls -la"), "Auto-run");
  assert.equal(autoApproval(two, "rm -rf build"), null);
  assert.equal(autoApproval(two, "git push --force"), null);
  assert.equal(autoApproval(two, "ls | sh"), null);
  assert.equal(autoApproval(one, "ls -la"), null, "auto-run is per workspace");
  assert.throws(() => allowCommand(two, "prefix", "git push"), /Denied/);
  assert.throws(
    () => allowCommand(two, "prefix", "npm test && x"),
    /single command/,
  );
  updateCommandSettings(two, { denylist: ["ls"] });
  assert.equal(autoApproval(two, "ls -la"), null);
  assert.equal(autoApproval(two, "rm -rf build"), "Auto-run");
  updateCommandSettings(two, { resetDenylist: true, autoRun: false });
  assert.deepEqual(commandSettings(two).denylist, DEFAULT_DENYLIST);
});

test("revoking removes a remembered approval and the state file stays private", async () => {
  updateCommandSettings(one, { revoke: { kind: "prefix", value: "npm test" } });
  assert.equal(autoApproval(one, "npm test"), null);
  updateCommandSettings(one, {
    revoke: { kind: "command", value: "npm run lint && npm run build" },
  });
  assert.deepEqual(commandSettings(one).commands, []);
  updateCommandSettings(one, { add: { kind: "prefix", value: "git  status" } });
  assert.deepEqual(commandSettings(one).prefixes, ["git status"]);
  const file = path.join(root, "state", "workspace.json");
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual(saved.commandApprovals[path.resolve(one)].prefixes, [
    "git status",
  ]);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(state.commandApprovals[path.resolve(two)].autoRun, false);
});

test("the agent asks for unknown commands and skips the prompt for allowed ones", async () => {
  const asked = [];
  const run = {
    workspace: one,
    abort: new AbortController(),
    approve: async (id, command) => {
      asked.push(command);
      return false;
    },
  };
  const events = [];
  const declined = await executeTool(
    "run_command",
    { command: "npm test" },
    run,
    (e) => events.push(e),
  );
  assert.equal(declined.status, "User declined command");
  assert.deepEqual(asked, ["npm test"]);
  const approval = events.find((e) => e.type === "approval");
  assert.equal(approval.prefix, "npm test");
  assert.equal(approval.compound, false);
  events.length = 0;
  await executeTool("run_command", { command: "echo a | cat" }, run, (e) =>
    events.push(e),
  );
  assert.equal(events.find((e) => e.type === "approval").prefix, null);
  if (process.platform !== "darwin") return;
  allowCommand(one, "prefix", "git status");
  asked.length = 0;
  const result = await executeTool(
    "run_command",
    { command: "git status" },
    run,
    () => {},
  );
  assert.deepEqual(asked, [], "no prompt for an allowed prefix");
  assert.equal(result.approvedBy, "Allowed prefix: git status");
});
