import { projectContext, indexProject } from "./project.mjs";
import {
  autoApproval,
  commandSettings,
  suggestedPrefix,
  isCompound,
} from "./approvals.mjs";
import { prepareCheckpoint, commitCheckpoint, notifyTask } from "./tasks.mjs";
import fs from "node:fs/promises";
import { documentContent } from "./document-content.mjs";
import { relevantSearchResults } from "./search-results.mjs";
import path from "node:path";
import dns from "node:dns/promises";
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { browserPath, assetStatus } from "./assets.mjs";
import { parseHTML, DOMParser } from "linkedom";
import { dataDir, state } from "./state.mjs";
import {
  readFile,
  resolveFile,
  listFiles,
  searchFiles,
  saveFile,
} from "./workspace.mjs";
export const proposals = new Map(
  (state.sessions || []).flatMap((s) =>
    (s.events || [])
      .filter((e) => e.proposal)
      .map((e) => [e.proposal.id, e.proposal]),
  ),
);
// Loopback, private, link-local, carrier-grade NAT (Tailscale), benchmark,
// multicast, IPv4-mapped/NAT64 and unique-local addresses.
const privateAddress = (address) =>
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.1[89]\.|22[4-9]\.|2[3-5]\d\.|::|64:ff9b:|f[cd]|fe[89ab]|ff)/i.test(
    address,
  );
export async function safeURL(value, { local = false } = {}) {
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw new Error("Only public HTTP(S) URLs are supported");
  const h = u.hostname.replace(/^\[|\]$/g, "");
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(h);
  if (isLocal) {
    if (!local) throw new Error("Local network URL is not allowed here");
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    if (apiPorts.has(port))
      throw new Error("This app's own API is not allowed");
    return u;
  }
  const addresses = await dns.lookup(h, { all: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => privateAddress(address))
  )
    throw new Error("Private network addresses are not allowed");
  return u;
}
// Checks the address the connection actually uses, so a DNS answer that
// changes after safeURL (DNS rebinding) cannot reach a private address.
function publicLookup(hostname, options, callback) {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (
      !addresses.length ||
      addresses.some(({ address }) => privateAddress(address))
    )
      return callback(new Error("Private network addresses are not allowed"));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}
function publicGet(u) {
  return new Promise((resolve, reject) => {
    (u.protocol === "https:" ? https : http)
      .get(
        u,
        {
          lookup: publicLookup,
          headers: { "User-Agent": "crackedcode/0.1 (documentation reader)" },
          signal: AbortSignal.timeout(20000),
        },
        resolve,
      )
      .on("error", reject);
  });
}
export async function fetchDocument(url) {
  const cache = path.join(
    dataDir,
    "docs",
    crypto.createHash("sha256").update(url).digest("hex") + ".json",
  );
  if (state.offline) {
    try {
      return { ...JSON.parse(await fs.readFile(cache, "utf8")), cached: true };
    } catch {
      throw new Error(
        "Web access is off and this page was not saved earlier. Ask the user to turn on Web.",
      );
    }
  }
  let u = await safeURL(url);
  let r;
  for (let n = 0; n < 5; n++) {
    r = await publicGet(u);
    if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
      r.resume();
      u = await safeURL(new URL(r.headers.location, u).href);
      continue;
    }
    break;
  }
  if (!(r.statusCode >= 200 && r.statusCode < 300)) {
    r.resume();
    throw new Error("Document fetch failed: " + r.statusCode);
  }
  let raw = "";
  for await (const b of r) {
    raw += Buffer.from(b).toString();
    if (raw.length > 1500000) throw new Error("Document is too large");
  }
  let text = raw,
    title = u.hostname,
    links = [];
  if ((r.headers["content-type"] || "").includes("html")) {
    ({ text, title, links } = documentContent(raw, u.href));
  }
  const result = {
    url: u.href,
    title,
    text: text.replace(/\s+/g, " ").trim().slice(0, 14000),
    links,
  };
  await fs.mkdir(path.dirname(cache), { recursive: true });
  await fs.writeFile(cache, JSON.stringify(result));
  return result;
}
export async function searchWeb(query) {
  if (state.offline)
    throw new Error("Web access is off. Ask the user to turn on Web.");
  if (typeof query !== "string" || !query.trim() || query.length > 1000)
    throw new Error("Enter a search query under 1,000 characters");
  try {
    const r = await fetch(
      "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query),
      { signal: AbortSignal.timeout(20000) },
    );
    if (!r.ok) throw new Error("Search is unavailable: " + r.status);
    const { document } = parseHTML(await r.text());
    const results = Array.from(document.querySelectorAll(".result"))
      .slice(0, 6)
      .map((e) => {
        const a = e.querySelector(".result__a");
        if (!a) return null;
        let url = a.getAttribute("href");
        try {
          const u = new URL(url, "https://duckduckgo.com");
          url = u.searchParams.get("uddg") || u.href;
        } catch {}
        return {
          title: a.textContent,
          url,
          snippet: e.querySelector(".result__snippet")?.textContent,
        };
      })
      .filter(Boolean);
    const relevant = relevantSearchResults(query, results);
    if (relevant.length) return relevant;
  } catch {
    /* Try the independent public search endpoint below. */
  }
  try {
    const r = await fetch(
      "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query),
      { signal: AbortSignal.timeout(20000) },
    );
    if (!r.ok) throw new Error("Search unavailable");
    const document = new DOMParser().parseFromString(
      await r.text(),
      "text/xml",
    );
    const results = Array.from(document.querySelectorAll("item"))
      .slice(0, 6)
      .map((item) => ({
        title: item.querySelector("title")?.textContent || "",
        url: item.querySelector("link")?.textContent || "",
        snippet: item.querySelector("description")?.textContent || "",
      }))
      .filter((item) => item.title && /^https?:\/\//.test(item.url));
    const relevant = relevantSearchResults(query, results);
    if (relevant.length) return relevant;
  } catch {
    /* Report honest coverage instead of returning fabricated results. */
  }
  throw new Error(
    "Web search providers are unavailable or returned no query-relevant results. Read a known official documentation URL directly; do not treat generic landing pages as evidence or keep repeating query variants.",
  );
}
export async function browsePage(url, emit) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(
    new URL(url).hostname,
  );
  await safeURL(url, { local });
  if (state.offline && !local)
    throw new Error("Web access is off. Ask the user to turn on Web.");
  const { chromium } = await import("playwright");
  let browser;
  try {
    if (!(await assetStatus()).browser)
      throw new Error("Bundled browser is missing. Reinstall crackedcode.");
    browser = await chromium.launch({
      headless: true,
      executablePath: browserPath,
      // WebRTC bypasses request routing; without a proxy this disables it.
      args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      serviceWorkers: "block",
    });
    await context.route("**/*", async (route) => {
      try {
        const u = new URL(route.request().url());
        if (!["http:", "https:"].includes(u.protocol)) {
          await route.continue();
          return;
        }
        if (
          state.offline &&
          !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
        )
          throw new Error("Offline");
        await safeURL(u.href, { local });
        await route.continue();
      } catch {
        await route.abort();
      }
    });
    // Request routing only sees HTTP, so apply the same rules to WebSockets.
    await context.routeWebSocket(/.*/, async (ws) => {
      try {
        const u = new URL(ws.url().replace(/^ws/, "http"));
        if (
          state.offline &&
          !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
        )
          throw new Error("Offline");
        await safeURL(u.href, { local });
        ws.connectToServer();
      } catch {
        await ws.close();
      }
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    if (response && !response.ok())
      throw new Error("Page returned HTTP " + response.status());
    await page.waitForTimeout(500);
    const title = await page.title();
    const text = (await page.locator("body").innerText()).slice(0, 12000);
    const links = await page
      .locator("a[href]")
      .evaluateAll((as) =>
        as
          .slice(0, 30)
          .map((a) => ({ text: a.textContent?.slice(0, 80), url: a.href })),
      );
    const screenshot = await page.screenshot({ type: "jpeg", quality: 65 });
    const image = "data:image/jpeg;base64," + screenshot.toString("base64");
    emit?.({ type: "preview", url: page.url(), title, image });
    return {
      url: page.url(),
      title,
      text,
      links,
      consoleErrors: errors.slice(0, 10),
      image,
    };
  } catch (e) {
    if (e.message.includes("Executable doesn"))
      throw new Error(
        "Browser runtime missing. Run npx playwright install chromium.",
      );
    throw e;
  } finally {
    await browser?.close();
  }
}
export function definitions(
  agent = true,
  offline = false,
  { allowCommands = true } = {},
) {
  const def = (
    name,
    description,
    properties,
    required = Object.keys(properties),
  ) => ({
    type: "function",
    function: {
      name,
      description,
      strict: true,
      parameters: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
    },
  });
  const str = { type: "string" };
  const tools = [
    def(
      "project_context",
      "Find relevant project files, symbols, imports and excerpts in the local index. Rechecks current files and ignore rules.",
      { query: str },
    ),
    def("list_files", "List files in the current workspace.", {}),
    def("read_file", "Read a text file relative to the workspace.", {
      path: str,
    }),
    def("search_files", "Search workspace text files for literal text.", {
      query: str,
    }),
    def(
      "read_document",
      "Read documentation at a URL. Include a #fragment to read a specific section of a long manual. With web access off: returns only previously cached pages.",
      { url: str },
    ),
  ];
  if (!offline)
    tools.push(def("search_web", "Search the public web.", { query: str }));
  tools.push(
    def(
      "browse_page",
      "Open a website in an isolated browser. Returns text, links, errors and a screenshot. With web access off, only localhost is available.",
      { url: str },
    ),
  );
  if (agent)
    tools.push(
      def(
        "update_plan",
        "Save a concise task plan and decisions for restart recovery. Use one line per step; prefix finished steps [x]. This is a note, not verification.",
        { plan: str },
      ),
      def(
        "run_checks",
        "Request approval to run a test, lint or build command. Saves its actual exit status and diagnostics for the test/fix loop. Never assume approval.",
        { command: str },
      ),
      def(
        "propose_file",
        "Propose complete new contents of one workspace file for user review. Does not write until the user applies it.",
        { path: str, content: str },
      ),
      def(
        "propose_file_chunk",
        "Stage one small file fragment. Index starts at 0 and increases by one. Set final true only on the final fragment to request a reviewed proposal. Earlier fragments never write files.",
        {
          path: str,
          index: { type: "integer", minimum: 0 },
          content: { type: "string", maxLength: 2000 },
          final: { type: "boolean" },
        },
      ),
      def(
        "run_command",
        "Request user approval to execute a shell command in the workspace. Never assume approval.",
        { command: str },
      ),
    );
  return allowCommands
    ? tools
    : tools.filter(
        (t) => !["run_command", "run_checks"].includes(t.function.name),
      );
}
export const commandSandboxAvailable = process.platform === "darwin";
// Ports of this app's own API. Agent commands and pages must never reach it.
const apiPorts = new Set([4387]);
export function protectApiPort(port) {
  if (Number.isInteger(port)) apiPorts.add(port);
}
const sandboxRegex = (value) => {
  if (/["\n]/.test(value)) throw Error("Unsupported workspace path");
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};
export async function commandRun(
  workspace,
  command,
  signal,
  emit,
  { timeoutMs = 60000 } = {},
) {
  if (!commandSandboxAvailable)
    throw Error(
      "Agent shell commands require the macOS command sandbox. Run project commands in the editor terminal on this platform.",
    );
  if (typeof command !== "string" || command.length > 3000)
    throw new Error("Invalid command");
  const cache = path.join(dataDir, "command-cache");
  await fs.mkdir(cache, { recursive: true });
  const profile = path.join(cache, crypto.randomUUID() + ".sb");
  const offline = state.offline;
  const parents = new Set();
  for (const directory of [workspace, cache]) {
    let parent = path.dirname(directory);
    while (parent !== path.dirname(parent)) {
      parents.add(parent);
      parent = path.dirname(parent);
    }
  }
  const metadata = [...parents]
    .map((p) => `(literal ${JSON.stringify(p)})`)
    .join(" ");
  const deny = [
    ".env",
    ".env.local",
    ".env.production",
    ".ssh",
    ".aws",
    ".gnupg",
    ".npmrc",
  ]
    .map(
      (p) =>
        `(deny file-read* (subpath ${JSON.stringify(path.join(workspace, p))}))`,
    )
    .join("\n");
  const root = sandboxRegex(workspace);
  const at = (p) => JSON.stringify(path.join(workspace, p));
  await fs.writeFile(
    profile,
    [
      "(version 1)",
      "(allow default)",
      '(deny file-read* (subpath "/Users"))',
      `(allow file-read* (subpath ${JSON.stringify(workspace)}) (subpath ${JSON.stringify(cache)}))`,
      `(allow file-read-metadata ${metadata})`,
      deny,
      "(deny file-write*)",
      `(allow file-write* (subpath ${JSON.stringify(workspace)}) (subpath ${JSON.stringify(cache)}) (literal "/dev/null"))`,
      // Git hooks, Git config and editor tasks run later outside the sandbox.
      `(deny file-write* (subpath ${at(".git/hooks")}) (literal ${at(".git/config")}) (literal ${at(".vscode/tasks.json")}))`,
      // Opening apps or URLs, or scripting other apps, would leave the sandbox.
      "(deny appleevent-send)",
      '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name-prefix "com.apple.lsd."))',
      ...(offline
        ? [
            "(deny network*)",
            '(allow network* (local ip "localhost:*"))',
            '(deny mach-lookup (global-name "com.apple.dnssd.service"))',
          ]
        : []),
      ...[...apiPorts].map(
        (port) => `(deny network-outbound (remote ip "localhost:${port}"))`,
      ),
      // Rule order matters to the sandbox: keep these regex rules last.
      `(deny file-read* (regex #"^${root}/(.*/)?\\.env(\\.[^/]*)?$" #"^${root}/.*\\.(pem|key|p12|pfx)$" #"^${root}/(.*/)?(credentials|service-account)[^/]*\\.json$"))`,
      "",
    ].join("\n"),
  );
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const p = spawn(
      "/usr/bin/sandbox-exec",
      ["-f", profile, "/bin/zsh", "-f", "-c", command],
      {
        cwd: workspace,
        env: {
          PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: cache,
          TMPDIR: cache + "/",
          CI: "1",
        },
        detached: true,
      },
    );
    let output = "",
      timedOut = false;
    const kill = () => {
      try {
        process.kill(-p.pid, "SIGTERM");
        const hardStop = setTimeout(() => {
          try {
            process.kill(-p.pid, "SIGKILL");
          } catch {}
        }, 2000);
        hardStop.unref();
      } catch {}
    };
    signal.addEventListener("abort", kill, { once: true });
    const timer = setTimeout(
      () => {
        timedOut = true;
        kill();
      },
      Math.min(600000, Math.max(1000, timeoutMs)),
    );
    for (const stream of [p.stdout, p.stderr])
      stream.on("data", (b) => {
        const text = b.toString();
        output = (output + text).slice(-20000);
        emit({ type: "terminal", text });
      });
    p.on("error", (e) => {
      output += e.message;
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      // Background children must not outlive the approved command.
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {}
      signal.removeEventListener("abort", kill);
      fs.unlink(profile).catch(() => {});
      resolve({
        exitCode: code,
        output: output || "(no output)",
        timedOut,
        cancelled: signal.aborted,
        ...(offline && code !== 0
          ? {
              note: "Web access is off, so this command had no internet. If it needed a download, ask the user to turn on Web.",
            }
          : {}),
      });
    });
  });
}
async function proposalBaseline(root, filePath) {
  await resolveFile(root, filePath, { create: true, agent: true });
  try {
    const old = await readFile(root, filePath, true);
    return { before: old.content, expectedHash: old.hash };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return { before: null, expectedHash: null };
  }
}
async function proposeReviewed(
  filePath,
  content,
  { before, expectedHash },
  run,
  emit,
) {
  if (typeof content !== "string" || content.length > 100000)
    throw new Error("Proposal is too large");
  const proposal = {
    id: crypto.randomUUID(),
    sessionId: run.sessionId,
    taskId: run.task?.id,
    workspace: run.workspace,
    path: filePath,
    before,
    after: content,
    expectedHash,
    status: "pending",
  };
  proposals.set(proposal.id, proposal);
  emit({ type: "proposal", proposal });
  if (run.review) {
    emit({ type: "status", text: "Review required" });
    const decision = await run.review(proposal.id);
    if (decision === "expired") {
      proposal.status = "expired";
      emit({ type: "proposal", proposal });
      throw new DOMException("Stopped", "AbortError");
    }
    return {
      proposalId: proposal.id,
      status:
        decision === "applied"
          ? "File change applied"
          : "User rejected the proposal. Do not repeat it without a new instruction.",
    };
  }
  return {
    proposalId: proposal.id,
    status: "Awaiting user review; file has NOT been changed",
  };
}
// Resolves to how the command was approved, or null when declined.
async function approveCommand(run, emit, command, extra = {}) {
  if (typeof command !== "string" || !command.trim())
    throw Error("Invalid command");
  const auto = autoApproval(run.workspace, command);
  if (auto) return auto;
  const approvalId = crypto.randomUUID();
  emit({
    type: "approval",
    id: approvalId,
    command,
    ...extra,
    prefix: suggestedPrefix(command, commandSettings(run.workspace).denylist),
    compound: isCompound(command),
  });
  return (await run.approve(approvalId, command)) ? "User" : null;
}
export async function executeTool(name, args, run, emit) {
  const root = run.workspace;
  switch (name) {
    case "project_context":
      return await projectContext(root, args.query);
    case "update_plan":
      if (!run.task) throw Error("No active task");
      if (typeof args.plan !== "string" || args.plan.length > 4000)
        throw Error("Keep the plan under 4000 characters");
      run.task.plan = args.plan.split("\n").filter(Boolean).slice(0, 20);
      notifyTask(run);
      return { saved: true, plan: run.task.plan };
    case "run_checks": {
      if (!run.task) throw Error("No active task");
      const check = {
        id: crypto.randomUUID(),
        command: args.command,
        status: "pending",
        createdAt: Date.now(),
      };
      run.task.checks.push(check);
      notifyTask(run);
      const approvedBy = await approveCommand(run, emit, args.command, {
        verification: true,
      });
      if (!approvedBy) {
        check.status = run.abort.signal.aborted ? "interrupted" : "declined";
        notifyTask(run);
        return {
          declined: true,
          status:
            "User declined this check. Do not repeat without a new instruction.",
        };
      }
      check.status = "running";
      notifyTask(run);
      const before = (await indexProject(root)).digest;
      const result = await commandRun(
        root,
        args.command,
        run.abort.signal,
        emit,
        { timeoutMs: 180000 },
      );
      Object.assign(check, result, {
        approvedBy,
        status: result.cancelled
          ? "interrupted"
          : result.timedOut
            ? "timed-out"
            : result.exitCode === 0
              ? "passed"
              : "failed",
        completedAt: Date.now(),
        projectDigest: (await indexProject(root)).digest,
      });
      check.stale = before !== check.projectDigest;
      notifyTask(run);
      return {
        ...result,
        output: result.output.slice(-12000),
        checkId: check.id,
        status: check.status,
        approvedBy,
        stale: check.stale,
      };
    }
    case "list_files":
      return await listFiles(root);
    case "read_file": {
      const f = await readFile(root, args.path, true);
      return {
        path: args.path,
        hash: f.hash,
        content: f.content.slice(0, 14000),
        truncated: f.content.length > 14000,
      };
    }
    case "search_files":
      return await searchFiles(root, args.query);
    case "read_document":
      return await fetchDocument(args.url);
    case "search_web":
      return await searchWeb(args.query);
    case "browse_page":
      return await browsePage(args.url, emit);
    case "propose_file": {
      const baseline = await proposalBaseline(root, args.path);
      return await proposeReviewed(
        args.path,
        args.content,
        baseline,
        run,
        emit,
      );
    }
    case "propose_file_chunk": {
      if (
        !Number.isInteger(args.index) ||
        args.index < 0 ||
        typeof args.final !== "boolean" ||
        typeof args.content !== "string" ||
        args.content.length > 2000
      )
        throw new Error(
          "Use consecutive indexes and at most 2000 characters per draft chunk",
        );
      run.drafts ||= new Map();
      let draft = run.drafts.get(args.path);
      if (!draft) {
        if (args.index !== 0) throw new Error("Start the new draft at index 0");
        draft = {
          nextIndex: 0,
          content: "",
          baseline: await proposalBaseline(root, args.path),
        };
      }
      if (args.index !== draft.nextIndex)
        throw new Error(
          `Expected draft index ${draft.nextIndex}; do not repeat accepted chunks`,
        );
      if (draft.content.length + args.content.length > 100000)
        throw new Error(
          "File draft exceeds 100,000 characters. Split it into smaller files.",
        );
      draft.content += args.content;
      draft.nextIndex++;
      run.drafts.set(args.path, draft);
      if (!args.final)
        return {
          path: args.path,
          nextIndex: draft.nextIndex,
          characters: draft.content.length,
          tail: draft.content.slice(-160),
          status:
            "Draft only; file unchanged. Continue with the next chunk and set final true only at the end.",
        };
      run.drafts.delete(args.path);
      return await proposeReviewed(
        args.path,
        draft.content,
        draft.baseline,
        run,
        emit,
      );
    }
    case "run_command": {
      const approvedBy = await approveCommand(run, emit, args.command);
      if (!approvedBy)
        return { declined: true, status: "User declined command" };
      return {
        ...(await commandRun(root, args.command, run.abort.signal, emit)),
        approvedBy,
      };
    }
    default:
      throw new Error("Unknown tool");
  }
}
export async function applyProposal(id, accept) {
  const p = proposals.get(id);
  if (!p || p.status !== "pending")
    throw new Error("Proposal is no longer available");
  if (accept) {
    await resolveFile(p.workspace, p.path, { create: true, agent: true });
    if (p.taskId) await prepareCheckpoint(p.taskId, p);
    await saveFile(p.workspace, p.path, p.after, p.expectedHash);
    if (p.taskId) await commitCheckpoint(p.taskId, p);
  }
  p.status = accept ? "applied" : "rejected";
  return p;
}
