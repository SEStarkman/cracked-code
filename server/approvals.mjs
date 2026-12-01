// Remembered command approvals. Every rule belongs to one workspace path and is
// saved in the 0600 state file. Commands still run inside the command sandbox.
import path from "node:path";
import { state, persist } from "./state.mjs";

export const DEFAULT_DENYLIST = [
  "rm",
  "rmdir",
  "sudo",
  "su",
  "git push",
  "git reset",
  "git clean",
  "git checkout",
  "git rebase",
  "npm publish",
  "curl",
  "wget",
  "ssh",
  "scp",
  "rsync",
  "dd",
  "chmod",
  "chown",
  "kill",
  "pkill",
  "killall",
  "osascript",
  "open",
  "eval",
  "exec",
  "xargs",
];
const LIMIT = 200;
const subcommands =
  /^(?:npm|pnpm|yarn|bun|npx|git|cargo|go|make|python3?|pip3?|uv|poetry|docker|swift|xcodebuild|gradle|\.\/gradlew|mvn|dotnet|deno|node|bundle|rails|rake|composer|ruby|tsc|flutter|dart)$/;

// Chaining, pipes, substitution, redirects, globbing of variables and line
// continuations can hide a second command behind an allowed prefix.
export function isCompound(command) {
  return /[;&|<>`$\\(){}\n\r]/.test(command);
}
const tokens = (command) =>
  command
    .trim()
    .split(/[ \t]+/)
    .filter(Boolean);
// A leading NAME=value assignment changes how the following program runs.
const assigns = (command) => /^[A-Za-z_][\w]*=/.test(tokens(command)[0] || "");
function startsWith(command, prefix) {
  const c = tokens(command),
    p = tokens(prefix);
  return p.length > 0 && p.length <= c.length && p.every((t, i) => c[i] === t);
}
// A denylist entry matches at any word, so "npx rm", "env rm" or "/bin/rm"
// still ask. False matches only mean the user is asked.
export function isDenied(denylist, command) {
  const words = tokens(command).map((w) => path.basename(w));
  return denylist.some((entry) => {
    const e = tokens(entry);
    return (
      e.length > 0 &&
      words.some((_, start) => e.every((t, i) => words[start + i] === t))
    );
  });
}
// The narrowest useful prefix: "npm test", "npm run build", "git status",
// "python -m pytest", "pytest". None for compound or denied commands.
export function suggestedPrefix(command, denylist = DEFAULT_DENYLIST) {
  if (isCompound(command) || assigns(command) || isDenied(denylist, command))
    return null;
  const t = tokens(command);
  if (!t.length) return null;
  if (!subcommands.test(t[0])) return t[0];
  if (["npm", "pnpm", "yarn", "bun"].includes(t[0]) && t[1] === "run" && t[2])
    return t.slice(0, 3).join(" ");
  const end = t.findIndex((w, i) => i > 0 && !w.startsWith("-"));
  if (end < 0 || end > 2) return null;
  return t.slice(0, end + 1).join(" ");
}
const key = (workspace) => path.resolve(workspace);
export function commandSettings(workspace) {
  const saved = state.commandApprovals?.[key(workspace)] || {};
  return {
    workspace: key(workspace),
    autoRun: saved.autoRun === true,
    denylist: Array.isArray(saved.denylist)
      ? saved.denylist
      : [...DEFAULT_DENYLIST],
    commands: Array.isArray(saved.commands) ? saved.commands : [],
    prefixes: Array.isArray(saved.prefixes) ? saved.prefixes : [],
  };
}
function save(settings) {
  const { workspace, ...rest } = settings;
  state.commandApprovals ||= {};
  state.commandApprovals[workspace] = rest;
  persist();
  return commandSettings(workspace);
}
// Returns how a command may run without asking, or null when it needs approval.
export function autoApproval(workspace, command) {
  if (typeof command !== "string") return null;
  const s = commandSettings(workspace),
    c = command.trim();
  if (s.commands.includes(c)) return "Allowed command";
  if (isCompound(c) || assigns(c) || isDenied(s.denylist, c)) return null;
  const prefix = s.prefixes.find((p) => startsWith(c, p));
  if (prefix) return "Allowed prefix: " + prefix;
  return s.autoRun ? "Auto-run" : null;
}
function cleanList(list, name) {
  if (!Array.isArray(list) || list.length > LIMIT)
    throw Error(`Keep ${name} under ${LIMIT} entries`);
  return [
    ...new Set(
      list.map((v) => {
        if (typeof v !== "string" || !v.trim() || v.length > 300)
          throw Error(`Invalid ${name} entry`);
        return tokens(v).join(" ");
      }),
    ),
  ];
}
export function allowCommand(workspace, kind, value) {
  const s = commandSettings(workspace);
  if (typeof value !== "string" || !value.trim() || value.length > 3000)
    throw Error("Invalid command");
  if (kind === "command") {
    const c = value.trim();
    if (!s.commands.includes(c)) s.commands = [...s.commands, c].slice(-LIMIT);
  } else if (kind === "prefix") {
    const p = tokens(value).join(" ");
    if (isCompound(p) || assigns(p) || p.length > 300)
      throw Error("A prefix must be a single command without operators");
    if (isDenied(s.denylist, p))
      throw Error(
        "Denied commands always ask. Remove it from the denylist first.",
      );
    if (!s.prefixes.includes(p)) s.prefixes = [...s.prefixes, p].slice(-LIMIT);
  } else throw Error("Unknown approval type");
  return save(s);
}
export function updateCommandSettings(workspace, change = {}) {
  const s = commandSettings(workspace);
  if (change.autoRun !== undefined) {
    if (typeof change.autoRun !== "boolean") throw Error("Invalid auto-run");
    s.autoRun = change.autoRun;
  }
  if (change.denylist !== undefined)
    s.denylist = cleanList(change.denylist, "denylist");
  if (change.resetDenylist) s.denylist = [...DEFAULT_DENYLIST];
  if (change.revoke) {
    const { kind, value } = change.revoke;
    if (kind === "command") s.commands = s.commands.filter((c) => c !== value);
    else if (kind === "prefix")
      s.prefixes = s.prefixes.filter((p) => p !== value);
    else throw Error("Unknown approval type");
  }
  save(s);
  return change.add
    ? allowCommand(workspace, change.add.kind, change.add.value)
    : commandSettings(workspace);
}
