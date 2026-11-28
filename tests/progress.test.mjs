import test from "node:test";
import assert from "node:assert/strict";
import { progressTracker, EMERGENCY_STEPS } from "../server/progress.mjs";

test("productive research and file chunks continue beyond the old 12 and 64 limits", () => {
  const p = progressTracker();
  for (let n = 0; n < 100; n++) {
    assert.equal(p.decision(n), "continue");
    assert.ok(
      p.observe(
        "read_document",
        { url: "https://docs.test/" + n },
        { text: "Distinct documentation section " + n },
      ),
    );
    assert.ok(
      p.observe(
        "propose_file_chunk",
        { path: "app.ts", content: "part " + n },
        { characters: (n + 1) * 10 },
      ),
    );
  }
  assert.equal(p.decision(EMERGENCY_STEPS), "ceiling");
});
test("reworded queries, reordered old results and tracking links do not fake progress", () => {
  const p = progressTracker();
  p.observe("search_web", {}, [
    { url: "https://docs.test/a" },
    { url: "https://docs.test/b" },
  ]);
  for (let n = 0; n < 6; n++) {
    p.observe("search_web", { query: "new wording " + n }, [
      { url: "https://docs.test/b#top" },
      { url: "https://docs.test/a?utm_source=" + n },
    ]);
    assert.equal(
      p.decision(n),
      n === 2 ? "recover" : n === 5 ? "stuck" : "continue",
    );
  }
});
test("same file or page can make progress when actual contents change; A/B loops cannot", () => {
  const p = progressTracker();
  assert.ok(p.observe("read_file", { path: "a.ts" }, { content: "before" }));
  assert.ok(p.observe("read_file", { path: "a.ts" }, { content: "after" }));
  for (let n = 0; n < 6; n++)
    assert.equal(
      p.observe(
        "read_file",
        { path: "a.ts" },
        { content: n % 2 ? "after" : "before" },
      ),
      false,
    );
  assert.equal(p.decision(9), "recover");
  for (let n = 0; n < 3; n++)
    p.observe("read_file", { path: "a.ts" }, { content: "before" });
  assert.equal(p.decision(10), "stuck");
  const page = progressTracker();
  assert.ok(
    page.observe(
      "browse_page",
      { url: "https://docs.test" },
      { text: "old", image: "one" },
    ),
  );
  assert.equal(
    page.observe(
      "browse_page",
      { url: "https://docs.test" },
      { text: "old", image: "different", title: "dynamic" },
    ),
    false,
  );
  assert.ok(
    page.observe(
      "browse_page",
      { url: "https://docs.test" },
      { text: "changed" },
    ),
  );
});
test("empty/error/declined results and random proposal IDs do not reset a stall; recovery can succeed", () => {
  const p = progressTracker();
  for (let n = 0; n < 3; n++) p.observe("search_web", { query: String(n) }, []);
  assert.equal(p.decision(3), "recover");
  assert.ok(p.observe("read_document", {}, { text: "New source" }));
  assert.equal(p.stalled, 0);
  for (let n = 0; n < 6; n++)
    p.observe(
      "run_command",
      {},
      n % 2 ? { error: "failure " + n } : { status: "User declined command" },
    );
  assert.equal(p.decision(9), "recover");
  for (let n = 0; n < 3; n++)
    p.observe("run_command", {}, { error: "Still unavailable" });
  assert.equal(p.decision(10), "stuck");
  const edits = progressTracker();
  assert.ok(
    edits.observe(
      "propose_file",
      { path: "x", content: "code" },
      { proposalId: "one", status: "File change applied" },
    ),
  );
  assert.equal(
    edits.observe(
      "propose_file",
      { path: "x", content: "code" },
      { proposalId: "two", status: "File change applied" },
    ),
    false,
  );
  assert.equal(
    edits.observe(
      "propose_file",
      { path: "x", content: "new" },
      { proposalId: "three", status: "User rejected the proposal" },
    ),
    false,
  );
  assert.ok(
    edits.observe("run_command", {}, { exitCode: 0, output: "Tests passed" }),
  );
  assert.equal(
    edits.observe("run_command", {}, { exitCode: 1, output: "new error" }),
    true,
  );
});

test("batched calls cannot skip the recovery opportunity", () => {
  const p = progressTracker();
  for (let n = 0; n < 7; n++) p.observe("search_web", { query: String(n) }, []);
  assert.equal(p.exhausted, false);
  assert.equal(p.decision(2), "recover");
  assert.equal(p.exhausted, false);
  assert.ok(
    p.observe("read_document", {}, { text: "Recovery found documentation" }),
  );
  assert.equal(p.decision(3), "continue");
});
