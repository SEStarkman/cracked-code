import crypto from "node:crypto";
import fs from "node:fs/promises";
import { completion } from "./completion.mjs";
import { modelStatus, getModel } from "./models.mjs";
import { state, persist } from "./state.mjs";
export let checkingModel = null;
let controller = null;
const definition = (name, properties) => ({
  type: "function",
  function: {
    name,
    description: "Virtual diagnostic tool. No filesystem operations.",
    parameters: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  },
});
export function cancelModelCheck() {
  controller?.abort();
}
export async function modelCheck(id) {
  if (checkingModel) throw Error("A model check is already running");
  const active = modelStatus().active;
  if (active?.id !== id) throw Error("Load this model before testing tools");
  if (modelStatus().loading) throw Error("Wait for model loading to finish");
  checkingModel = id;
  controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(60000),
  ]);
  const marker = String(crypto.randomInt(100000, 999999));
  const result = {
    passed: false,
    checkedAt: Date.now(),
    detail: "",
    size: 0,
    mtime: 0,
  };
  try {
    const model = await getModel(id);
    const stat = await fs.stat(model.path);
    result.size = stat.size;
    result.mtime = stat.mtimeMs;
    const messages = [
      {
        role: "system",
        content:
          "This is a tool-format diagnostic with virtual files. Use exactly the requested tool. Do not answer in prose.",
      },
      { role: "user", content: "Use read_file to read readiness-input.txt." },
    ];
    const read = definition("read_file", { path: { type: "string" } });
    const first = await completion(
      active.endpoint,
      messages,
      [read],
      signal,
      () => {},
      () => {},
      { fitContext: true },
    );
    const c = first.tool_calls[0];
    if (
      first.tool_calls.length !== 1 ||
      JSON.parse(c.function.arguments).path !== "readiness-input.txt"
    )
      throw Error("The model did not request the virtual read tool correctly");
    messages.push(
      { ...first, content: first.content || null },
      {
        role: "tool",
        tool_call_id: c.id,
        content: JSON.stringify({ content: marker }),
      },
      {
        role: "user",
        content:
          "Use propose_file to create readiness-result.txt containing exactly the value returned by read_file. No other text.",
      },
    );
    const write = definition("propose_file", {
      path: { type: "string" },
      content: { type: "string" },
    });
    const second = await completion(
      active.endpoint,
      messages,
      [write],
      signal,
      () => {},
      () => {},
      { fitContext: true },
    );
    const args =
      second.tool_calls[0] &&
      JSON.parse(second.tool_calls[0].function.arguments);
    if (
      second.tool_calls.length !== 1 ||
      args.path !== "readiness-result.txt" ||
      args.content.trim() !== marker
    )
      throw Error(
        "The model did not preserve the tool result in the virtual write",
      );
    result.passed = true;
    result.detail =
      "Virtual read/write tool calls passed. This does not verify general answer accuracy.";
  } catch (e) {
    result.detail = signal.aborted
      ? "Tool check cancelled or timed out"
      : e.message;
  } finally {
    checkingModel = null;
    controller = null;
  }
  state.modelChecks ||= {};
  state.modelChecks[id] = result;
  persist();
  return result;
}
export async function checkedModels(models) {
  return Promise.all(
    models.map(async (m) => {
      const c = state.modelChecks?.[m.id];
      if (!c) return m;
      const s = await fs.stat(m.path).catch(() => null);
      return s?.size === c.size && s?.mtimeMs === c.mtime
        ? { ...m, toolCheck: c }
        : m;
    }),
  );
}
