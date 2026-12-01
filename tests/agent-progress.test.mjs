// Scripted transport/tool tests of the real agent orchestration; live qualification is separate.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
let session,
  ids = 0,
  answer,
  execute;
mock.module("../server/state.mjs", {
  exports: {
    state: { offline: false, sessions: [] },
    dataDir: "/private/tmp/crackedcode-scripted-agent-state",
    persist: () => {},
    id: () => String(++ids),
    sessionById: () => session,
  },
});
mock.module("../server/project.mjs", {
  exports: {
    projectContext: async () => ({
      text: "Scripted test index",
      files: [],
      index: null,
    }),
    indexProject: async () => ({ digest: "fixture" }),
  },
});
mock.module("../server/models.mjs", {
  exports: {
    loadModel: async () => ({
      endpoint: "scripted",
      name: "Scripted test transport",
    }),
  },
});
mock.module("../server/tools.mjs", {
  exports: {
    readFile: async () => {},
    commandSandboxAvailable: true,
    definitions: () => [{ function: { name: "read_document" } }],
    executeTool: async (...a) => execute(...a),
  },
});
mock.module("../server/completion.mjs", {
  exports: {
    completion: async (endpoint, messages, tools, signal, emit) => {
      const r = answer(messages, tools);
      if (r.content) emit({ type: "token", text: r.content });
      if (r.stopAfterTokens) {
        cancelRun();
        throw new Error("This operation was aborted");
      }
      return r;
    },
  },
});
const { runAgent, cancelRun } = await import("../server/agent.mjs");
const call = (n, query) => ({
  id: "call-" + n,
  function: {
    name: "read_document",
    arguments: JSON.stringify({ url: query }),
  },
});
async function run(prompt = "Research the task") {
  session = {
    id: "test",
    workspace: ".",
    title: "New chat",
    messages: [],
    events: [],
  };
  const events = [];
  await runAgent({ sessionId: "test", prompt, modelId: "scripted" }, (e) =>
    events.push(e),
  );
  return events;
}
test("real orchestration continues for 80 productive model/tool cycles", async () => {
  let n = 0;
  execute = async (name, args) => ({ text: "New documentation " + args.url });
  answer = (messages, tools) =>
    ++n <= 80
      ? { content: "", tool_calls: [call(n, "https://docs.test/" + n)] }
      : { content: "Finished", tool_calls: [] };
  await run();
  assert.equal(session.events.filter((e) => e.type === "tool").length, 80);
  assert.equal(session.messages.at(-1).content, "Finished");
});
test("stuck loop gets one recovery opportunity and then a tool-free final response", async () => {
  let n = 0,
    synthesis = false;
  execute = async () => ({ text: "Same documentation" });
  answer = (messages, tools) => {
    if (!tools.length) {
      synthesis = true;
      return {
        content: "Only one source was found; task incomplete",
        tool_calls: [],
      };
    }
    return { content: "", tool_calls: [call(++n, "https://docs.test/" + n)] };
  };
  const events = await run();
  assert.ok(synthesis);
  assert.equal(n, 7);
  assert.equal(
    events.filter((e) => e.text === "Trying another approach").length,
    1,
  );
  assert.equal(session.messages.at(-1).role, "assistant");
});
test("new observation after recovery resets the stall and allows work to continue", async () => {
  let n = 0;
  execute = async (name, args) => ({
    text: args.url.endsWith("/5") ? "New useful source" : "Same source",
  });
  answer = (messages, tools) => {
    assert.ok(tools.length);
    return ++n <= 5
      ? { content: "", tool_calls: [call(n, "https://docs.test/" + n)] }
      : { content: "Recovered", tool_calls: [] };
  };
  const events = await run();
  assert.ok(events.some((e) => e.text === "Trying another approach"));
  assert.equal(session.messages.at(-1).content, "Recovered");
});
test("cancellation between calls prevents execution of the next tool in a batch", async () => {
  let executions = 0;
  answer = () => ({
    content: "",
    tool_calls: [call(1, "one"), call(2, "two")],
  });
  execute = async () => {
    executions++;
    cancelRun();
    return { text: "First observation" };
  };
  await run();
  assert.equal(executions, 1);
  assert.equal(session.messages.at(-1).content, "Response stopped");
});

test("stopping mid-answer keeps the partial text in the chat", async () => {
  answer = () => ({
    content: "1. The first electronic computer",
    tool_calls: [],
    stopAfterTokens: true,
  });
  const events = await run();
  const end = events.findIndex((e) => e.type === "message-end");
  const error = events.findIndex((e) => e.type === "error");
  assert.ok(
    end >= 0 && end < error,
    "partial answer is sent before the stop notice",
  );
  assert.equal(events[end].message.content, "1. The first electronic computer");
  assert.equal(events[end].message.interrupted, true);
  assert.deepEqual(
    session.messages.slice(-2).map((m) => m.content),
    ["1. The first electronic computer", "Response stopped"],
  );
});

test("emergency ceiling reserves a final answer and is distinguished from a loop", async () => {
  let n = 0,
    ceiling = false;
  execute = async (name, args) => ({ text: "New evidence " + args.url });
  answer = (messages, tools) => {
    if (!tools.length) {
      ceiling = messages.at(-1).content.includes("emergency execution ceiling");
      return {
        content: "Reached execution ceiling; more work remains",
        tool_calls: [],
      };
    }
    return { content: "", tool_calls: [call(++n, "https://docs.test/" + n)] };
  };
  await run();
  assert.equal(n, 512);
  assert.ok(ceiling);
  assert.equal(session.messages.at(-1).role, "assistant");
});
test("failed verification forces a repair opportunity and completion uses the actual passing check", async () => {
  let n = 0,
    checks = 0;
  execute = async (name, args, run) => {
    run.task.checks.push({
      command: "fixture checks",
      status: ++checks === 1 ? "failed" : "passed",
      output: checks === 1 ? "Expected 5, got 4" : "All checks passed",
      projectDigest: "fixture",
      stale: false,
    });
    return { text: "New diagnostic " + checks };
  };
  answer = (messages) => {
    n++;
    if (n === 1 || n === 3)
      return { content: "", tool_calls: [call(n, "https://fixture/" + n)] };
    return { content: "Finished", tool_calls: [] };
  };
  await run();
  assert.equal(checks, 2);
  assert.equal(session.tasks.at(-1).verification, "passed");
  assert.equal(session.tasks.at(-1).status, "completed");
});
test("declined verification never causes an automatic repeat approval", async () => {
  let n = 0;
  execute = async (name, args, run) => {
    run.task.changes.push({ path: "fixture.py", status: "applied" });
    run.task.checks.push({ command: "fixture checks", status: "declined" });
    return { text: "Declined fixture" };
  };
  answer = () =>
    ++n === 1
      ? { content: "", tool_calls: [call(n, "https://fixture")] }
      : { content: "Verification was declined", tool_calls: [] };
  await run();
  assert.equal(n, 2);
  assert.equal(session.tasks.at(-1).verification, "unverified");
});
test("an explicit no-commands request does not trigger the automatic verification prompt", async () => {
  let n = 0;
  execute = async (name, args, run) => {
    assert.equal(run.allowCommands, false);
    run.task.changes.push({ path: "fixture.py", status: "applied" });
    return { text: "Applied fixture change" };
  };
  answer = () =>
    ++n === 1
      ? { content: "", tool_calls: [call(n, "https://fixture")] }
      : {
          content: "Changed; not verified because commands were disabled",
          tool_calls: [],
        };
  await run("Make the reviewed edit. Do not run commands.");
  assert.equal(n, 2);
  assert.equal(session.tasks.at(-1).verification, "unverified");
});
