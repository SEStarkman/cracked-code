import test from "node:test";
import assert from "node:assert/strict";
import { groupActivities } from "../src/history.ts";

test("activity stays with its owning user turn across completion, error and reload", () => {
  const messages = [
    { id: "a", role: "user", createdAt: 10 },
    { id: "answer", role: "assistant", createdAt: 30 },
    { id: "b", role: "user", createdAt: 40 },
    { id: "err", role: "error", createdAt: 70 },
  ];
  const events = [
    { type: "tool", id: "1", turnId: "a", status: "complete", createdAt: 20 },
    { type: "tool", id: "2", turnId: "b", status: "error", createdAt: 50 },
    {
      type: "proposal",
      turnId: "a",
      createdAt: 80,
      proposal: { id: "p", status: "applied" },
    },
  ];
  const groups = groupActivities(
    ...JSON.parse(JSON.stringify([messages, events])),
  );
  assert.deepEqual(
    groups.get("a").map((a) => a.id || a.proposal.id),
    ["1", "p"],
  );
  assert.deepEqual(
    groups.get("b").map((a) => a.id),
    ["2"],
  );
});
test("legacy timestamps assign all retained tools to their historical turn, never latest-eight", () => {
  const messages = [
    { id: "old", role: "user", createdAt: 10 },
    { id: "new", role: "user", createdAt: 50 },
  ];
  const events = Array.from({ length: 20 }, (_, id) => ({
    type: "tool",
    id: String(id),
    createdAt: 20 + id,
  }));
  events.push(
    { type: "tool", id: "last", createdAt: 55 },
    { type: "terminal", createdAt: 56 },
  );
  const groups = groupActivities(messages, events);
  assert.equal(groups.get("old").length, 20);
  assert.equal(groups.get("new").length, 1);
  assert.equal(
    groupActivities(messages, [
      { type: "tool", turnId: "deleted", createdAt: 55 },
    ]).size,
    0,
  );
});
