// Scripted model, real agent, approval gates, HTTP server and client stream reader.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { followAgent } from "../src/api.ts";

const root = await fs.mkdtemp(path.resolve(".tmp/agent-stream-"));
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "data");
process.env.CRACKEDCODE_WORKSPACE = path.join(root, "workspace");
await fs.mkdir(process.env.CRACKEDCODE_WORKSPACE);
const models = await import("../server/models.mjs");
const tools = await import("../server/tools.mjs");
mock.module("../server/models.mjs", {
  exports: { ...models, loadModel: async () => ({ name: "Scripted" }) },
});
mock.module("../server/tools.mjs", {
  exports: { ...tools, commandSandboxAvailable: true },
});
let respond;
mock.module("../server/completion.mjs", {
  exports: {
    completion: async (_endpoint, _messages, _tools, signal, emit) =>
      respond(emit, signal),
  },
});
const { createServer } = await import("../server/index.mjs");
const { cancelRun } = await import("../server/agent.mjs");
const server = createServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;
const nativeFetch = globalThis.fetch;
const token = (await (await nativeFetch(base + "/api/bootstrap")).json())
  .clientToken;
const call = (route, body) =>
  nativeFetch(base + "/api/" + route, {
    headers: { "X-Crackedcode-Client": token },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
test.after(() => {
  cancelRun();
  server.closeAllConnections();
  server.close();
});
const start = { modelId: "scripted", prompt: "Check the workspace" };
async function newRun() {
  const { id } = await (await call("sessions", {})).json();
  return { sessionId: id, runId: crypto.randomUUID() };
}
const command = () => ({
  content: "",
  tool_calls: [
    {
      id: crypto.randomUUID(),
      function: { name: "run_command", arguments: '{"command":"pwd"}' },
    },
  ],
});
const reply = () => ({ content: "Finished", tool_calls: [] });
async function frames(response) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  return {
    cancel: () => reader.cancel(),
    async next(type) {
      for (;;) {
        const n = buf.indexOf("\n");
        if (n === -1) {
          const { done, value } = await reader.read();
          assert.ok(!done, "stream ended before " + type);
          buf += value;
          continue;
        }
        const line = buf.slice(0, n);
        buf = buf.slice(n + 1);
        if (line.startsWith(":") && type === "heartbeat") return line;
        if (!line.startsWith("data: ")) continue;
        const e = JSON.parse(line.slice(6));
        if (e.type === type) return e;
        assert.notEqual(e.type, "error", e.text);
      }
    },
  };
}
test(
  "an idle approval survives heartbeats, reader loss and reattachment until explicit Stop",
  { timeout: 6000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
    const run = await newRun();
    respond = command;
    const first = await frames(await call("agent", { ...run, ...start }));
    const approval = await first.next("approval");
    t.mock.timers.tick(15000);
    assert.match(await first.next("heartbeat"), /keep-alive/);
    await first.cancel();
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    const other = await newRun();
    assert.equal(
      (await call("agent/attach", { ...run, sessionId: other.sessionId }))
        .status,
      404,
    );
    assert.equal((await call("agent/stop", other)).status, 409);
    const resumed = await frames(await call("agent/attach", run));
    const snapshot = await resumed.next("snapshot");
    assert.deepEqual(snapshot.approval, approval);
    assert.equal(snapshot.session.tasks[0].status, "running");
    assert.equal((await call("agent/stop", run)).status, 200);
    assert.equal((await resumed.next("error")).text, "Response stopped");
    await resumed.next("done");
    assert.equal(
      (await call("approval", { id: approval.id, accept: true })).status,
      400,
    );
    const saved = await (await call("sessions/" + run.sessionId)).json();
    assert.equal(saved.tasks[0].status, "stopped");
    assert.equal(
      saved.events.find((e) => e.type === "tool").status,
      "interrupted",
    );
    assert.ok(!saved.events.some((e) => e.type === "terminal"));
  },
);
test(
  "client automatically restores a partial draft and a pending approval without resending",
  { timeout: 8000 },
  async (t) => {
    const run = await newRun();
    const resume = Promise.withResolvers(),
      approval = Promise.withResolvers();
    let calls = 0,
      starts = 0,
      attaches = 0;
    const snapshots = [];
    respond = async (emit) => {
      if (++calls === 1) {
        emit({ type: "token", text: "Checking" });
        await resume.promise;
        return { ...command(), content: "Checking" };
      }
      emit({ type: "token", text: "Finished" });
      return reply();
    };
    let drop;
    t.mock.method(globalThis, "fetch", (url, opts) => {
      if (url === "/api/agent") starts++;
      if (url === "/api/agent/attach") attaches++;
      const ctl = new AbortController();
      drop = () => ctl.abort();
      return nativeFetch(base + url, {
        ...opts,
        signal: AbortSignal.any([
          ctl.signal,
          ...(opts.signal ? [opts.signal] : []),
        ]),
      });
    });
    const done = followAgent(
      run,
      (e) => {
        if (
          (e.type === "token" && e.text === "Checking") ||
          e.type === "approval"
        )
          drop();
        if (e.type === "snapshot") {
          snapshots.push(e);
          if (e.approval) approval.resolve(e.approval);
          else resume.resolve();
        }
      },
      start,
    );
    const pending = await approval.promise;
    assert.equal(snapshots[0].draft.content, "Checking");
    assert.equal(pending.command, "pwd");
    assert.equal(
      (await call("approval", { id: pending.id, accept: false })).status,
      200,
    );
    assert.equal(
      (await call("approval", { id: pending.id, accept: true })).status,
      400,
    );
    await done;
    assert.deepEqual([starts, attaches, calls], [1, 2, 2]);
    const saved = await (await call("sessions/" + run.sessionId)).json();
    assert.deepEqual(
      saved.messages.map((m) => m.content),
      [start.prompt, "Checking", "Finished"],
    );
    assert.equal(
      saved.events.find((e) => e.type === "tool").status,
      "declined",
    );
    assert.ok(!saved.events.some((e) => e.type === "terminal"));
    const finished = await frames(await call("agent/attach", run));
    assert.equal((await finished.next("done")).type, "done");
    assert.equal((await call("agent", { ...run, ...start })).status, 400);
  },
);

test(
  "a disconnected file review is restored without applying the draft; shutdown interrupts it",
  { timeout: 6000 },
  async () => {
    const run = await newRun();
    respond = () => ({
      content: "",
      tool_calls: [
        {
          id: "proposal",
          function: {
            name: "propose_file",
            arguments: JSON.stringify({
              path: "draft.txt",
              content: "Review me",
            }),
          },
        },
      ],
    });
    const first = await frames(await call("agent", { ...run, ...start }));
    const { proposal } = await first.next("proposal");
    await first.cancel();
    const resumed = await frames(await call("agent/attach", run));
    const snapshot = await resumed.next("snapshot");
    assert.deepEqual(snapshot.proposal, proposal);
    assert.equal(snapshot.approval, undefined);
    cancelRun("shutdown");
    assert.match((await resumed.next("error")).text, /shut down/);
    await resumed.next("done");
    const saved = await (await call("sessions/" + run.sessionId)).json();
    assert.equal(saved.tasks[0].status, "interrupted");
    await assert.rejects(
      fs.stat(path.join(process.env.CRACKEDCODE_WORKSPACE, "draft.txt")),
      { code: "ENOENT" },
    );
  },
);
