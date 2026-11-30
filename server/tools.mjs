import { projectContext, indexProject } from "./project.mjs";
import { prepareCheckpoint, commitCheckpoint, notifyTask } from "./tasks.mjs";
import fs from "node:fs/promises";
import { documentContent } from "./document-content.mjs";
import { relevantSearchResults } from "./search-results.mjs";
import path from "node:path";
import dns from "node:dns/promises";
import net from "node:net";
import { networkMode, privatePorts, webFetch } from "./network.mjs";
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
const PRIVATE_ADDRESS =
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.|::|f[cd]|fe[89ab])/i;
export async function safeURL(value, { local = false } = {}) {
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw new Error("Only public HTTP(S) URLs are supported");
  const h = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(h);
  if (isLocal) {
    if (!local) throw new Error("Local network URL is not allowed here");
    return u;
  }
  if (/\.(localhost|local|internal|home\.arpa)$/.test(h) || !h.includes("."))
    throw new Error("Private network addresses are not allowed");
  if (networkMode() === "private") {
    // Names resolve at the Tor exit; resolving here would leak them.
    if (net.isIP(h) && PRIVATE_ADDRESS.test(h))
      throw new Error("Private network addresses are not allowed");
    return u;
  }
  if (h.endsWith(".onion"))
    throw new Error("Onion addresses need Private network mode");
  const addresses = await dns.lookup(h, { all: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => PRIVATE_ADDRESS.test(address))
  )
    throw new Error("Private network addresses are not allowed");
  return u;
}
export async function fetchDocument(url, { isolation, signal } = {}) {
  const cache = path.join(
    dataDir,
    "docs",
    crypto.createHash("sha256").update(url).digest("hex") + ".json",
  );
  if (state.offline) {
    try {
      return { ...JSON.parse(await fs.readFile(cache, "utf8")), cached: true };
    } catch {
      throw new Error("Document is not cached for offline use");
    }
  }
  let u = await safeURL(url);
  let r;
  for (let n = 0; n < 5; n++) {
    r = await webFetch(u.href, {
      isolation,
      signal: timeoutSignal(signal, 45000),
    });
    if (r.status >= 300 && r.status < 400) {
      u = await safeURL(new URL(r.headers.get("location"), u).href);
      continue;
    }
    break;
  }
  if (!r?.ok) throw new Error("Document fetch failed: " + r?.status);
  let raw = "";
  for await (const b of r.body) {
    raw += Buffer.from(b).toString();
    if (raw.length > 1500000) throw new Error("Document is too large");
  }
  let text = raw,
    title = u.hostname,
    links = [];
  if ((r.headers.get("content-type") || "").includes("html")) {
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
const timeoutSignal = (signal, ms) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
// DuckDuckGo's onion service; the clearnet HTML endpoint is the Tor-only fallback.
const duckDuckGoOnionHost =
  "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion";
export const duckDuckGoPrivateEndpoints = [
  `https://html.${duckDuckGoOnionHost}/html/`,
  `https://${duckDuckGoOnionHost}/html/`,
  "https://html.duckduckgo.com/html/",
];
function duckDuckGoResults(html) {
  const { document } = parseHTML(html);
  return Array.from(document.querySelectorAll(".result"))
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
}
const noResults = () =>
  new Error(
    "Web search providers are unavailable or returned no query-relevant results. Read a known official documentation URL directly; do not treat generic landing pages as evidence or keep repeating query variants.",
  );
export async function searchWeb(query, { isolation, signal } = {}) {
  if (state.offline) throw new Error("Web search is disabled in offline mode");
  if (typeof query !== "string" || !query.trim() || query.length > 1000)
    throw new Error("Enter a search query under 1,000 characters");
  if (networkMode() === "private") {
    // DuckDuckGo only, over Tor only. Errors surface; nothing goes direct.
    let failure;
    for (const endpoint of duckDuckGoPrivateEndpoints) {
      try {
        const r = await webFetch(endpoint + "?q=" + encodeURIComponent(query), {
          isolation,
          signal: timeoutSignal(signal, 60000),
        });
        if (!r.ok) throw new Error("Search is unavailable: " + r.status);
        const relevant = relevantSearchResults(
          query,
          duckDuckGoResults(await r.text()),
        );
        if (relevant.length) return relevant;
        failure = noResults();
      } catch (e) {
        if (signal?.aborted) throw e;
        if (/Private web|Tor is not installed|Tor stopped|Tor did not start/.test(e.message))
          throw e;
        failure = e;
      }
    }
    throw failure?.message?.startsWith("Web search providers")
      ? failure
      : new Error("Private search failed: " + failure.message);
  }
  try {
    const r = await webFetch(
      "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query),
      { signal: timeoutSignal(signal, 20000) },
    );
    if (!r.ok) throw new Error("Search is unavailable: " + r.status);
    const relevant = relevantSearchResults(
      query,
      duckDuckGoResults(await r.text()),
    );
    if (relevant.length) return relevant;
  } catch {
    /* Try the independent public search endpoint below. */
  }
  try {
    const r = await webFetch(
      "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query),
      { signal: timeoutSignal(signal, 20000) },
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
  throw noResults();
}
// A plain desktop Chrome identity: no HeadlessChrome token, automation flag,
// local time zone or window size that differs from run to run.
export const browserIdentity = (major) => ({
  userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
  viewport: { width: 1440, height: 900 },
  screen: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
});
export function browserLaunchOptions({ proxyPort } = {}) {
  const args = [
    "--disable-blink-features=AutomationControlled",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--lang=en-US",
  ];
  if (proxyPort)
    // Nothing resolves on this device; the proxy receives host names.
    args.push(
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      "--disable-quic",
    );
  return {
    headless: true,
    executablePath: browserPath,
    args,
    ...(proxyPort
      ? { proxy: { server: "socks5://127.0.0.1:" + proxyPort } }
      : {}),
  };
}
export async function browsePage(url, emit, { signal } = {}) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(
    new URL(url).hostname,
  );
  await safeURL(url, { local });
  if (state.offline && !local)
    throw new Error("External browsing is disabled in offline mode");
  // Local pages never touch the network; everything else in Private mode goes
  // through Tor or fails.
  const privateWeb = networkMode() === "private";
  const proxyPort =
    privateWeb && !local ? (await privatePorts({ signal })).browser : null;
  const localOnly = state.offline || (privateWeb && local);
  const { chromium } = await import("playwright");
  let browser;
  try {
    if (!(await assetStatus()).browser)
      throw new Error("Bundled browser is missing. Reinstall crackedcode.");
    browser = await chromium.launch(browserLaunchOptions({ proxyPort }));
    const context = await browser.newContext({
      ...browserIdentity(browser.version().split(".")[0]),
      serviceWorkers: "block",
    });
    await context.route("**/*", async (route) => {
      try {
        const u = new URL(route.request().url());
        if (!["http:", "https:"].includes(u.protocol)) {
          await route.continue();
          return;
        }
        const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(
          u.hostname,
        );
        if (localOnly && !isLocal) throw new Error("Offline");
        // A proxied page must not reach this device's own services.
        if (proxyPort && isLocal) throw new Error("Local");
        await safeURL(u.href, { local });
        await route.continue();
      } catch {
        await route.abort();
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
      "Read documentation at a URL. Include a #fragment to read a specific section of a long manual. Offline: returns only previously cached pages.",
      { url: str },
    ),
  ];
  if (!offline)
    tools.push(def("search_web", "Search the public web.", { query: str }));
  tools.push(
    def(
      "browse_page",
      "Open a website in an isolated browser. Returns text, links, errors and a screenshot. In offline mode only localhost is available.",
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
export async function commandRun(
  workspace,
  command,
  signal,
  emit,
  { timeoutMs = 60000 } = {},
) {
  if (!commandSandboxAvailable) throw Error("Agent shell commands require the macOS command sandbox. Run project commands in the editor terminal on this platform.");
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
  await fs.writeFile(
    profile,
    `(version 1)\n(allow default)\n(deny file-read* (subpath "/Users"))\n(allow file-read* (subpath ${JSON.stringify(workspace)}) (subpath ${JSON.stringify(cache)}))\n(allow file-read-metadata ${metadata})\n${deny}\n(deny file-write*)\n(allow file-write* (subpath ${JSON.stringify(workspace)}) (subpath ${JSON.stringify(cache)}) (literal "/dev/null"))\n${offline ? '(deny network*)\n(allow network* (local ip "localhost:*"))' : ""}\n`,
  );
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
      signal.removeEventListener("abort", kill);
      fs.unlink(profile).catch(() => {});
      resolve({
        exitCode: code,
        output: output || "(no output)",
        timedOut,
        cancelled: signal.aborted,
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
      const approvalId = crypto.randomUUID();
      emit({
        type: "approval",
        id: approvalId,
        command: args.command,
        verification: true,
      });
      if (!(await run.approve(approvalId))) {
        check.status = run.abort.signal.aborted ? "interrupted" : "declined";
        notifyTask(run);
        return {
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
    case "search_web":
    case "browse_page": {
      const request = name === "search_web" ? args.query : args.url;
      if (typeof request !== "string" || !request.trim())
        throw new Error(name === "search_web" ? "Enter a search query" : "Enter a URL");
      const external =
        name !== "browse_page" ||
        !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(request);
      if (state.approveWeb && external && !state.offline) {
        const approvalId = crypto.randomUUID();
        emit({
          type: "approval",
          id: approvalId,
          web: name === "search_web" ? "search" : "page",
          network: networkMode(),
          command: request,
        });
        if (!(await run.approve(approvalId)))
          return {
            status:
              "User declined this web request. Do not retry it or a variant without a new instruction.",
          };
      }
      const options = { isolation: run.id, signal: run.abort?.signal };
      if (name === "read_document") return await fetchDocument(args.url, options);
      if (name === "search_web") return await searchWeb(args.query, options);
      return await browsePage(args.url, emit, options);
    }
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
      const approvalId = crypto.randomUUID();
      emit({ type: "approval", id: approvalId, command: args.command });
      const approved = await run.approve(approvalId);
      if (!approved) return { status: "User declined command" };
      return await commandRun(root, args.command, run.abort.signal, emit);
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
