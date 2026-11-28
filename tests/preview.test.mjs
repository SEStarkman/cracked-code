import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { createRequire } from "node:module";

test("browser inspections reuse one tab, preserve focus, and reopen after disposal", async () => {
  const panels = [];
  const vscode = {
    EventEmitter: class {
      event() {}
    },
    ViewColumn: { Active: 1 },
    window: {
      createWebviewPanel(type, title, column) {
        const panel = {
          title,
          webview: {},
          reveals: [],
          onDidDispose(fn) {
            this.dispose = fn;
          },
          reveal(...args) {
            this.reveals.push(args);
          },
        };
        panels.push({ panel, column });
        return panel;
      },
    },
  };
  const require = createRequire(import.meta.url);
  const sandbox = {
    require: (name) => (name === "vscode" ? vscode : require(name)),
    module: { exports: {} },
  };
  vm.runInNewContext(
    (await fs.readFile("workbench/extension.cjs", "utf8")) +
      "\nmodule.exports.openPreview=openPreview;",
    sandbox,
  );
  const open = sandbox.module.exports.openPreview;
  assert.throws(
    () => open({ title: "invalid", image: "https://example.com" }),
    /Invalid screenshot/,
  );
  assert.equal(panels.length, 0);
  open({ title: "First", image: "data:image/png;base64,AAAA" });
  open({ title: "Next <page>", image: "data:image/png;base64,BBBB" });
  assert.equal(panels.length, 1);
  assert.equal(panels[0].panel.title, "Next <page>");
  assert.match(panels[0].panel.webview.html, /Next &lt;page>/);
  assert.equal(panels[0].column.preserveFocus, true);
  assert.ok(panels[0].panel.reveals.every((args) => args[1] === true));
  panels[0].panel.dispose();
  open({ title: "Reopened", image: "data:image/png;base64,CCCC" });
  assert.equal(panels.length, 2);
});
