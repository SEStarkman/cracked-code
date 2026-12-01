import { createHash } from "node:crypto";
export const EMERGENCY_STEPS = 512;
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = (value) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : value;
const canonicalURL = (value) => {
  try {
    const u = new URL(value);
    u.hash = "";
    for (const k of [...u.searchParams.keys()])
      if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    return u.href;
  } catch {
    return value;
  }
};

// Judge observations, not model claims or changing tool arguments. Never cache live tools.
export function progressTracker() {
  const seen = new Set(),
    chunks = new Map();
  let stalled = 0,
    warned = false;
  function observations(name, args, out) {
    if (
      !out ||
      out.error ||
      /declined|rejected|expired/i.test(out.status || "")
    )
      return [];
    if (name === "search_web")
      return Array.isArray(out)
        ? out.filter((x) => x.url).map((x) => ["source", canonicalURL(x.url)])
        : [];
    if (name === "read_document" || name === "browse_page")
      return text(out.text) ? [["page", text(out.text)]] : [];
    if (name === "read_file")
      return typeof out.content === "string"
        ? [["file", args.path, out.content]]
        : [];
    if (name === "propose_file_chunk" && !args.final) {
      const previous = chunks.get(args.path) || 0;
      if (!(out.characters > previous) || !args.content) return [];
      chunks.set(args.path, out.characters);
      return [["chunk", args.path, out.characters, args.content]];
    }
    if (name === "propose_file" || name === "propose_file_chunk")
      return out.status === "File change applied" || out.proposalId
        ? [["proposal", args.path, args.content]]
        : [];
    if (name === "project_context")
      return (out.files || []).map((f) => ["indexed-file", f.path, f.hash]);
    if (name === "run_command" || name === "run_checks")
      return Number.isInteger(out.exitCode)
        ? [["command-result", out.exitCode, text(out.output || "")]]
        : [];
    if (name === "list_files")
      return Array.isArray(out) ? out.map((x) => ["workspace-file", x]) : [];
    if (name === "search_files")
      return Array.isArray(out)
        ? out.map((x) => ["match", x.path, x.line, text(x.text)])
        : [];
    return [];
  }
  return {
    get stalled() {
      return stalled;
    },
    get exhausted() {
      return warned && stalled >= 6;
    },
    decision(step) {
      if (step >= EMERGENCY_STEPS) return "ceiling";
      if (stalled >= 3 && !warned) {
        warned = true;
        stalled = 3; // A multi-call response must still get a recovery window.
        return "recover";
      }
      if (stalled >= 6) return "stuck";
      return "continue";
    },
    observe(name, args, out) {
      let progress = false;
      for (const item of observations(name, args, out)) {
        const key = hash(item);
        if (!seen.has(key)) {
          seen.add(key);
          progress = true;
        }
      }
      if (progress) {
        stalled = 0;
        warned = false;
      } else stalled++;
      return progress;
    },
  };
}
