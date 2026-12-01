// Local lexical/symbol index. Source remains on disk; every retrieval rechecks exclusions.
import fs from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";
import ignore from "ignore";
import { dataDir } from "./state.mjs";
import { readFile, hash, ignored, sensitive } from "./workspace.mjs";
const textFile =
  /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|sql|json|toml|ya?ml|md|txt|html|css|vue|svelte)$/i;
// Generated or cache folders that are rarely committed but often missing from .gitignore.
const generated = new Set([
  "coverage",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".svelte-kit",
  ".nuxt",
  ".output",
  ".gradle",
  ".build",
  "Pods",
  "DerivedData",
  ".expo",
  ".pnpm-store",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  "bower_components",
]);
const markers =
  /^(?:package\.json|pyproject\.toml|setup\.py|requirements\.txt|Cargo\.toml|go\.mod|Gemfile|pom\.xml|build\.gradle(?:\.kts)?|Package\.swift|composer\.json|deno\.jsonc?|pubspec\.yaml|CMakeLists\.txt|Makefile|.+\.xcodeproj|.+\.sln)$/;
export const LIMITS = {
  files: 6000,
  visits: 40000,
  bytes: 32 * 1024 ** 2,
  depth: 12,
  fileSize: 256 * 1024,
};
const pending = new Map();
const memory = new Map();
const watchers = new Map();
const read = (file, fallback) =>
  fs
    .readFile(file, "utf8")
    .then(JSON.parse)
    .catch(() => fallback);
async function write(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + process.pid + ".tmp";
  await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temp, file);
}
export function extractSymbols(content) {
  const symbols = [],
    imports = [];
  for (const [i, line] of content.split("\n").entries()) {
    const match = line.match(
      /^\s*(?:export\s+(?:default\s+)?)?(?:(?:async|pub|public|private|static|final|abstract)\s+)*(?:function\s+|class\s+|interface\s+|type\s+|(?:const|let|var)\s+|(?:async\s+)?def\s+|(?:fn|func|struct|enum|trait)\s+)([\w$]+)/,
    );
    if (match && symbols.length < 100)
      symbols.push({ name: match[1], line: i + 1 });
    const source = line.match(
      /\bfrom\s+["']([^"']+)["']|\b(?:import|require)\s*\(?["']([^"']+)["']|^\s*from\s+([\w.]+)\s+import|^\s*import\s+([\w.]+)/,
    );
    if (source && imports.length < 80)
      imports.push(source.slice(1).find(Boolean));
  }
  return { symbols, imports };
}
async function entriesOf(abs) {
  try {
    return (await fs.readdir(abs, { withFileTypes: true }))
      .filter(
        (e) =>
          !ignored.has(e.name) &&
          !generated.has(e.name) &&
          !e.isSymbolicLink() &&
          !sensitive.test(e.name),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
// Classifies a folder's .git: a repository, a linked worktree of another
// repository (skipped), or a submodule (indexed with its parent).
export async function gitInfo(abs) {
  const dotgit = path.join(abs, ".git");
  const stat = await fs.lstat(dotgit).catch(() => null);
  if (!stat) return null;
  if (stat.isFile()) {
    const text = await fs.readFile(dotgit, "utf8").catch(() => "");
    const target = text.match(/^gitdir:\s*(.+)$/m)?.[1]?.trim() || "";
    return /[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(target)
      ? { kind: "worktree" }
      : { kind: "submodule" };
  }
  if (!stat.isDirectory()) return null;
  const read = (name) =>
    fs.readFile(path.join(dotgit, name), "utf8").catch(() => "");
  let head = (await read("HEAD")).trim();
  const ref = head.match(/^ref:\s*(.+)$/)?.[1];
  if (ref)
    head =
      (await read(ref)).trim() ||
      (await read("packed-refs"))
        .split("\n")
        .find((l) => l.endsWith(" " + ref))
        ?.split(" ")[0] ||
      "";
  const origin = (await read("config")).match(
    /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/,
  )?.[1];
  return { kind: "repo", head, origin, exclude: await read("info/exclude") };
}
async function projectKind(abs) {
  const git = await gitInfo(abs);
  if (git?.kind === "worktree") return { skip: "git worktree" };
  if (git?.kind === "repo") return { kind: "git", git };
  if ((await entriesOf(abs)).some((e) => markers.test(e.name)))
    return { kind: "package" };
  return null;
}
// Top-level projects of a parent folder (such as ~/code), including one
// level of grouping folders. A folder that is itself a project has none.
async function discoverProjects(root, rules) {
  if (await projectKind(root)) return { projects: [], skipped: [] };
  const projects = [],
    skipped = [];
  const visit = async (rel, depth) => {
    for (const e of await entriesOf(path.join(root, rel))) {
      if (!e.isDirectory()) continue;
      const child = path.posix.join(rel, e.name);
      if (excludedBy(rules, child + "/")) continue;
      const found = await projectKind(path.join(root, child));
      if (found?.skip) skipped.push({ path: child, reason: found.skip });
      else if (found) projects.push({ name: e.name, path: child, ...found });
      else if (depth === 0) await visit(child, 1);
    }
  };
  await visit("", 0);
  return { projects, skipped };
}
function excludedBy(chain, candidate) {
  let excluded = false;
  for (const r of chain) {
    const d = r.matcher.test(
      r.dir ? candidate.slice(r.dir.length + 1) : candidate,
    );
    if (d.ignored) excluded = true;
    else if (d.unignored) excluded = false;
  }
  return excluded;
}
async function rulesFor(root, dir, extra = "") {
  const matcher = ignore();
  if (extra) matcher.add(extra);
  for (const name of [".gitignore", ".crackedcodeignore"])
    matcher.add(
      await fs.readFile(path.join(root, dir, name), "utf8").catch(() => ""),
    );
  return { dir, matcher };
}
const duplicateKey = (git) =>
  git?.origin && git.head ? git.origin + "@" + git.head : null;
export async function indexProject(workspace) {
  const root = await fs.realpath(workspace);
  if (pending.has(root)) return pending.get(root);
  const generation = watchers.get(root)?.generation ?? 0;
  const operation = (async () => {
    const file = path.join(dataDir, "project-index", hash(root) + ".json"),
      old = memory.get(root)?.index || (await read(file, { entries: {} })),
      entries = {},
      skipped = [],
      seen = new Map(),
      total = { visits: 0, bytes: 0 };
    let limited = false,
      changed = 0;
    const rootGit = await gitInfo(root);
    if (duplicateKey(rootGit)) seen.set(duplicateKey(rootGit), "");
    const rootRules = [await rulesFor(root, "", rootGit?.exclude)];
    const found = await discoverProjects(root, rootRules);
    skipped.push(...found.skipped);
    const projects = [];
    for (const p of found.projects) {
      const key = duplicateKey(p.git);
      if (key && seen.has(key)) {
        skipped.push({ path: p.path, reason: "duplicate clone" });
        projects.push({
          name: p.name,
          path: p.path,
          duplicateOf: seen.get(key),
        });
        continue;
      }
      if (key) seen.set(key, p.path);
      projects.push({ name: p.name, path: p.path, kind: p.kind, files: 0 });
    }
    async function walk(dir, chain, depth, budget, skip) {
      if (depth > LIMITS.depth) {
        budget.limited = true;
        return;
      }
      for (const e of await entriesOf(path.join(root, dir))) {
        const rel = path.posix.join(dir, e.name);
        if (skip.has(rel)) continue;
        if (
          ++total.visits > LIMITS.visits ||
          ++budget.visits > budget.maxVisits ||
          budget.files >= budget.maxFiles ||
          budget.bytes > budget.maxBytes
        ) {
          budget.limited = true;
          return;
        }
        if (excludedBy(chain, rel + (e.isDirectory() ? "/" : ""))) continue;
        if (e.isDirectory()) {
          const git = await gitInfo(path.join(root, rel));
          if (git?.kind === "worktree") {
            skipped.push({ path: rel, reason: "git worktree" });
            continue;
          }
          let next = chain;
          if (git?.kind === "repo") {
            const key = duplicateKey(git);
            if (key && seen.has(key)) {
              skipped.push({ path: rel, reason: "duplicate clone" });
              continue;
            }
            if (key) seen.set(key, rel);
            // A nested repository follows only its own ignore rules.
            next = [await rulesFor(root, rel, git.exclude)];
          } else next = [...chain, await rulesFor(root, rel)];
          await walk(rel, next, depth + 1, budget, skip);
          continue;
        }
        if (!e.isFile() || !textFile.test(e.name)) continue;
        try {
          const stat = await fs.stat(path.join(root, rel));
          if (stat.size > LIMITS.fileSize) continue;
          budget.bytes += stat.size;
          const cached = old.entries?.[rel];
          if (
            cached &&
            cached.mtime === stat.mtimeMs &&
            cached.ctime === stat.ctimeMs &&
            cached.size === stat.size
          )
            entries[rel] = cached;
          else {
            const f = await readFile(root, rel, true);
            entries[rel] = {
              hash: f.hash,
              size: stat.size,
              mtime: stat.mtimeMs,
              ctime: stat.ctimeMs,
              ...extractSymbols(f.content),
            };
            changed++;
          }
          budget.files++;
        } catch {}
      }
    }
    // Each project gets a fair share of what is left, so one large repository
    // cannot use the whole budget of a parent folder.
    const active = projects.filter((p) => !p.duplicateOf);
    let left = {
      files: LIMITS.files,
      visits: LIMITS.visits,
      bytes: LIMITS.bytes,
    };
    const share = (n) => ({
      maxFiles: Math.max(1, Math.floor(left.files / n)),
      maxVisits: Math.max(1, Math.floor(left.visits / n)),
      maxBytes: Math.max(1, Math.floor(left.bytes / n)),
      files: 0,
      visits: 0,
      bytes: 0,
      limited: false,
    });
    for (const [i, p] of active.entries()) {
      const budget = share(active.length - i + 1);
      const git = found.projects.find((f) => f.path === p.path)?.git;
      const chain = git
        ? [await rulesFor(root, p.path, git.exclude)]
        : [...rootRules, await rulesFor(root, p.path)];
      await walk(p.path, chain, 1, budget, new Set());
      p.files = budget.files;
      if (budget.limited) p.limited = limited = true;
      left = {
        files: left.files - budget.files,
        visits: left.visits - budget.visits,
        bytes: left.bytes - budget.bytes,
      };
    }
    const rest = share(1);
    await walk(
      "",
      rootRules,
      0,
      rest,
      new Set([...projects, ...found.skipped].map((p) => p.path)),
    );
    if (rest.limited) limited = true;
    const digest = hash(
        JSON.stringify(Object.entries(entries).map(([p, v]) => [p, v.hash])),
      ),
      index = {
        root,
        entries,
        digest,
        limited,
        projects,
        skipped: skipped.slice(0, 50),
        files: Object.keys(entries).length,
        changed,
        indexedAt: Date.now(),
      };
    await write(file, index);
    memory.set(root, { index, generation });
    return index;
  })();
  pending.set(root, operation);
  try {
    return await operation;
  } finally {
    pending.delete(root);
  }
}
// Returns the last index while nothing under the workspace has changed.
// Folders without a watcher refresh after a short interval.
export async function currentIndex(workspace) {
  const root = await fs.realpath(workspace);
  if (pending.has(root)) return pending.get(root);
  const cached = memory.get(root),
    watcher = watchers.get(root);
  if (
    cached &&
    (watcher
      ? cached.generation === watcher.generation
      : Date.now() - cached.index.indexedAt < 15000)
  )
    return cached.index;
  return indexProject(root);
}
const quiet =
  /(^|[\\/])(?:\.git|node_modules|\.tmp|\.data|dist|release|\.venv|venv|__pycache__|\.next|\.DS_Store|coverage|\.turbo|\.cache)([\\/]|$)/;
// Starts indexing a newly opened workspace in the background and keeps it
// current from file system events.
export async function warmWorkspace(workspace) {
  const root = await fs.realpath(workspace);
  if (!watchers.has(root) && ["darwin", "win32"].includes(process.platform)) {
    const data = path.relative(root, dataDir);
    const entry = { generation: 0, timer: null, watcher: null };
    try {
      entry.watcher = watch(root, { recursive: true }, (_, name) => {
        name = String(name || "");
        if (
          quiet.test(name) ||
          (data && !data.startsWith("..") && name.startsWith(data))
        )
          return;
        entry.generation++;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(
          () => indexProject(root).catch(() => {}),
          2000,
        );
        entry.timer.unref?.();
      });
      entry.watcher.unref?.();
      entry.watcher.on("error", () => stopWatching(root));
      watchers.set(root, entry);
      for (const other of [...watchers.keys()].slice(0, -3))
        stopWatching(other);
    } catch {}
  }
  return currentIndex(root);
}
export function stopWatching(root) {
  const entry = watchers.get(root);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.watcher?.close();
  watchers.delete(root);
}
const squash = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
// Matches a project named in a request, such as "pokeshop" or "poke shop".
export function resolveProject(projects = [], query = "") {
  const words = new Set(query.toLowerCase().match(/[\w.-]+/g) || []),
    joined = squash(query);
  let best = null,
    bestScore = 0;
  for (const p of projects) {
    const name = squash(p.name);
    if (name.length < 3) continue;
    const score =
      words.has(p.name.toLowerCase()) || words.has(p.path.toLowerCase())
        ? 3
        : name.length >= 4 && joined.includes(name)
          ? 2
          : 0;
    if (
      score > bestScore ||
      (score && score === bestScore && name.length > squash(best.name).length)
    ) {
      best = p;
      bestScore = score;
    }
  }
  if (best?.duplicateOf)
    best = projects.find((p) => p.path === best.duplicateOf) || best;
  return best;
}
function terms(query) {
  return [
    ...new Set(
      (query.toLowerCase().match(/[a-z_$][\w$.-]{2,}/g) || []).filter(
        (t) =>
          ![
            "the",
            "and",
            "this",
            "with",
            "that",
            "from",
            "have",
            "please",
            "task",
            "continue",
            "code",
            "project",
            "files",
            "file",
          ].includes(t),
      ),
    ),
  ].slice(0, 40);
}
export async function projectContext(
  workspace,
  query = "",
  contextFile = "",
  { maxChars = 9000 } = {},
) {
  const index = await currentIndex(workspace),
    tokens = terms(query),
    projects = index.projects || [],
    project =
      resolveProject(projects, query) ||
      projects.find((p) => contextFile.startsWith(p.path + "/")),
    named = project && resolveProject(projects, query) === project,
    scope = named ? project.path + "/" : "",
    ranked = Object.entries(index.entries)
      .filter(([name]) => name.startsWith(scope))
      .map(([name, e]) => {
        const labels = (
          name +
          " " +
          e.symbols.map((s) => s.name).join(" ")
        ).toLowerCase();
        let score = name === contextFile ? 30 : 0;
        if (project && name.startsWith(project.path + "/")) score += 4;
        for (const term of tokens) if (labels.includes(term)) score += 8;
        if (
          /(^|\/)(README\.md|package\.json|pyproject\.toml|Cargo\.toml|go\.mod)$/i.test(
            name,
          )
        )
          score += 2;
        if (
          /test|spec/i.test(name) &&
          tokens.some((t) => /test|fix|bug|implement/.test(t))
        )
          score += 3;
        return { name, ...e, score };
      })
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const selected = ranked.filter((e) => e.score > 0).slice(0, 5),
    linked = new Set();
  for (const entry of selected)
    for (const target of entry.imports) {
      let base = target.startsWith(".")
        ? path.posix.normalize(
            path.posix.join(path.posix.dirname(entry.name), target),
          )
        : target.replaceAll(".", "/");
      for (const candidate of [
        base,
        ...[".ts", ".tsx", ".js", ".mjs", ".py", "/index.ts", "/index.js"].map(
          (e) => base + e,
        ),
      ])
        if (index.entries[candidate]) linked.add(candidate);
    }
  for (const name of linked)
    if (selected.length < 8 && !selected.some((e) => e.name === name))
      selected.push({ name, ...index.entries[name] });
  const files = [];
  for (const e of selected)
    try {
      const current = await readFile(workspace, e.name, true);
      if (current.hash !== e.hash) continue;
      const lines = current.content.split("\n"),
        symbol = e.symbols.find((s) =>
          tokens.some((t) => s.name.toLowerCase().includes(t)),
        ),
        start = Math.max(0, (symbol?.line || 1) - 3);
      files.push({
        path: e.name,
        hash: e.hash,
        symbols: e.symbols.slice(0, 15),
        imports: e.imports.slice(0, 8),
        line: start + 1,
        excerpt: lines
          .slice(start, start + 35)
          .join("\n")
          .slice(0, 850),
      });
    } catch {}
  const overview = ranked
    .slice(0, Math.min(45, Math.floor(maxChars / 120)))
    .map((e) => e.name);
  const active = projects.filter((p) => !p.duplicateOf),
    skippedCount = (reason) =>
      (index.skipped || []).filter((s) => s.reason === reason).length,
    skippedText = [
      [skippedCount("git worktree"), "git worktrees"],
      [skippedCount("duplicate clone"), "duplicate clones"],
    ]
      .filter(([n]) => n)
      .map(([n, label]) => n + " " + label)
      .join(", ");
  let text = `Local project index: ${index.files} text files${index.limited ? " (scan limit reached)" : ""}. Lexical/symbol matches, not a complete semantic analysis.\n`;
  if (active.length)
    text += `Projects in this folder: ${active
      .slice(0, 40)
      .map((p) => p.path + "/")
      .join(", ")}${skippedText ? ` (skipped ${skippedText})` : ""}\n`;
  if (named)
    text += `Requested project: ${project.path}/ (${project.files} indexed files). Paths are relative to the workspace.\n`;
  text += `Files: ${overview.join(", ")}\n`;
  const included = [];
  for (const f of files) {
    const section = `${f.path}:${f.line} [${f.hash.slice(0, 8)}]\n${f.excerpt}\n\n`;
    if (text.length + section.length > maxChars) break;
    text += section;
    included.push(f);
  }
  return {
    text,
    files: included,
    project: named ? project.path : null,
    index: {
      files: index.files,
      projects: active.length,
      limited: index.limited,
      digest: index.digest,
      changed: index.changed,
      indexedAt: index.indexedAt,
    },
  };
}
