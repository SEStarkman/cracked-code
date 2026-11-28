import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const bridge = await fs.readFile(
  new URL("../workbench/bridge.js", import.meta.url),
  "utf8",
);
function panel() {
  const handlers = new Map(),
    messages = [],
    events = [];
  let text = "",
    ranges = [];
  class Input {
    constructor(value, start, end) {
      this.value = value;
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
  }
  class Textarea extends Input {}
  const on = (name, fn) => {
    const h = handlers.get(name) || [];
    h.push(fn);
    handlers.set(name, h);
  };
  const fire = (name, event = {}) => {
    for (const fn of handlers.get(name) || []) fn(event);
  };
  const selection = {
    toString: () => text,
    get rangeCount() {
      return ranges.length;
    },
    getRangeAt: (i) => ranges[i],
    removeAllRanges() {
      text = "";
      ranges = [];
    },
    addRange(r) {
      text = r.text;
      ranges.push(r);
    },
  };
  const context = {
    acquireVsCodeApi: () => ({ postMessage: (m) => messages.push(m) }),
    document: { activeElement: {}, addEventListener: on },
    window: {
      fetch: () => {},
      getSelection: () => selection,
      addEventListener: on,
      dispatchEvent: (e) => events.push(e),
    },
    HTMLInputElement: Input,
    HTMLTextAreaElement: Textarea,
    CustomEvent: class {
      constructor(type, opts) {
        this.type = type;
        this.detail = opts.detail;
      }
    },
    Response,
    ReadableStream,
    TextEncoder,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(bridge, context);
  const range = (value) => ({
    text: value,
    cloneRange() {
      return range(this.text);
    },
  });
  return {
    context,
    messages,
    events,
    fire,
    select(value) {
      text = value;
      ranges = [range(value)];
      fire("selectionchange");
    },
    collapse() {
      text = "";
      ranges = [];
    },
    selection,
    Input,
    Textarea,
    key(key, props = {}) {
      const e = {
        key,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() {
          this.prevented = true;
        },
        stopImmediatePropagation() {
          this.stopped = true;
        },
        ...props,
      };
      fire("keydown", e);
      return e;
    },
    ack(error) {
      for (const m of messages.filter((m) => m.type === "clipboard-write"))
        fire("message", {
          data: { type: "clipboard-result", id: m.id, error },
        });
    },
  };
}
test("Cmd+C copies selected prose through the native bridge and preserves its range", () => {
  const p = panel();
  p.select("line one\nline two");
  const e = p.key("c");
  assert.equal(e.prevented, true);
  assert.equal(e.stopped, true);
  assert.equal(p.messages.at(-1).text, "line one\nline two");
  assert.equal(p.selection.toString(), "line one\nline two");
  p.ack();
});
test("native Copy can use the captured range after the workbench collapses selection", () => {
  const p = panel();
  p.select('const copied = "雪";');
  p.collapse();
  p.fire("message", { data: { type: "command", command: "copy-selection" } });
  assert.equal(p.messages.at(-1).text, 'const copied = "雪";');
  assert.equal(p.selection.toString(), 'const copied = "雪";');
  p.ack();
});
test("composer Copy copies only the selected substring; deliberate clearing prevents stale text copy", () => {
  const p = panel();
  p.context.document.activeElement = new p.Textarea(
    "before selected after",
    7,
    15,
  );
  p.fire("select");
  p.key("c");
  assert.equal(p.messages.at(-1).text, "selected");
  p.ack();
  p.fire("pointerdown", { button: 0 });
  p.context.document.activeElement.selectionStart = 0;
  p.context.document.activeElement.selectionEnd = 0;
  const before = p.messages.length;
  const e = p.key("c");
  assert.equal(e.prevented, undefined);
  assert.equal(p.messages.length, before);
});
test("copy buttons await native success and expose native failures without using browser clipboard permissions", async () => {
  const p = panel();
  const copied =
    p.context.window.crackedcodeWorkbench.copyText("response and code");
  p.ack();
  await copied;
  const failed =
    p.context.window.crackedcodeWorkbench.copyText("another response");
  p.ack("Native clipboard unavailable");
  await assert.rejects(failed, /Native clipboard unavailable/);
});
test("native copy event uses the same bridge and empty selections leave copy untouched", () => {
  const p = panel();
  let prevented = false;
  p.select("plain text");
  p.fire("copy", {
    preventDefault() {
      prevented = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(prevented, true);
  p.ack();
  p.key("ArrowRight");
  p.collapse();
  const before = p.messages.length;
  p.key("c");
  assert.equal(p.messages.length, before);
});
