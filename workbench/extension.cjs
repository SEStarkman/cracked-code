const vscode = require("vscode");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
let server,
  backend,
  models,
  tools,
  agent,
  token,
  endpoint,
  context,
  provider,
  output;
const changed = new vscode.EventEmitter();
const modelChanged = new vscode.EventEmitter();
const workspace = () =>
  vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
  path.join(context.globalStorageUri.fsPath, "scratch");
class History {
  onDidChangeTreeData = changed.event;
  async getChildren() {
    try {
      return (await request("/api/bootstrap")).sessions;
    } catch {
      return [];
    }
  }
  getTreeItem(s) {
    const item = new vscode.TreeItem(s.title);
    item.id = s.id;
    item.contextValue = "chat";
    item.iconPath = new vscode.ThemeIcon("comment");
    item.description = new Date(s.updatedAt).toLocaleDateString();
    item.tooltip = s.title;
    item.command = {
      command: "crackedcode.openChat",
      title: "Open Chat",
      arguments: [s.id],
    };
    return item;
  }
}
class Library {
  onDidChangeTreeData = modelChanged.event;
  async getChildren() {
    try {
      return (await request("/api/models")).models;
    } catch {
      return [];
    }
  }
  getTreeItem(m) {
    const item = new vscode.TreeItem(m.name);
    item.id = m.id;
    item.description = m.format;
    item.tooltip = m.compatible
      ? `${m.source}\n${(m.size / 1024 ** 3).toFixed(1)} GiB · ≈ ${m.memoryGB} GiB memory (estimated)`
      : m.unavailable || "Not compatible";
    item.iconPath = new vscode.ThemeIcon(
      m.compatible ? "chip" : "circle-slash",
    );
    if (m.compatible)
      item.command = {
        command: "crackedcode.loadModel",
        title: "Load Model",
        arguments: [m.id],
      };
    return item;
  }
}
async function request(route, options = {}) {
  const r = await fetch(endpoint + route, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Crackedcode-Client": token || "",
      ...options.headers,
    },
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}
const post = (route, data = {}) =>
  request(route, { method: "POST", body: JSON.stringify(data) });
function activeContext() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== "file") return null;
  const root = workspace();
  const relative = path.relative(root, editor.document.uri.fsPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return {
    relativePath: relative.replaceAll(path.sep, "/"),
    dirty: editor.document.isDirty,
  };
}
async function review(id) {
  const p = tools.proposals.get(id);
  if (!p)
    throw new Error("This review expired. Ask the agent for a new proposal.");
  const name = id + "/" + encodeURIComponent(path.basename(p.path));
  const modified = vscode.Uri.parse("crackedcode-proposal:/" + name);
  const original = vscode.Uri.parse("crackedcode-original:/" + name);
  await vscode.commands.executeCommand(
    "vscode.diff",
    original,
    modified,
    p.path + " — Proposed change",
    { preview: true, preserveFocus: true },
  );
}
// A decided proposal no longer needs its diff.
async function closeReview(id) {
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      ({ input }) =>
        input instanceof vscode.TabInputTextDiff &&
        input.modified.scheme === "crackedcode-proposal" &&
        input.modified.path.split("/")[1] === id,
    );
  if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
}
let previewPanel;
function openPreview(p) {
  if (!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(p.image || ""))
    throw new Error("Invalid screenshot");
  const panel =
    previewPanel ||
    vscode.window.createWebviewPanel(
      "crackedcode.preview",
      p.title || "Website preview",
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
      { enableScripts: false },
    );
  if (!previewPanel) {
    previewPanel = panel;
    panel.onDidDispose(() => {
      previewPanel = undefined;
    });
  }
  panel.title = p.title || "Website preview";
  panel.reveal(vscode.ViewColumn.Active, true);
  const title = String(p.title || p.url || "Preview").replace(
    /[<&"]/g,
    (c) => ({ "<": "&lt;", "&": "&amp;", '"': "&quot;" })[c],
  );
  if (!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(p.image || ""))
    throw new Error("Invalid screenshot");
  panel.webview.html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{margin:0;background:#191919;color:#aaa;font:12px system-ui}header{padding:12px;border-bottom:1px solid #333}img{display:block;max-width:100%;margin:auto}</style></head><body><header>${title}</header><img src="${p.image}" alt="Website screenshot"></body></html>`;
}
class AgentView {
  constructor(section = "chat") {
    this.section = section;
  }
  view;
  ready = false;
  queue = [];
  async resolveWebviewView(view) {
    this.view = view;
    this.ready = false;
    if (this.section === "library") {
      provider?.send("close-models");
      if (view.onDidChangeVisibility)
        context.subscriptions.push(
          view.onDidChangeVisibility(() => {
            if (view.visible) provider?.send("close-models");
          }),
        );
    }
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
    };
    const nonce = crypto.randomBytes(16).toString("hex");
    let html = await fs.readFile(
      path.join(context.extensionPath, "media/index.html"),
      "utf8",
    );
    html = html.replace(/(?:src|href)="([^"#]+)"/g, (match, value) => {
      if (value.startsWith("http")) return "";
      const uri = view.webview.asWebviewUri(
        vscode.Uri.joinPath(
          context.extensionUri,
          "media",
          value.replace(/^\.\//, ""),
        ),
      );
      return (
        match.slice(0, match.indexOf("=") + 1) + JSON.stringify(uri.toString())
      );
    });
    const bridge = await fs.readFile(
      path.join(context.extensionPath, "bridge.js"),
      "utf8",
    );
    const csp = `default-src 'none'; script-src 'nonce-${nonce}' ${view.webview.cspSource}; style-src ${view.webview.cspSource} 'unsafe-inline'; img-src ${view.webview.cspSource} data: blob:; media-src ${view.webview.cspSource} data: blob:; font-src ${view.webview.cspSource} data:; worker-src ${view.webview.cspSource} blob:; connect-src ${view.webview.cspSource};`;
    html = html.replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${csp}"><script nonce="${nonce}">window.crackedcodeSection=${JSON.stringify(this.section)};window.crackedcodeNoFolder=${!vscode.workspace.workspaceFolders?.length};${bridge}</script>`,
    );
    view.webview.html = html;
    let subscription;
    view.webview.onDidReceiveMessage(async (m) => {
      try {
        if (m.type === "detach") {
          if (subscription?.id === m.id) subscription?.controller.abort();
          return;
        }
        if (m.type === "clipboard-write") {
          try {
            if (
              typeof m.text !== "string" ||
              Buffer.byteLength(m.text, "utf8") > 4 * 1024 * 1024
            )
              throw new Error("Select less than 4 MB of text to copy");
            await vscode.env.clipboard.writeText(m.text);
            view.webview.postMessage({ type: "clipboard-result", id: m.id });
          } catch (error) {
            view.webview.postMessage({
              type: "clipboard-result",
              id: m.id,
              error: error.message,
            });
          }
          return;
        }
        if (m.type === "api") {
          if (
            typeof m.route !== "string" ||
            !m.route.startsWith("/api/") ||
            m.route.includes("://")
          )
            throw new Error("Invalid route");
          if (!["GET", "POST", "PATCH", "DELETE"].includes(m.method))
            throw new Error("Invalid method");
          if (m.route === "/api/proposal" && m.method === "POST") {
            const b = JSON.parse(m.body || "{}");
            const p = tools.proposals.get(b.id);
            if (b.accept && p) {
              const dirty = vscode.workspace.textDocuments.some(
                (d) =>
                  d.isDirty && d.uri.fsPath === path.join(p.workspace, p.path),
              );
              if (dirty)
                throw new Error(
                  "Save or revert the unsaved file before applying this proposal.",
                );
            }
          }
          if (m.route === "/api/tasks/rollback" && m.method === "POST") {
            const { id } = JSON.parse(m.body || "{}");
            const { task, session } = backend.tasks.findTask(id);
            const targets = await Promise.all(
              task.changes.map(async (c) => [
                path.join(session.workspace, c.path),
                await backend.workspace.resolveFile(session.workspace, c.path, {
                  create: true,
                  agent: true,
                }),
              ]),
            );
            if (
              vscode.workspace.textDocuments.some(
                (d) =>
                  d.isDirty &&
                  targets.some((paths) => paths.includes(d.uri.fsPath)),
              )
            )
              throw Error(
                "Save or revert unsaved files before restoring this checkpoint",
              );
          }
          if (m.route === "/api/models/load" && m.method === "POST")
            provider.send("model-loading", {
              id: JSON.parse(m.body || "{}").id,
            });
          // A panel reload replaces only the stream reader, never the agent.
          const streaming =
            m.route === "/api/agent" || m.route === "/api/agent/attach";
          if (streaming) {
            subscription?.controller.abort();
            subscription = { id: m.id, controller: new AbortController() };
          }
          const r = await fetch(endpoint + m.route, {
            signal: streaming ? subscription.controller.signal : undefined,
            method: m.method,
            headers: {
              "Content-Type": "application/json",
              "X-Crackedcode-Client": token,
            },
            ...(m.body ? { body: m.body } : {}),
          });
          if (m.route === "/api/models/load")
            provider.send("model-loading", { id: "" });
          if (r.headers.get("content-type")?.includes("text/event-stream")) {
            view.webview.postMessage({
              type: "response",
              id: m.id,
              status: r.status,
              stream: true,
            });
            let buffer = "";
            const decoder = new TextDecoder();
            for await (const bytes of r.body) {
              const text = decoder.decode(bytes, { stream: true });
              view.webview.postMessage({ type: "chunk", id: m.id, text });
              buffer += text;
              let n;
              while ((n = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, n);
                buffer = buffer.slice(n + 1);
                if (line.startsWith("data: ")) {
                  try {
                    const e = JSON.parse(line.slice(6));
                    if (e.type === "terminal") {
                      output.append(e.text);
                      output.show(true);
                    }
                    if (e.type === "done") {
                      changed.fire();
                      modelChanged.fire();
                    }
                  } catch {}
                }
              }
            }
            view.webview.postMessage({ type: "end", id: m.id });
          } else {
            const text = await r.text();
            view.webview.postMessage({
              type: "response",
              id: m.id,
              status: r.status,
              body: text,
            });
            if (r.ok && m.route === "/api/proposal")
              await closeReview(JSON.parse(m.body || "{}").id);
            if (r.ok && m.route === "/api/models/load")
              provider.send("select-model", {
                id: JSON.parse(m.body || "{}").id,
              });
            if (m.method !== "GET") {
              changed.fire();
              modelChanged.fire();
            }
          }
          return;
        }
        if (m.type === "folder") {
          const selected = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
          });
          view.webview.postMessage({
            type: "folder-result",
            id: m.id,
            path: null,
          });
          if (selected?.[0])
            vscode.commands.executeCommand(
              "vscode.openFolder",
              selected[0],
              false,
            );
          return;
        }
        if (m.type === "command") {
          if (m.command === "ready-ui") {
            this.ready = true;
            for (const q of this.queue) view.webview.postMessage(q);
            this.queue = [];
            this.send("context", { context: activeContext() });
            return;
          }
          if (m.command === "library-open")
            await vscode.commands.executeCommand("crackedcode.library");
          if (m.command === "library-reinstall")
            await vscode.env.openExternal(
              vscode.Uri.parse(backend.release.repository + "#install"),
            );
          if (m.command === "library-account") {
            if (backend.hub.hubConnected()) {
              const choice = await vscode.window.showQuickPick(
                ["Replace read token", "Disconnect Hugging Face"],
                { title: "Hugging Face account" },
              );
              if (!choice) return;
              if (choice.startsWith("Disconnect")) {
                await context.secrets.delete("huggingFaceReadToken");
                await context.globalState.update(
                  "hubAccountConnected",
                  undefined,
                );
                backend.hub.setHubToken("");
                return;
              }
            }
            const value = await vscode.window.showInputBox({
              title: "Connect Hugging Face",
              prompt:
                "Paste a read token with access to your model repositories",
              password: true,
              ignoreFocusOut: true,
            });
            if (!value?.trim()) return;
            const verified = await fetch(
              "https://huggingface.co/api/whoami-v2",
              {
                headers: { Authorization: "Bearer " + value.trim() },
                signal: AbortSignal.timeout(15000),
              },
            );
            if (!verified.ok)
              throw Error(
                "Hugging Face could not verify the token (" +
                  verified.status +
                  "). Check the token and retry.",
              );
            await context.secrets.store("huggingFaceReadToken", value.trim());
            await context.globalState.update("hubAccountConnected", true);
            backend.hub.setHubToken(value);
          }
          if (m.command === "library-token-page")
            await vscode.env.openExternal(
              vscode.Uri.parse("https://huggingface.co/settings/tokens"),
            );
          if (m.command === "library-reveal")
            await vscode.commands.executeCommand(
              "revealFileInOS",
              vscode.Uri.file(
                await backend.modelLibrary.downloadedFolder(m.id),
              ),
            );
          if (m.command === "library-delete") {
            const { kind, id, name, size } = m.item || {};
            const choice = await vscode.window.showWarningMessage(
              "Delete " + name + "?",
              {
                modal: true,
                detail:
                  (size > 0
                    ? "This frees " + (size / 1024 ** 3).toFixed(1) + " GB. "
                    : "") + "You can download it again later.",
              },
              "Delete",
            );
            if (choice !== "Delete") return;
            await post("/api/model-library/delete", { kind, id });
            modelChanged.fire();
            provider.send("models-changed");
            this.send("models-changed");
          }
          if (m.command === "library-source") {
            if (!backend.hub.validHubRepo(m.repo))
              throw Error("Invalid model repository");
            await vscode.env.openExternal(
              vscode.Uri.parse("https://huggingface.co/" + m.repo),
            );
          }
          if (m.command === "library-media")
            await vscode.commands.executeCommand("crackedcode.create", {
              kind: m.kind,
            });
          if (m.command === "review") await review(m.id);
          if (m.command === "open-file") {
            const target = await backend.workspace.resolveFile(
              workspace(),
              m.path,
            );
            await vscode.window.showTextDocument(vscode.Uri.file(target));
          }
          if (m.command === "media-native-source") {
            const pack = backend.nativeMedia.nativeCatalog.find(
              (p) => p.id === m.id,
            );
            if (!pack) throw new Error("Unknown media model");
            await vscode.env.openExternal(vscode.Uri.parse(pack.source));
          }
          if (m.command === "media-export") {
            const a = await backend.media.mediaAsset(m.id);
            const target = await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.file(
                path.join(
                  workspace(),
                  "generated-" + a.id.slice(0, 8) + "." + a.ext,
                ),
              ),
              filters: { Media: [a.ext] },
            });
            if (target) await fs.copyFile(a.path, target.fsPath);
          }
          if (m.command === "preview") openPreview(m.payload);
          const mapping = {
            palette: "workbench.action.showCommands",
            "quick-open": "workbench.action.quickOpen",
            "toggle-sidebar": "workbench.action.toggleSidebarVisibility",
            "toggle-agent": "workbench.action.toggleAuxiliaryBar",
            terminal: "workbench.action.terminal.toggleTerminal",
          };
          if (mapping[m.command])
            await vscode.commands.executeCommand(mapping[m.command]);
        }
      } catch (e) {
        if (m.type === "api")
          view.webview.postMessage({
            type: "failure",
            id: m.id,
            error: e.message,
          });
        else vscode.window.showErrorMessage(e.message);
      }
    });
    view.onDidDispose(() => {
      subscription?.controller.abort();
      if (this.view === view) {
        this.view = null;
        this.ready = false;
      }
    });
  }
  send(command, payload = {}) {
    const message = { type: "command", command, ...payload };
    if (this.view && this.ready) this.view.webview.postMessage(message);
    else this.queue.push(message);
  }
  async focus() {
    await vscode.commands.executeCommand("crackedcode.agent.focus");
    this.view?.show(true);
    this.send("focus");
  }
}
let updating = false;
let updateItem;
const runningVersion = () => context.extension.packageJSON.version;
async function sourceInstall() {
  const paths = await import(
    pathToFileURL(
      path.join(context.extensionPath, "source-tools", "source-paths.mjs"),
    ).href
  ).catch(() => null);
  return {
    paths,
    installed: await paths?.readInstalled().catch(() => null),
  };
}
// Keeps an update in view after its notification has been dismissed.
async function refreshUpdateItem() {
  if (!updateItem) return;
  const newer = (version) => {
    try {
      return backend.release.compareVersions(version, runningVersion()) > 0;
    } catch {
      return false;
    }
  };
  const { installed } = await sourceInstall();
  const release = context.globalState.get("availableRelease");
  const wanted = vscode.workspace
    .getConfiguration("crackedcode")
    .get("checkForUpdates", true);
  if (installed && newer(installed.version)) {
    updateItem.text = "$(debug-restart) Restart to update";
    updateItem.tooltip = "crackedcode " + installed.version + " is ready";
    updateItem.command = "crackedcode.restartToUpdate";
    updateItem.show();
  } else if (wanted && newer(release?.version)) {
    updateItem.text = "$(cloud-download) Update available";
    updateItem.tooltip = "crackedcode " + release.version;
    updateItem.command = "crackedcode.showUpdate";
    updateItem.show();
  } else updateItem.hide();
}
async function offerSourceUpdate(release) {
  const { installed } = await sourceInstall();
  const staged =
    installed &&
    backend.release.compareVersions(installed.version, release.version) >= 0;
  const action = staged ? "Restart to update" : "Install and restart";
  const choice = await vscode.window.showInformationMessage(
    "crackedcode " + release.version + " is available.",
    ...(installed ? [action] : []),
    "View release",
  );
  if (choice === "View release") {
    await vscode.env.openExternal(vscode.Uri.parse(release.releasePage));
    return;
  }
  if (choice === action) await updateAndRestart(staged ? null : release);
}
// Builds the release when one is given, then restarts into the installed build.
async function updateAndRestart(release) {
  if (updating) {
    void vscode.window.showInformationMessage(
      "crackedcode is already updating.",
    );
    return;
  }
  updating = true;
  const helper = path.join(
    context.extensionPath,
    "source-tools",
    "source-update.mjs",
  );
  let node;
  const { spawn } = require("node:child_process");
  try {
    const { paths, installed } = await sourceInstall();
    if (!installed)
      throw Error("This copy of crackedcode cannot update itself.");
    node = await paths.usableNode(installed);
    if (release) {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Building crackedcode " + release.version + " from source",
        },
        async () => {
          const child = spawn(
            node,
            [helper, "--install", release.version, release.commit],
            {
              cwd: paths.installRoot(),
              stdio: ["ignore", "pipe", "pipe"],
              windowsHide: true,
            },
          );
          for (const stream of [child.stdout, child.stderr])
            stream.on("data", (data) => output.append(data.toString()));
          await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", (code) =>
              code === 0
                ? resolve()
                : reject(
                    Error(
                      "Source build failed. See the crackedcode Agent output.",
                    ),
                  ),
            );
          });
        },
      );
      await refreshUpdateItem();
    }
    const [downloads, media] = await Promise.all([
      backend.modelLibrary.libraryJobs(),
      backend.nativeMedia.nativeMediaList(),
    ]);
    const busy = [
      ...models.downloads.values(),
      ...downloads,
      ...media.jobs,
    ].some((item) =>
      [
        "downloading",
        "verifying",
        "installing",
        "running",
        "queued",
        "preparing",
        "training",
        "validating",
      ].includes(item.status),
    );
    if (agent.currentRun || busy) {
      void vscode.window.showInformationMessage(
        "The update is ready. Click Restart to update when your current work finishes.",
      );
      return;
    }
    const pid = Number(process.env.VSCODE_PID || process.ppid);
    const profile = paths.profileForStorage(context.globalStorageUri.fsPath);
    const child = spawn(
      node,
      [helper, "--restart", String(pid), profile || ""],
      {
        cwd: paths.installRoot(),
        detached: true,
        stdio: "ignore",
      },
    );
    await new Promise((resolve, reject) =>
      child.once("spawn", resolve).once("error", reject),
    );
    child.unref();
    await vscode.commands.executeCommand("workbench.action.quit");
  } catch (error) {
    output.appendLine(error.message);
    void vscode.window.showErrorMessage(error.message);
  } finally {
    updating = false;
  }
}
async function activate(ctx) {
  context = ctx;
  output = vscode.window.createOutputChannel("crackedcode Agent");
  context.subscriptions.push(output);
  const defaults = JSON.parse(
    await fs.readFile(
      path.join(context.extensionPath, "profile-defaults.json"),
      "utf8",
    ),
  );
  const config = vscode.workspace.getConfiguration();
  // Other defaults are contributed declaratively. Seed only application-scoped settings.
  async function seedAppSettings() {
    for (const key of [
      "telemetry.telemetryLevel",
      "update.mode",
      "extensions.autoCheckUpdates",
      "extensions.autoUpdate",
      "workbench.enableExperiments",
      "workbench.welcomePage.walkthroughs.openOnInstall",
    ]) {
      try {
        if (config.inspect(key)?.globalValue === undefined)
          await config.update(
            key,
            defaults[key],
            vscode.ConfigurationTarget.Global,
          );
      } catch (e) {
        output.appendLine(`Could not apply default ${key}: ${e.message}`);
      }
    }
  }
  const storage =
    context.storageUri?.fsPath ||
    path.join(context.globalStorageUri.fsPath, "no-folder");
  await fs.mkdir(storage, { recursive: true });
  const legacy = path.join(
    os.homedir(),
    "Library/Application Support/crackedcode",
  );
  try {
    await fs.access(path.join(storage, "workspace.json"));
  } catch {
    try {
      if (process.env.CRACKEDCODE_ISOLATED === "1")
        throw new Error("Isolated install");
      const old = JSON.parse(
        await fs.readFile(path.join(legacy, "workspace.json"), "utf8"),
      );
      old.workspace = workspace();
      old.sessions = old.sessions.filter((s) => s.workspace === workspace());
      await fs.writeFile(
        path.join(storage, "workspace.json"),
        JSON.stringify(old),
        { mode: 0o600 },
      );
    } catch {}
  }
  await fs.mkdir(workspace(), { recursive: true });
  process.env.CRACKEDCODE_MEDIA_DIR = path.join(
    context.globalStorageUri.fsPath,
    "media",
  );
  process.env.CRACKEDCODE_DATA_DIR = storage;
  process.env.CRACKEDCODE_CODING_RUNTIME_DIR = path.join(
    context.globalStorageUri.fsPath,
    "coding-runtime",
  );
  process.env.CRACKEDCODE_MODELS_DIR = path.join(
    context.globalStorageUri.fsPath,
    "models",
  );
  process.env.CRACKEDCODE_ASSETS_DIR = path.join(
    context.extensionPath,
    "native-assets",
  );
  process.env.CRACKEDCODE_WORKSPACE = workspace();
  process.env.CRACKEDCODE_PORT = "0";
  const load = (f) =>
    import(pathToFileURL(path.join(context.extensionPath, "server", f)).href);
  const api = await load("index.mjs");
  models = await load("models.mjs");
  tools = await load("tools.mjs");
  agent = await load("agent.mjs");
  backend = { workspace: await load("workspace.mjs") };
  backend.tasks = await load("tasks.mjs");
  backend.media = await load("media.mjs");
  backend.nativeMedia = await load("native-media.mjs");
  backend.mediaRuntime = await load("media-runtime.mjs");
  backend.modelLibrary = await load("model-library.mjs");
  backend.hub = await load("hub-access.mjs");
  const syncHubAccount = async () =>
    backend.hub.setHubToken(await context.secrets.get("huggingFaceReadToken"));
  if (context.globalState.get("hubAccountConnected"))
    await syncHubAccount().catch(() => backend.hub.setHubToken(""));
  context.subscriptions.push(
    context.secrets.onDidChange((e) => {
      if (e.key === "huggingFaceReadToken")
        syncHubAccount().catch(() => backend.hub.setHubToken(""));
    }),
  );
  server = await api.startServer();
  endpoint = "http://127.0.0.1:" + server.address().port;
  token = (await request("/api/bootstrap")).clientToken;
  await post("/api/workspace", { path: workspace() });
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() =>
      post("/api/workspace", { path: workspace() }).catch(() => {}),
    ),
  );
  backend.release = await load("release-check.mjs");
  const releaseChecker = backend.release.createReleaseChecker({
    currentVersion: runningVersion(),
    state: context.globalState,
    enabled: () =>
      vscode.workspace
        .getConfiguration("crackedcode")
        .get("checkForUpdates", true),
    log: (message) => output.appendLine(message),
    notify: async (status, release) => {
      if (status === "available") {
        await context.globalState.update("availableRelease", release);
        await refreshUpdateItem();
        await offerSourceUpdate(release);
      } else {
        const messages = {
          current: "You’re using the latest published crackedcode version.",
          unsupported: "This system has no supported desktop source target.",
          unavailable: "Could not check for updates. Try again later.",
        };
        void vscode.window.showInformationMessage(messages[status]);
      }
    },
  });
  context.subscriptions.push(
    releaseChecker,
    vscode.commands.registerCommand("crackedcode.checkForUpdates", () =>
      releaseChecker.check(true),
    ),
    vscode.commands.registerCommand("crackedcode.restartToUpdate", () =>
      updateAndRestart(null),
    ),
    vscode.commands.registerCommand("crackedcode.showUpdate", async () => {
      const release = context.globalState.get("availableRelease");
      if (release) await offerSourceUpdate(release);
    }),
  );
  // Isolated QA and source-development sessions must not poll the public service.
  if (
    process.env.CRACKEDCODE_ISOLATED !== "1" &&
    context.extensionMode === vscode.ExtensionMode.Production
  ) {
    updateItem = vscode.window.createStatusBarItem(
      "crackedcode.update",
      vscode.StatusBarAlignment.Right,
      1000,
    );
    updateItem.name = "crackedcode update";
    void refreshUpdateItem();
    // A build made from a terminal shows up here too.
    const staged = setInterval(() => void refreshUpdateItem(), 60 * 1000);
    context.subscriptions.push(
      updateItem,
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("crackedcode.checkForUpdates"))
          void refreshUpdateItem();
      }),
    );
    const initial = setTimeout(() => void releaseChecker.check(), 15000);
    const periodic = setInterval(
      () => void releaseChecker.check(),
      60 * 60 * 1000,
    );
    context.subscriptions.push({
      dispose() {
        clearTimeout(initial);
        clearInterval(periodic);
        clearInterval(staged);
      },
    });
  }

  provider = new AgentView();
  const creator = new AgentView("media");
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "crackedcode.create",
      async (options = {}) => {
        if (creator.view) {
          creator.view.reveal(vscode.ViewColumn.Active);
          if (["image", "video"].includes(options.kind))
            creator.send("media-kind", { kind: options.kind });
          return;
        }
        const panel = vscode.window.createWebviewPanel(
          "crackedcode.create",
          "Create",
          vscode.ViewColumn.Active,
          {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [
              vscode.Uri.joinPath(context.extensionUri, "media"),
            ],
          },
        );
        await creator.resolveWebviewView(panel);
        if (["image", "video"].includes(options.kind))
          creator.send("media-kind", { kind: options.kind });
      },
    ),
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      "crackedcode.modelLibrary",
      new AgentView("library"),
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.window.registerWebviewViewProvider("crackedcode.agent", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerTreeDataProvider(
      "crackedcode.history",
      new History(),
    ),
    vscode.window.registerTreeDataProvider(
      "crackedcode.localModels",
      new Library(),
    ),
  );
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      "crackedcode-proposal",
      {
        provideTextDocumentContent: (uri) =>
          tools.proposals.get(uri.path.split("/")[1])?.after || "",
      },
    ),
    vscode.workspace.registerTextDocumentContentProvider(
      "crackedcode-original",
      {
        provideTextDocumentContent: (uri) =>
          tools.proposals.get(uri.path.split("/")[1])?.before || "",
      },
    ),
  );
  const command = (id, fn) =>
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args) => {
        try {
          return await fn(...args);
        } catch (e) {
          vscode.window.showErrorMessage(e.message);
        }
      }),
    );
  command("crackedcode.focus", () => provider.focus());
  command("crackedcode.copySelection", () => provider.send("copy-selection"));
  command("crackedcode.newChat", async () => {
    await provider.focus();
    provider.send("new-chat");
  });
  command("crackedcode.openChat", async (id) => {
    await provider.focus();
    provider.send("open-session", { id });
  });
  command("crackedcode.library", () =>
    vscode.commands.executeCommand("crackedcode.modelLibrary.focus"),
  );
  command("crackedcode.models", async () => {
    await provider.focus();
    provider.send("models");
  });
  command("crackedcode.refreshModels", () => modelChanged.fire());
  command("crackedcode.loadModel", async (id) => {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Loading local model",
      },
      () => post("/api/models/load", { id }),
    );
    modelChanged.fire();
    provider.send("select-model", { id });
  });
  command("crackedcode.stop", () => post("/api/agent/stop"));
  command("crackedcode.history", async () => {
    const b = await request("/api/bootstrap");
    const selected = await vscode.window.showQuickPick(
      b.sessions.map((s) => ({
        label: s.title,
        description: path.basename(s.workspace),
        id: s.id,
      })),
      { placeHolder: "Open chat" },
    );
    if (selected) {
      await provider.focus();
      provider.send("open-session", { id: selected.id });
    }
  });
  command("crackedcode.review", review);
  command("crackedcode.approvals", async () => {
    await provider.focus();
    provider.send("approvals");
  });
  command("crackedcode.renameChat", async (chat) => {
    const title = await vscode.window.showInputBox({
      title: "Rename chat",
      value: chat.title,
      validateInput: (value) => (value.trim() ? null : "Enter a name"),
    });
    if (!title?.trim()) return;
    const renamed = await request("/api/sessions/" + chat.id, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    });
    changed.fire();
    provider.send("session-renamed", { id: chat.id, title: renamed.title });
  });
  command("crackedcode.deleteChat", async (chat) => {
    const choice = await vscode.window.showWarningMessage(
      "Delete “" + chat.title + "”?",
      { modal: true, detail: "This can’t be undone." },
      "Delete",
    );
    if (choice !== "Delete") return;
    await request("/api/sessions/" + chat.id, { method: "DELETE" });
    changed.fire();
    provider.send("session-deleted", { id: chat.id });
  });
  command("crackedcode.addSelection", async () => {
    const ed = vscode.window.activeTextEditor;
    const c = activeContext();
    if (!ed || !c) return;
    const text = ed.document.getText(ed.selection);
    await provider.focus();
    provider.send("selection", {
      path: c.relativePath,
      text: text.slice(0, 18000),
    });
  });
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() =>
      provider.send("context", { context: activeContext() }),
    ),
  );
  if (
    vscode.workspace.getConfiguration("crackedcode").get("autoOpenAgent", true)
  ) {
    setTimeout(async () => {
      try {
        await provider.focus();
      } catch (e) {
        output.appendLine("Could not open agent: " + e.message);
      }
    }, 400);
  }
  void seedAppSettings().catch((e) => output.appendLine(e.message));
  if (
    process.env.CRACKEDCODE_ISOLATED === "1" &&
    /^[a-f0-9-]{36}$/.test(process.env.CRACKEDCODE_SOURCE_PROBE || "")
  ) {
    setImmediate(() =>
      require("./source-probe.cjs")
        .verify(context, vscode, models)
        .catch((e) => output.appendLine(e.message)),
    );
  }
}
async function deactivate() {
  agent?.cancelRun("shutdown");
  await backend?.mediaRuntime?.stopMediaRuntime();
  await backend?.nativeMedia?.stopNativeMedia();
  models?.cancelDownloads();
  backend?.modelLibrary?.libraryPauseAll();
  await models?.stopModel();
  server?.closeAllConnections();
  server?.close();
}
module.exports = { activate, deactivate };
