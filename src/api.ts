// Every route except /bootstrap requires the token that /bootstrap returns.
let clientToken = "";
let tokenRequest: Promise<unknown> | null = null;
async function request(route: string, options: RequestInit = {}) {
  if (route !== "/bootstrap" && !clientToken)
    await (tokenRequest ??= api("/bootstrap").finally(
      () => (tokenRequest = null),
    ));
  return fetch("/api" + route, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Crackedcode-Client": clientToken,
      ...options.headers,
    },
  });
}
export async function api<T = any>(
  route: string,
  options: RequestInit = {},
): Promise<T> {
  const r = await request(route, options);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "Request failed");
  if (route === "/bootstrap") clientToken = data.clientToken;
  return data;
}
// Send the prompt once. After a transport failure only subscribe to that same
// run. A snapshot repairs partially delivered frames without replaying actions.
export async function followAgent(
  run: { sessionId: string; runId: string },
  onEvent: (event: any) => void,
  start?: Record<string, unknown>,
) {
  let retry = 250;
  for (;;) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function expectHeartbeat() {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 75000);
    }
    expectHeartbeat();
    const route = start ? "/agent" : "/agent/attach";
    const body = JSON.stringify({ ...start, ...run });
    start = undefined;
    let handlingEvent = false;
    try {
      const response = await request(route, {
        method: "POST",
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json();
        throw new AgentRequestError(data.error || "Agent request failed");
      }
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break; // EOF without a done event is a lost connection.
        expectHeartbeat();
        buffer += decoder.decode(value, { stream: true });
        let n;
        while ((n = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, n);
          buffer = buffer.slice(n + 1);
          if (!line.startsWith("data: ")) continue;
          handlingEvent = true;
          const event = JSON.parse(line.slice(6));
          onEvent(event);
          handlingEvent = false;
          if (event.type === "done") return;
          retry = 250;
        }
      }
    } catch (error) {
      if (handlingEvent || error instanceof AgentRequestError) throw error;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    onEvent({ type: "status", text: "Connection lost. Reconnecting…" });
    await new Promise((resolve) => setTimeout(resolve, retry));
    retry = Math.min(5000, retry * 2);
  }
}
class AgentRequestError extends Error {}
export const post = <T = any>(route: string, data: unknown = {}) =>
  api<T>(route, { method: "POST", body: JSON.stringify(data) });
export async function copyText(text: string): Promise<void> {
  try {
    if (window.crackedcodeWorkbench?.copyText)
      await window.crackedcodeWorkbench.copyText(text);
    else await navigator.clipboard.writeText(text);
  } catch (error) {
    window.dispatchEvent(
      new CustomEvent("crackedcode-copy-error", {
        detail: (error as Error).message || "Could not copy text",
      }),
    );
  }
}
export type ContextMode = "auto" | "maximum";
export type ContextProfile = {
  contextTokens: number;
  maxContextTokens?: number | null;
  contextMode: ContextMode;
  contextLimit?: "memory" | "metadata" | "runtime" | null;
};
export type ContextBudget = ContextProfile & {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  removedMessages: number;
};
export type Message = {
  context?: ContextBudget;
  id: string;
  role: "user" | "assistant" | "error";
  turnId?: string;
  content: string;
  model?: string;
  contextFile?: string;
  createdAt: number;
  interrupted?: boolean;
};
export type Chat = {
  id: string;
  title: string;
  workspace: string;
  modelId: string;
  messages: Message[];
  events?: Activity[];
  tasks?: CodingTask[];
  createdAt: number;
  updatedAt: number;
};
export type CodingTask = {
  id: string;
  objective: string;
  status: string;
  verification?: string;
  turnIds: string[];
  plan: string[];
  changes: { path: string; status: string; rollbackBlocked?: string }[];
  checks: {
    id: string;
    command: string;
    status: string;
    output?: string;
    exitCode?: number;
    stale?: boolean;
  }[];
  contextFiles?: { path: string; hash: string; line: number }[];
  context?: ContextBudget;
  index?: { files: number; limited: boolean };
  rollback?: { status: string; error?: string };
};
export type Model = {
  contextMode?: ContextMode;
  toolCheck?: { passed: boolean; detail: string; checkedAt: number };
  id: string;
  name: string;
  filename: string;
  format: string;
  source: string;
  size: number;
  memoryGB: number;
  compatible: boolean;
  unavailable?: string;
  deletable?: boolean;
  path: string;
  projector?: string;
  vision?: boolean;
  architecture?: string;
};
export type Entry = { name: string; path: string; directory: boolean };
export type FileTab = {
  path: string;
  content: string;
  saved: string;
  hash: string;
};
export type Proposal = {
  id: string;
  path: string;
  before: string | null;
  after: string;
  status: string;
};
export type Activity = {
  turnId?: string;
  type: string;
  name?: string;
  status?: string;
  arguments?: string;
  result?: unknown;
  proposal?: Proposal;
  id?: string;
  command?: string;
  prefix?: string | null;
  url?: string;
  title?: string;
  image?: string;
  createdAt?: number;
};
declare global {
  interface Window {
    crackedcodeSection?: "media" | "library";
    crackedcodeNoFolder?: boolean;
    crackedcode?: { chooseFolder: () => Promise<string | null> };
    crackedcodeWorkbench?: {
      post: (message: Record<string, unknown>) => void;
      copyText: (text: string) => Promise<void>;
    };
    MonacoEnvironment?: any;
  }
}
export const formatBytes = (n: number) =>
  n >= 1024 ** 3
    ? `${(n / 1024 ** 3).toFixed(1)} GB`
    : `${Math.ceil(n / 1024 ** 2)} MB`;
