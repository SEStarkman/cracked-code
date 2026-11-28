import React from "react";
import { createRoot } from "react-dom/client";
import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";
import App from "./App";
import "./styles.css";
self.MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === "json") return new JsonWorker();
    if (["css", "scss", "less"].includes(label)) return new CssWorker();
    if (["html", "handlebars", "razor"].includes(label))
      return new HtmlWorker();
    if (["typescript", "javascript"].includes(label)) return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });
monaco.typescript.typescriptDefaults.setCompilerOptions({
  jsx: monaco.typescript.JsxEmit.ReactJSX,
  target: monaco.typescript.ScriptTarget.ESNext,
  allowJs: true,
  allowNonTsExtensions: true,
  module: monaco.typescript.ModuleKind.ESNext,
});
monaco.typescript.typescriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: false,
});
monaco.typescript.javascriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: false,
});
monaco.editor.defineTheme("crackedcode", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "comment", foreground: "797e82", fontStyle: "italic" },
    { token: "keyword", foreground: "c5a7df" },
    { token: "string", foreground: "c7bc93" },
    { token: "number", foreground: "a6c9bd" },
    { token: "type.identifier", foreground: "b9cddd" },
    { token: "delimiter", foreground: "91969b" },
  ],
  colors: {
    "editor.background": "#191919",
    "editor.foreground": "#d4d4d4",
    "editorLineNumber.foreground": "#55585b",
    "editorLineNumber.activeForeground": "#b7b7b7",
    "editor.selectionBackground": "#38414d",
    "editor.lineHighlightBackground": "#202020",
    "editorCursor.foreground": "#dbdbdb",
    "editorIndentGuide.background1": "#2c2c2c",
    "editorWidget.background": "#232323",
    "editorWidget.border": "#3a3a3a",
    "editorGutter.background": "#191919",
    "scrollbarSlider.background": "#ffffff15",
    "scrollbarSlider.hoverBackground": "#ffffff25",
  },
});
if (window.crackedcode) document.documentElement.dataset.desktop = "true";
createRoot(document.getElementById("root")!).render(<App />);
