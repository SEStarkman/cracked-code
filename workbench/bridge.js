(() => {
  const host = acquireVsCodeApi();
  const pending = new Map();
  let seq = 0;
  const nativeFetch = window.fetch.bind(window);
  let selected = null;
  function selection() {
    const el = document.activeElement;
    if (
      (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) &&
      typeof el.selectionStart === "number"
    ) {
      if (el.selectionStart !== el.selectionEnd)
        return {
          text: el.value.slice(el.selectionStart, el.selectionEnd),
          input: el,
          start: el.selectionStart,
          end: el.selectionEnd,
        };
      return null;
    }
    const value = window.getSelection();
    const text = value?.toString() || "";
    return text
      ? {
          text,
          ranges: Array.from({ length: value.rangeCount }, (_, i) =>
            value.getRangeAt(i).cloneRange(),
          ),
        }
      : null;
  }
  function rememberSelection() {
    const current = selection();
    if (current) selected = current;
  }
  function clipboardWrite(text) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Copy timed out. Try again."));
      }, 5000);
      pending.set(id, { resolve, reject, timer });
      host.postMessage({ type: "clipboard-write", id, text });
    });
  }
  function reportCopyError(error) {
    window.dispatchEvent(
      new CustomEvent("crackedcode-copy-error", {
        detail: error.message || "Could not copy text",
      }),
    );
  }
  function copySelection() {
    const value = selection() || selected;
    if (!value?.text) return false;
    // Capture before the workbench's native key/menu route can collapse the range.
    selected = value;
    if (value.input) value.input.setSelectionRange(value.start, value.end);
    else if (value.ranges?.length) {
      const current = window.getSelection();
      current.removeAllRanges();
      for (const r of value.ranges) current.addRange(r.cloneRange());
    }
    clipboardWrite(value.text).catch(reportCopyError);
    return true;
  }
  document.addEventListener("selectionchange", rememberSelection);
  document.addEventListener("select", rememberSelection, true);
  document.addEventListener("pointerup", rememberSelection, true);
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button === 0) selected = null;
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      const key = event.key.toLowerCase();
      const isCopy =
        key === "c" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey;
      if (isCopy) {
        if (copySelection()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (!["meta", "control", "shift", "alt"].includes(key)) selected = null;
    },
    true,
  );
  document.addEventListener(
    "copy",
    (event) => {
      if (copySelection()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  window.crackedcodeWorkbench = {
    post: (value) => host.postMessage({ type: "command", ...value }),
    copyText: clipboardWrite,
  };
  window.crackedcode = {
    chooseFolder: () =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject, folder: true });
        host.postMessage({ type: "folder", id });
      }),
  };
  window.fetch = (url, options = {}) => {
    if (typeof url !== "string" || !url.startsWith("/api/"))
      return nativeFetch(url, options);
    return new Promise((resolve, reject) => {
      // A reloaded webview must never consume packets from its previous reader.
      const id = options.signal ? crypto.randomUUID() : ++seq;
      pending.set(id, { resolve, reject });
      options.signal?.addEventListener(
        "abort",
        () => {
          const req = pending.get(id);
          if (!req) return;
          pending.delete(id);
          host.postMessage({ type: "detach", id });
          if (req.controller) req.controller.error(options.signal.reason);
          else reject(options.signal.reason);
        },
        { once: true },
      );
      host.postMessage({
        type: "api",
        id,
        route: url,
        method: options.method || "GET",
        body: options.body,
      });
    });
  };
  window.addEventListener("message", ({ data: m }) => {
    if (m.type === "command") {
      if (m.command === "copy-selection") {
        copySelection();
        return;
      }
      window.dispatchEvent(
        new CustomEvent("crackedcode-command", { detail: m }),
      );
      return;
    }
    const req = pending.get(m.id);
    if (!req) return;
    if (m.type === "clipboard-result") {
      clearTimeout(req.timer);
      pending.delete(m.id);
      if (m.error) req.reject(new Error(m.error));
      else req.resolve();
      return;
    }
    if (m.type === "folder-result") {
      pending.delete(m.id);
      req.resolve(m.path);
      return;
    }
    if (m.type === "response") {
      if (m.stream) {
        const stream = new ReadableStream({
          start(c) {
            req.controller = c;
          },
        });
        req.resolve(
          new Response(stream, {
            status: m.status,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      } else {
        pending.delete(m.id);
        req.resolve(
          new Response(m.body, {
            status: m.status,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
    }
    if (m.type === "chunk")
      req.controller?.enqueue(new TextEncoder().encode(m.text));
    if (m.type === "end") {
      req.controller?.close();
      pending.delete(m.id);
    }
    if (m.type === "failure") {
      req.controller?.error(new Error(m.error));
      req.reject(new Error(m.error));
      pending.delete(m.id);
    }
  });
  window.addEventListener(
    "keydown",
    (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "l" && !e.shiftKey) {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("crackedcode-command", {
            detail: { command: "focus" },
          }),
        );
      } else if (e.key.toLowerCase() === "l" && e.shiftKey) {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("crackedcode-command", {
            detail: { command: "new-chat" },
          }),
        );
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        window.dispatchEvent(
          new CustomEvent("crackedcode-command", {
            detail: { command: "focus" },
          }),
        );
      } else if (e.key.toLowerCase() === "p") {
        e.preventDefault();
        host.postMessage({
          type: "command",
          command: e.shiftKey ? "palette" : "quick-open",
        });
      } else if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        host.postMessage({
          type: "command",
          command: e.altKey ? "toggle-agent" : "toggle-sidebar",
        });
      } else if (e.key === "`") {
        e.preventDefault();
        host.postMessage({ type: "command", command: "terminal" });
      }
    },
    true,
  );
})();
