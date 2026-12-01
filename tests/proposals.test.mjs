import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
process.env.CRACKEDCODE_DATA_DIR = path.resolve(".tmp/proposal-test-state");
const { executeTool, applyProposal } = await import("../server/tools.mjs");
const root = await fs.mkdtemp(path.resolve(".tmp/proposal-fixture-"));
test.after(() => fs.rm(root, { recursive: true, force: true }));
const run = { workspace: root, sessionId: "fixture" };
test("nested file proposals wait for Apply and reject symlink retargeting at Apply", async () => {
  let proposal;
  await executeTool(
    "propose_file",
    {
      path: "notes/src/index.html",
      content: "<!doctype html><title>Fixture</title>",
    },
    run,
    (e) => (proposal = e.proposal),
  );
  await assert.rejects(fs.access(path.join(root, "notes")), { code: "ENOENT" });
  await applyProposal(proposal.id, true);
  assert.match(
    await fs.readFile(path.join(root, "notes/src/index.html"), "utf8"),
    /Fixture/,
  );
  await fs.mkdir(path.join(root, ".aws"));
  await fs.writeFile(path.join(root, ".aws", "config"), "dummy fixture");
  await fs.mkdir(path.join(root, "safe"));
  await fs.writeFile(path.join(root, "safe", "config"), "safe original");
  await fs.symlink(path.join(root, "safe"), path.join(root, "alias"));
  await executeTool(
    "propose_file",
    { path: "alias/config", content: "replacement" },
    run,
    (e) => (proposal = e.proposal),
  );
  await fs.unlink(path.join(root, "alias"));
  await fs.symlink(path.join(root, ".aws"), path.join(root, "alias"));
  await assert.rejects(applyProposal(proposal.id, true), /Credential/);
  assert.equal(
    await fs.readFile(path.join(root, ".aws", "config"), "utf8"),
    "dummy fixture",
  );
  await assert.rejects(
    executeTool(
      "propose_file",
      { path: "alias/new/nested.conf", content: "blocked" },
      run,
      () => {},
    ),
    /Credential/,
  );
});
test("agent waits for review and sees the actual Apply decision instead of reproposing", async () => {
  let release,
    proposal,
    returned = false;
  const waiting = executeTool(
    "propose_file",
    { path: "reviewed.ts", content: "export const reviewed = true;" },
    { ...run, review: () => new Promise((r) => (release = r)) },
    (e) => {
      if (e.proposal) proposal = e.proposal;
    },
  ).then((result) => {
    returned = true;
    return result;
  });
  while (!release) await new Promise((r) => setTimeout(r, 1));
  assert.equal(returned, false);
  await assert.rejects(fs.access(path.join(root, "reviewed.ts")), {
    code: "ENOENT",
  });
  await applyProposal(proposal.id, true);
  release("applied");
  const result = await waiting;
  assert.equal(result.status, "File change applied");
});
test("file chunks assemble once, reject replay and retain original stale-write checks", async () => {
  const drafts = { ...run, drafts: new Map() };
  const events = [];
  let result = await executeTool(
    "propose_file_chunk",
    {
      path: "chunks/index.html",
      index: 0,
      content: "<!doctype html>\n",
      final: false,
    },
    drafts,
    (e) => events.push(e),
  );
  assert.equal(result.nextIndex, 1);
  assert.equal(events.length, 0);
  await assert.rejects(fs.access(path.join(root, "chunks")), {
    code: "ENOENT",
  });
  await assert.rejects(
    executeTool(
      "propose_file_chunk",
      {
        path: "chunks/index.html",
        index: 0,
        content: "duplicate",
        final: false,
      },
      drafts,
      () => {},
    ),
    /Expected draft index 1/,
  );
  await executeTool(
    "propose_file_chunk",
    {
      path: "chunks/index.html",
      index: 1,
      content: "<html>complete</html>",
      final: true,
    },
    drafts,
    (e) => events.push(e),
  );
  const p = events.find((e) => e.proposal).proposal;
  assert.equal(p.after, "<!doctype html>\n<html>complete</html>");
  await assert.rejects(fs.access(path.join(root, "chunks")), {
    code: "ENOENT",
  });
  await applyProposal(p.id, true);
  assert.equal(
    await fs.readFile(path.join(root, "chunks/index.html"), "utf8"),
    p.after,
  );
  await executeTool(
    "propose_file_chunk",
    { path: "chunks/index.html", index: 0, content: "new", final: false },
    drafts,
    () => {},
  );
  await fs.writeFile(
    path.join(root, "chunks/index.html"),
    "concurrent user edit",
  );
  let conflict;
  await executeTool(
    "propose_file_chunk",
    { path: "chunks/index.html", index: 1, content: " version", final: true },
    drafts,
    (e) => (conflict = e.proposal),
  );
  await assert.rejects(applyProposal(conflict.id, true), /changed on disk/);
});
test("command-disabled mode removes both general execution and verification tools", async () => {
  const { definitions } = await import("../server/tools.mjs");
  const tools = definitions(true, false, { allowCommands: false });
  assert.ok(tools.some((t) => t.function.name === "propose_file"));
  assert.ok(
    !tools.some((t) => ["run_command", "run_checks"].includes(t.function.name)),
  );
});
