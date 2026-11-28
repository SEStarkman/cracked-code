// Local lexical/symbol index. Source remains on disk; every retrieval rechecks exclusions.
import fs from "node:fs/promises";
import path from "node:path";
import ignore from "ignore";
import { dataDir } from "./state.mjs";
import { tree, readFile, hash } from "./workspace.mjs";
const textFile =
  /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|sql|json|toml|ya?ml|md|txt|html|css|vue|svelte)$/i;
const pending = new Map();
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
export async function indexProject(workspace) {
  const root = await fs.realpath(workspace);
  if (pending.has(root)) return pending.get(root);
  const operation = (async () => {
    const file = path.join(dataDir, "project-index", hash(root) + ".json"),
      old = await read(file, { entries: {} }),
      entries = {};
    let bytes = 0,
      limited = false,
      visited = 0,
      changed = 0;
    async function walk(dir, rules, depth) {
      if (depth > 12) {
        limited = true;
        return;
      }
      const local = ignore();
      for (const name of [".gitignore", ".crackedcodeignore"])
        try {
          local.add(
            (await readFile(root, path.posix.join(dir, name), true)).content,
          );
        } catch {}
      const chain = [...rules, { dir, matcher: local }];
      for (const e of await tree(root, dir)) {
        if (
          ++visited > 20000 ||
          Object.keys(entries).length >= 3000 ||
          bytes > 24 * 1024 ** 2
        ) {
          limited = true;
          return;
        }
        const candidate = e.path + (e.directory ? "/" : "");
        let excluded = false;
        for (const r of chain) {
          const d = r.matcher.test(
            r.dir ? candidate.slice(r.dir.length + 1) : candidate,
          );
          if (d.ignored) excluded = true;
          else if (d.unignored) excluded = false;
        }
        if (excluded) continue;
        if (e.directory) {
          await walk(e.path, chain, depth + 1);
          continue;
        }
        if (!textFile.test(e.path)) continue;
        try {
          const stat = await fs.stat(path.join(root, e.path));
          if (stat.size > 256 * 1024) continue;
          bytes += stat.size;
          const cached = old.entries?.[e.path];
          if (
            cached &&
            cached.mtime === stat.mtimeMs &&
            cached.ctime === stat.ctimeMs &&
            cached.size === stat.size
          )
            entries[e.path] = cached;
          else {
            const f = await readFile(root, e.path, true);
            entries[e.path] = {
              hash: f.hash,
              size: stat.size,
              mtime: stat.mtimeMs,
              ctime: stat.ctimeMs,
              ...extractSymbols(f.content),
            };
            changed++;
          }
        } catch {}
      }
    }
    await walk("", [], 0);
    const digest = hash(
        JSON.stringify(Object.entries(entries).map(([p, v]) => [p, v.hash])),
      ),
      index = {
        root,
        entries,
        digest,
        limited,
        files: Object.keys(entries).length,
        changed,
        indexedAt: Date.now(),
      };
    await write(file, index);
    return index;
  })();
  pending.set(root, operation);
  try {
    return await operation;
  } finally {
    pending.delete(root);
  }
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
  const index = await indexProject(workspace),
    tokens = terms(query),
    ranked = Object.entries(index.entries)
      .map(([name, e]) => {
        const labels = (
          name +
          " " +
          e.symbols.map((s) => s.name).join(" ")
        ).toLowerCase();
        let score = name === contextFile ? 30 : 0;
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
  let text = `Local project index: ${index.files} text files${index.limited ? " (scan limit reached)" : ""}. Lexical/symbol matches, not a complete semantic analysis.\nFiles: ${overview.join(", ")}\n`;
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
    index: {
      files: index.files,
      limited: index.limited,
      digest: index.digest,
      changed: index.changed,
      indexedAt: index.indexedAt,
    },
  };
}
