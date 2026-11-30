import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
export const dataDir =
  process.env.CRACKEDCODE_DATA_DIR ||
  path.join(os.homedir(), "Library/Application Support/crackedcode");
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const file = path.join(dataDir, "workspace.json");
let state;
try {
  state = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT")
    throw new Error("Cannot read saved crackedcode state. " + e.message);
}
state ||= {
  version: 1,
  workspace: process.env.CRACKEDCODE_WORKSPACE || process.cwd(),
  offline: false,
  network: "private",
  selectedModel: null,
  sessions: [],
};
// Profiles saved before Private mode keep their previous behavior.
if (!["offline", "private", "direct"].includes(state.network))
  state.network = state.offline ? "offline" : "direct";
state.offline = state.network === "offline";
for (const session of state.sessions) {
  for(const task of session.tasks||[]){if(task.status==="running")task.status="interrupted";for(const check of task.checks||[])if(["running","pending"].includes(check.status))check.status="interrupted";if(task.rollback?.status==="restoring"){task.rollback.status="interrupted";task.status="rollback-interrupted";task.verification="unverified";}}
  for (const event of session.events || []) {
    if (event.proposal?.status === "pending") event.proposal.status = "expired";
    if (event.type === "tool" && event.status === "running")
      event.status = "interrupted";
  }
}
export { state };
export function persist() {
  const temp = file + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
export const id = () => crypto.randomUUID();
export function newSession(workspace = state.workspace) {
  const session = {
    id: id(),
    title: "New chat",
    workspace,
    modelId: state.selectedModel,
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  state.sessions.unshift(session);
  persist();
  return session;
}
export function sessionById(sid) {
  const s = state.sessions.find((s) => s.id === sid);
  if (!s) throw new Error("Chat not found");
  return s;
}
export function publicState() {
  return {
    workspace: state.workspace,
    offline: state.offline,
    network: state.network,
    approveWeb: !!state.approveWeb,
    selectedModel: state.selectedModel,
    sessions: state.sessions.map(({ messages, ...s }) => ({
      ...s,
      messageCount: messages.length,
    })),
    hardware: {
      platform: os.platform(),
      arch: os.arch(),
      cpu: os.cpus()[0]?.model || "CPU",
      memoryGB: Math.round(os.totalmem() / 1024 ** 3),
      freeGB: Math.round(os.freemem() / 1024 ** 3),
    },
  };
}
