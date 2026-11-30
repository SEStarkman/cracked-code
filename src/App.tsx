import TaskPanel from "./TaskPanel";
import ModelLibraryView from "./ModelLibrary";
import MediaStudio from "./MediaStudio";
import { groupActivities } from "./history";
import TurnActivity from "./TurnActivity";
import { copyText } from "./api";
import { useState, useEffect, useRef, useCallback } from "react";
import Editor from "@monaco-editor/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import ReviewEditor from "./ReviewEditor";
import {
  ArrowUp,
  Plus,
  Search,
  PanelLeft,
  PanelRight,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
  Braces,
  Code2,
  SquarePen,
  Settings2,
  SlidersHorizontal,
  MessageSquare,
  X,
  Check,
  Copy,
  ArrowUpRight,
  Download,
  HardDrive,
  Cpu,
  Globe,
  WifiOff,
  ShieldCheck,
  RefreshCw,
  LoaderCircle,
  Square,
  Terminal,
  GitCompareArrows,
  Play,
  AlertCircle,
  ChevronsUpDown,
  CornerDownLeft,
  Columns2,
  Trash2,
} from "lucide-react";
import {
  api,
  post,
  setToken,
  clientToken,
  type Message,
  type Chat,
  type Model,
  type Entry,
  type FileTab,
  type Activity,
  type Proposal,
} from "./api";
const base = (p: string) => p.split("/").filter(Boolean).at(-1) || p;
const size = (n: number) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GB"
    : (n / 1024 ** 2).toFixed(0) + " MB";
const language = (p: string) =>
  ({
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    jsx: "javascript",
    json: "json",
    css: "css",
    html: "html",
    md: "markdown",
    py: "python",
    sh: "shell",
    swift: "swift",
    yml: "yaml",
    yaml: "yaml",
    toml: "ini",
  })[p.split(".").at(-1) || ""] || "plaintext";
function FileIcon({
  name,
  ...props
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const ext = name.split(".").at(-1);
  return ["ts", "tsx", "js", "mjs", "jsx"].includes(ext || "") ? (
    <FileCode2 {...props} className={"file-blue " + (props.className || "")} />
  ) : ext === "json" ? (
    <Braces {...props} className={"file-gold " + (props.className || "")} />
  ) : ext === "md" ? (
    <FileText {...props} />
  ) : (
    <FileCode2 {...props} />
  );
}
function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ children, href }) => (
          <a
            href={/^https?:/.test(href || "") ? href : undefined}
            target="_blank"
            rel="noreferrer"
          >
            {children}
          </a>
        ),
        img: ({ alt }) => <span className="muted">{alt || "Image"}</span>,
        pre: ({ children }) => (
          <div className="code-block">
            <div className="code-heading">
              <Code2 size={12} />
              <span>Code</span>
              <button
                title="Copy code"
                onClick={(e) => {
                  const text =
                    e.currentTarget.closest(".code-block")?.querySelector("pre")
                      ?.textContent || "";
                  copyText(text);
                }}
              >
                <Copy size={12} />
              </button>
            </div>
            <pre>{children}</pre>
          </div>
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
function IconButton({
  title,
  children,
  onClick,
  active = false,
  disabled = false,
}: {
  title: string;
  children: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      className={"icon-button " + (active ? "active" : "")}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
function Tree({
  sessionId,
  refresh,
  onOpen,
  selected,
}: {
  sessionId?: string;
  refresh: number;
  onOpen: (p: string) => void;
  selected?: string;
}) {
  const [entries, setEntries] = useState<Record<string, Entry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set([""]));
  const [error, setError] = useState("");
  const load = useCallback(
    async (dir: string) => {
      try {
        const d = await api(
          "/tree?path=" +
            encodeURIComponent(dir) +
            (sessionId ? "&session=" + sessionId : ""),
        );
        setEntries((e) => ({ ...e, [dir]: d.entries }));
        setError("");
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [sessionId],
  );
  useEffect(() => {
    setEntries({});
    setExpanded(new Set([""]));
    load("");
  }, [load, refresh]);
  const toggle = (p: string) => {
    setExpanded((e) => {
      const n = new Set(e);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
    if (!entries[p]) load(p);
  };
  function render(dir: string, depth = 0): React.ReactNode {
    return entries[dir]?.map((e) => (
      <div key={e.path}>
        <button
          className={"tree-row " + (selected === e.path ? "selected" : "")}
          style={{ paddingLeft: 12 + depth * 13 }}
          onClick={() => (e.directory ? toggle(e.path) : onOpen(e.path))}
          title={e.path}
        >
          {e.directory ? (
            <>
              {expanded.has(e.path) ? (
                <ChevronDown size={12} />
              ) : (
                <ChevronRight size={12} />
              )}
              <Folder size={14} />
            </>
          ) : (
            <>
              <span className="tree-indent" />
              <FileIcon name={e.name} size={14} />
            </>
          )}
          <span>{e.name}</span>
        </button>
        {e.directory && expanded.has(e.path) && render(e.path, depth + 1)}
      </div>
    ));
  }
  return (
    <div className="tree" aria-label="Files">
      {error ? <p className="inline-error">{error}</p> : render("")}
    </div>
  );
}
function ModelName({ model }: { model?: Model }) {
  return (
    <span className="model-name">{model ? model.name : "Select model"}</span>
  );
}
type NetworkMode = "offline" | "private" | "direct";
type TorStatus = { state: string; progress: number; error?: string };
const networkOptions: {
  mode: NetworkMode;
  label: string;
  detail: string;
  icon: typeof Globe;
}[] = [
  { mode: "offline", label: "Offline", detail: "No network", icon: WifiOff },
  {
    mode: "private",
    label: "Private",
    detail: "Agent web over Tor",
    icon: ShieldCheck,
  },
  {
    mode: "direct",
    label: "Direct",
    detail: "Agent web from this device",
    icon: Globe,
  },
];
function torLabel(tor?: TorStatus) {
  if (!tor || tor.state === "off") return "";
  if (tor.state === "ready") return "Tor connected";
  if (tor.state === "starting") return `Tor connecting ${tor.progress}%`;
  return tor.error || "Tor failed";
}
function NetworkControl({
  boot,
  open,
  setOpen,
  disabled,
  onChange,
  onStatus,
}: {
  boot: any;
  open: boolean;
  setOpen: (v: boolean | ((v: boolean) => boolean)) => void;
  disabled: boolean;
  onChange: (v: { network?: NetworkMode; approveWeb?: boolean }) => void;
  onStatus: (tor: TorStatus) => void;
}) {
  const mode: NetworkMode =
    boot?.network || (boot?.offline ? "offline" : "direct");
  const current =
    networkOptions.find((o) => o.mode === mode) || networkOptions[2];
  const Icon = current.icon;
  const tor: TorStatus | undefined = boot?.tor;
  const polling = mode === "private" && (open || tor?.state === "starting");
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    const tick = async () => {
      try {
        const v = await api<{ tor: TorStatus }>("/network");
        if (!stopped) onStatus(v.tor);
      } catch {}
    };
    void tick();
    const timer = setInterval(tick, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [polling]);
  return (
    <div className="popover-anchor network-anchor">
      <button
        className={"network-button " + mode}
        type="button"
        title={"Network: " + current.label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
      >
        {mode === "private" && tor?.state === "starting" ? (
          <LoaderCircle size={13} className="spin" />
        ) : (
          <Icon size={13} />
        )}
        <span>{current.label}</span>
      </button>
      {open && (
        <div className="network-menu" role="menu">
          {networkOptions.map((o) => (
            <button
              key={o.mode}
              type="button"
              role="menuitemradio"
              aria-checked={o.mode === mode}
              onClick={() => {
                onChange({ network: o.mode });
                setOpen(false);
              }}
            >
              <o.icon size={14} />
              <span>
                <strong>{o.label}</strong>
                <small>{o.detail}</small>
              </span>
              {o.mode === mode && <Check size={13} />}
            </button>
          ))}
          <label className="network-approve">
            <input
              type="checkbox"
              checked={!!boot?.approveWeb}
              onChange={(e) => onChange({ approveWeb: e.target.checked })}
            />
            Approve each web request
          </label>
          {mode !== "offline" && (
            <div className="network-note">
              {mode === "private" && torLabel(tor) && (
                <span className={"tor-status " + (tor?.state || "off")}>
                  {torLabel(tor)}
                </span>
              )}
              <span>Model downloads and update checks connect directly.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
function ModelLibrary({
  models,
  hardware,
  active,
  loading,
  offline,
  needsSelection,
  setup,
  onClose,
  onLoad,
  onRefresh,
}: {
  models: Model[];
  hardware: any;
  active?: string;
  loading: string;
  offline: boolean;
  needsSelection: boolean;
  setup?: { status: string; received?: number; size?: number };
  onClose: () => void;
  onLoad: (m: Model) => void;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [checking, setChecking] = useState("");
  const [tab, setTab] = useState(
    needsSelection || !models.length ? "recommended" : "downloaded",
  );
  const [catalog, setCatalog] = useState<any>(null);
  useEffect(() => {
    api("/models/catalog")
      .then(setCatalog)
      .catch((e) => setError(e.message));
  }, []);
  const [repo, setRepo] = useState("");
  const [repository, setRepository] = useState<any>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloads, setDownloads] = useState<any[]>([]);
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const d = await api("/models");
        setDownloads(d.downloads);
        setChecking(d.checkingModel || "");
        setCatalog(await api("/models/catalog"));
        if (d.downloads.some((v: any) => v.status === "complete")) onRefresh();
      } catch {}
    }, 2500);
    return () => clearInterval(timer);
  }, []);
  async function searchRepo(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      setRepository(await post("/models/repository", { repo: repo.trim() }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function download(filename: string) {
    setError("");
    try {
      await post("/models/download", { repo: repository.repo, filename });
      const d = await api("/models");
      setDownloads(d.downloads);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="model-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Local models"
      >
        <header className="modal-header">
          <div>
            <HardDrive size={17} />
            <h2>Models</h2>
          </div>
          <IconButton title="Close models" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </header>
        <div className="hardware-row">
          <Cpu size={15} />
          <span>{hardware?.cpu || "This computer"}</span>
          <span>{hardware?.memoryGB} GB RAM</span>
        </div>
        <div className="modal-tabs">
          <button
            className={tab === "recommended" ? "active" : ""}
            onClick={() => setTab("recommended")}
          >
            Recommended
          </button>
          <button
            className={tab === "downloaded" ? "active" : ""}
            onClick={() => setTab("downloaded")}
          >
            Downloaded <span>{models.length}</span>
          </button>
          <button
            className={tab === "download" ? "active" : ""}
            onClick={() => setTab("download")}
          >
            Download
          </button>
          <IconButton title="Refresh models" onClick={onRefresh}>
            <RefreshCw size={14} />
          </IconButton>
        </div>
        {tab === "recommended" ? (
          <div className="model-list recommended-models">
            {catalog && (
              <div className="setup-status">
                <span>
                  {catalog.assets.runtime
                    ? "Runtime ready"
                    : "Runtime missing — reinstall"}
                </span>
                <span>
                  {catalog.assets.browser
                    ? "Browser ready"
                    : "Browser missing — reinstall"}
                </span>
                <span>{size(catalog.disk.availableBytes)} free</span>
              </div>
            )}
            {catalog?.entries.map((m: any) => {
              const d = downloads.find(
                (d) => d.key === m.repo + "/" + m.filename,
              );
              const installed = models.find((v) => v.filename === m.filename);
              const working =
                d && ["downloading", "verifying"].includes(d.status);
              return (
                <div className="model-row" key={m.id}>
                  <div className="model-details">
                    <strong>{m.name}</strong>
                    <div>
                      <span>{m.role}</span>
                      <span>{size(m.size)}</span>
                      <span>{m.license}</span>
                    </div>
                    <small>
                      {!m.compatible
                        ? m.unavailable
                        : !m.diskFits && !installed
                          ? "Not enough disk space"
                          : `≈ ${m.memoryGB} GB memory · estimated`}
                    </small>
                    {d && (
                      <small>
                        {d.status === "downloading"
                          ? Math.round((d.received / d.size) * 100) + "%"
                          : d.status}
                      </small>
                    )}
                    {working && <progress value={d.received} max={d.size} />}
                    {d?.error && (
                      <small className="inline-error">{d.error}</small>
                    )}
                  </div>
                  {installed ? (
                    <button
                      className="secondary small"
                      disabled={!!loading || !installed.compatible}
                      onClick={() => onLoad(installed)}
                    >
                      {loading === installed.id
                        ? "Loading"
                        : active === installed.id
                          ? "Loaded"
                          : "Load"}
                    </button>
                  ) : working ? (
                    <button
                      className="secondary small"
                      onClick={async () => {
                        await post("/models/cancel", { key: d.key });
                      }}
                    >
                      Pause
                    </button>
                  ) : (
                    <button
                      className="secondary small"
                      disabled={
                        offline ||
                        !m.compatible ||
                        !m.diskFits ||
                        !catalog.assets.runtime
                      }
                      onClick={async () => {
                        try {
                          setError("");
                          await post("/models/install", { id: m.id });
                          const v = await api("/models");
                          setDownloads(v.downloads);
                        } catch (e) {
                          setError((e as Error).message);
                        }
                      }}
                    >
                      {d ? "Resume" : "Download"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : tab === "downloaded" ? (
          <>
            <label className="search-field">
              <Search size={15} />
              <input
                autoFocus
                placeholder="Search models…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <div className="model-list">
              {models
                .filter((m) =>
                  m.name.toLowerCase().includes(filter.toLowerCase()),
                )
                .map((m) => (
                  <div
                    className={
                      "model-row " + (active === m.id ? "is-active" : "")
                    }
                    key={m.id}
                  >
                    <div className="model-symbol">
                      <HardDrive size={17} />
                    </div>
                    <div className="model-details">
                      <strong>{m.name}</strong>
                      <div>
                        <span>
                          {m.format}
                          {m.vision || m.projector ? " · Vision" : ""}
                        </span>
                        <span>{size(m.size)}</span>
                        <span>{m.source}</span>
                      </div>
                      <small>
                        {loading === m.id && setup?.status === "downloading"
                          ? `Downloading MLX tools ${Math.min(100, Math.round(((setup.received || 0) / (setup.size || 1)) * 100))}%`
                          : loading === m.id && setup?.status === "installing"
                            ? "Installing MLX tools"
                            : m.compatible
                              ? `≈ ${m.memoryGB} GB memory · estimated`
                              : m.unavailable || "Exceeds system memory"}
                      </small>
                    </div>
                    {active === m.id && (
                      <button
                        className="secondary small"
                        disabled={!!checking}
                        title="Test read/write tool calls using virtual files; no project files are changed"
                        onClick={async () => {
                          setChecking(m.id);
                          setError("");
                          try {
                            await post("/models/check", { id: m.id });
                            onRefresh();
                          } catch (e) {
                            setError((e as Error).message);
                          } finally {
                            setChecking("");
                          }
                        }}
                      >
                        {checking === m.id ? "Checking…" : "Test tools"}
                      </button>
                    )}
                    {checking === m.id && (
                      <button
                        className="secondary small"
                        onClick={() => post("/models/check/stop")}
                      >
                        Cancel
                      </button>
                    )}
                    {m.toolCheck && (
                      <span
                        className="model-check-result"
                        title={m.toolCheck.detail}
                      >
                        {m.toolCheck.passed
                          ? "Tool check passed"
                          : "Tool check failed"}
                      </span>
                    )}
                    <button
                      className="secondary small"
                      disabled={!m.compatible || !!loading || !!checking}
                      onClick={() => onLoad(m)}
                    >
                      {loading === m.id ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : active === m.id ? (
                        <>
                          <Check size={13} />
                          Loaded
                        </>
                      ) : (
                        "Load"
                      )}
                    </button>
                  </div>
                ))}
              {!models.length && (
                <div className="empty-list">No downloaded models</div>
              )}
            </div>
          </>
        ) : (
          <div className="download-panel">
            <form onSubmit={searchRepo} className="repository-form">
              <input
                autoFocus
                placeholder="publisher/model-repository"
                aria-label="Hugging Face repository"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
              />
              <button
                className="secondary"
                disabled={busy || offline || !repo.trim()}
              >
                {busy ? (
                  <LoaderCircle size={14} className="spin" />
                ) : (
                  <Search size={14} />
                )}
                Find
              </button>
            </form>
            {offline && (
              <p className="inline-error">Downloads unavailable offline</p>
            )}
            {repository && (
              <>
                <div className="repository-name">{repository.repo}</div>
                {repository.files.map((f: any) => {
                  const d = downloads.find(
                    (d) => d.key === repository.repo + "/" + f.filename,
                  );
                  return (
                    <div className="download-file" key={f.filename}>
                      <FileCode2 size={16} />
                      <div>
                        <span>{f.filename}</span>
                        <small>
                          {size(f.size)}
                          {d
                            ? " · " +
                              (d.status === "downloading"
                                ? Math.round((d.received / d.size) * 100) + "%"
                                : d.status)
                            : ""}
                        </small>
                        {d?.error && (
                          <small className="inline-error">{d.error}</small>
                        )}
                        {d?.status === "downloading" && (
                          <>
                            <progress value={d.received} max={d.size} />
                            <button
                              className="secondary small"
                              onClick={() =>
                                post("/models/cancel", { key: d.key })
                              }
                            >
                              Pause
                            </button>
                          </>
                        )}
                      </div>
                      <IconButton
                        title={"Download " + f.filename}
                        disabled={[
                          "downloading",
                          "verifying",
                          "complete",
                        ].includes(d?.status)}
                        onClick={() => download(f.filename)}
                      >
                        {d?.status === "complete" ? (
                          <Check size={16} />
                        ) : (
                          <Download size={16} />
                        )}
                      </IconButton>
                    </div>
                  );
                })}
                {!repository.files.length && (
                  <p className="empty-list">No GGUF files</p>
                )}
              </>
            )}
          </div>
        )}
        {error && <div className="inline-error modal-error">{error}</div>}
      </section>
    </div>
  );
}
export default function App() {
  return window.crackedcodeSection === "library" ? (
    <ModelLibraryView />
  ) : window.crackedcodeSection === "media" ? (
    <MediaStudio />
  ) : (
    <CodingWorkspace />
  );
}
function CodingWorkspace() {
  const workbenchMode = !!window.crackedcodeWorkbench;
  function openLibrary() {
    if (workbenchMode)
      window.crackedcodeWorkbench?.post({ command: "library-open" });
    else setLibrary(true);
  }
  const [boot, setBoot] = useState<any>(null),
    [sessions, setSessions] = useState<Chat[]>([]),
    [chat, setChat] = useState<Chat | null>(null),
    [models, setModels] = useState<Model[]>([]),
    [selectedModel, setSelectedModel] = useState(""),
    [activeModel, setActiveModel] = useState(""),
    [loadingModel, setLoadingModel] = useState("");
  const [modelSetup, setModelSetup] = useState<any>(null);
  useEffect(() => {
    if (!loadingModel) {
      setModelSetup(null);
      return;
    }
    let disposed = false;
    const poll = async () => {
      try {
        const d = await api("/models");
        if (!disposed) setModelSetup(d.setup);
      } catch {}
    };
    poll();
    const timer = setInterval(poll, 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [loadingModel]);
  const [prompt, setPrompt] = useState(""),
    [mode, setMode] = useState("agent"),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState(""),
    [draft, setDraft] = useState<Message | null>(null),
    [activities, setActivities] = useState<Activity[]>([]),
    [pendingApproval, setPendingApproval] = useState<Activity | null>(null);
  const [sidebar, setSidebar] = useState(window.innerWidth > 1000),
    [editorOpen, setEditorOpen] = useState(window.innerWidth > 1000),
    [panel, setPanel] = useState("files"),
    [explorer, setExplorer] = useState(true),
    [tabs, setTabs] = useState<FileTab[]>([]),
    [activeFile, setActiveFile] = useState(""),
    [treeVersion, setTreeVersion] = useState(0);
  const [library, setLibrary] = useState(false),
    [picker, setPicker] = useState(false),
    [modePicker, setModePicker] = useState(false),
    [networkMenu, setNetworkMenu] = useState(false),
    [modelFilter, setModelFilter] = useState(""),
    [chatFilter, setChatFilter] = useState(""),
    [searchOpen, setSearchOpen] = useState(false),
    [folderDialog, setFolderDialog] = useState(false),
    [folderPath, setFolderPath] = useState(""),
    [error, setError] = useState("");
  const [review, setReview] = useState<Proposal | null>(null),
    [terminal, setTerminal] = useState(""),
    [preview, setPreview] = useState<{
      url: string;
      image: string;
      title: string;
    } | null>(null),
    [previewURL, setPreviewURL] = useState("http://localhost:3000"),
    [previewBusy, setPreviewBusy] = useState(false),
    [quickOpen, setQuickOpen] = useState(false),
    [fileQuery, setFileQuery] = useState(""),
    [quickFiles, setQuickFiles] = useState<Entry[]>([]);
  const scroll = useRef<HTMLDivElement>(null),
    textarea = useRef<HTMLTextAreaElement>(null),
    editorRef = useRef<any>(null),
    chatRef = useRef<Chat | null>(null),
    tabsRef = useRef(tabs),
    busyRef = useRef(busy);
  chatRef.current = chat;
  tabsRef.current = tabs;
  busyRef.current = busy;
  const workspace = chat?.workspace || boot?.workspace || "";
  const file = tabs.find((t) => t.path === activeFile);
  const chosen = models.find((m) => m.id === selectedModel);
  const changed = tabs.some((t) => t.content !== t.saved);
  useEffect(() => {
    const failed = (event: Event) =>
      setError((event as CustomEvent<string>).detail);
    window.addEventListener("crackedcode-copy-error", failed);
    return () => window.removeEventListener("crackedcode-copy-error", failed);
  }, []);
  const preferredModel = useRef("");
  const refreshModels = useCallback(async () => {
    try {
      const d = await api("/models");
      setModels(d.models);
      if (!d.models.length) openLibrary();
      setActiveModel(d.active?.id || "");
      setSelectedModel(
        (id) =>
          (d.models.some((m: Model) => m.id === id && m.compatible)
            ? id
            : "") ||
          d.active?.id ||
          (d.models.some(
            (m: Model) => m.id === preferredModel.current && m.compatible,
          )
            ? preferredModel.current
            : "") ||
          "",
      );
      return d.models as Model[];
    } catch (e) {
      setError((e as Error).message);
      return [] as Model[];
    }
  }, []);
  const refreshSessions = useCallback(async () => {
    const b = await api("/bootstrap");
    setToken(b.clientToken);
    setBoot(b);
    preferredModel.current = b.selectedModel || "";
    setSessions(b.sessions);
    return b;
  }, []);
  useEffect(() => {
    (async () => {
      try {
        const lastSession = localStorage.getItem("crackedcode.lastSession");
        const b = await refreshSessions();
        const available = await refreshModels();
        window.crackedcodeWorkbench?.post({ command: "ready-ui" });
        if (lastSession && b.sessions.some((s: Chat) => s.id === lastSession)) {
          const restored = await api<Chat>("/sessions/" + lastSession);
          setChat(restored);
          setActivities(
            (restored.events || []).filter((e) => e.type !== "terminal"),
          );
          if (available.some((m) => m.id === restored.modelId && m.compatible))
            setSelectedModel(restored.modelId);
          else if (restored.modelId) {
            setSelectedModel("");
            openLibrary();
          }
        }
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, []);
  useEffect(() => {
    if (chat?.id) localStorage.setItem("crackedcode.lastSession", chat.id);
  }, [chat?.id]);
  useEffect(() => {
    scroll.current?.scrollTo({
      top: scroll.current.scrollHeight,
      behavior: "instant",
    });
  }, [chat?.messages, draft?.content, activities.length, status]);
  useEffect(() => {
    const el = textarea.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 180) + "px";
    }
  }, [prompt]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLibrary(false);
        setPicker(false);
        setModePicker(false);
        setNetworkMenu(false);
        setQuickOpen(false);
        setFolderDialog(false);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);
  useEffect(() => {
    if (!library && !folderDialog && !quickOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      const controls = [
        ...(dialog?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input,textarea,[tabindex="0"]',
        ) || []),
      ].filter((el) => el.getClientRects().length);
      if (!controls.length) return;
      const first = controls[0],
        last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", trap);
    return () => {
      window.removeEventListener("keydown", trap);
      previous?.focus();
    };
  }, [library, folderDialog, quickOpen]);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (
        tabsRef.current.some((t) => t.content !== t.saved) ||
        busyRef.current
      ) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, []);
  async function startChat() {
    if (busyRef.current) return;
    if (chat && !chat.messages.length) {
      textarea.current?.focus();
      return;
    }
    try {
      const s = await post<Chat>("/sessions", { workspaceSessionId: chat?.id });
      setChat(s);
      setActivities([]);
      setDraft(null);
      setTerminal("");
      setReview(null);
      setPendingApproval(null);
      await refreshSessions();
      textarea.current?.focus();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function openChat(id: string) {
    if (busyRef.current || id === chat?.id) return;
    try {
      const s = await api<Chat>("/sessions/" + id);
      const switchingWorkspace = s.workspace !== workspace;
      if (
        switchingWorkspace &&
        changed &&
        !window.confirm("Discard unsaved file changes?")
      )
        return;
      setChat(s);
      setActivities((s.events || []).filter((e) => e.type !== "terminal"));
      setDraft(null);
      if (switchingWorkspace) {
        setTabs([]);
        setActiveFile("");
        setTreeVersion((v) => v + 1);
      }
      setTerminal("");
      setReview(null);
      setPendingApproval(null);
      if (models.some((m) => m.id === s.modelId && m.compatible))
        setSelectedModel(s.modelId);
      else if (s.modelId) {
        setSelectedModel("");
        openLibrary();
      }
      setStatus("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function openFile(p: string) {
    if (workbenchMode) {
      window.crackedcodeWorkbench!.post({ command: "open-file", path: p });
      return;
    }
    if (tabsRef.current.find((t) => t.path === p)) {
      setActiveFile(p);
      setEditorOpen(true);
      setPanel("files");
      setQuickOpen(false);
      requestAnimationFrame(() => editorRef.current?.focus());
      return;
    }
    try {
      const f = await api(
        "/file?path=" +
          encodeURIComponent(p) +
          (chatRef.current ? "&session=" + chatRef.current.id : ""),
      );
      setTabs((t) => [...t, { ...f, saved: f.content }]);
      setActiveFile(p);
      setEditorOpen(true);
      setPanel("files");
      setQuickOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function saveCurrent() {
    const f = tabsRef.current.find((t) => t.path === activeFile);
    if (!f) return;
    try {
      const result = await post("/file", {
        sessionId: chatRef.current?.id,
        path: f.path,
        content: f.content,
        hash: f.hash,
      });
      setTabs((ts) =>
        ts.map((t) =>
          t.path === f.path
            ? { ...t, saved: result.content, hash: result.hash }
            : t,
        ),
      );
      setTreeVersion((v) => v + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function closeFile(p: string) {
    const f = tabs.find((t) => t.path === p);
    if (
      f?.content !== f?.saved &&
      !window.confirm("Discard changes to " + base(p) + "?")
    )
      return;
    const remaining = tabs.filter((t) => t.path !== p);
    setTabs(remaining);
    if (activeFile === p) setActiveFile(remaining.at(-1)?.path || "");
  }
  async function chooseFolder() {
    if (busy) return;
    if (changed && !window.confirm("Discard unsaved file changes?")) return;
    if (window.crackedcode) {
      const p = await window.crackedcode.chooseFolder();
      if (p) await switchFolder(p);
    } else {
      setFolderPath(workspace);
      setFolderDialog(true);
    }
  }
  async function switchFolder(p: string) {
    try {
      await post("/workspace", { path: p });
      setChat(null);
      localStorage.removeItem("crackedcode.lastSession");
      setActivities([]);
      setTabs([]);
      setActiveFile("");
      setTreeVersion((v) => v + 1);
      setFolderDialog(false);
      await refreshSessions();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function load(m: Model) {
    if (busy || loadingModel) return;
    setLoadingModel(m.id);
    setSelectedModel(m.id);
    setPicker(false);
    try {
      await post("/models/load", { id: m.id });
      setActiveModel(m.id);
      await refreshModels();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingModel("");
    }
  }
  async function send(e?: React.FormEvent, resumeTaskId?:string) {
    e?.preventDefault();
    const text=resumeTaskId?"Continue the saved task from current disk state. Finish pending work and verify with checks.":prompt.trim();
    if (!text || busy || loadingModel || !selectedModel) return;
    setBusy(true);
    let s = chat;
    if (!s) {
      try {
        s = await post<Chat>("/sessions");
        setChat(s);
      } catch (e) {
        setError((e as Error).message);
        setBusy(false);
        return;
      }
    }
    setPrompt("");
    setBusy(true);
    setError("");
    setStatus("Connecting");
    setPendingApproval(null);
    try {
      const response = await fetch("/api/agent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Crackedcode-Client": clientToken,
        },
        body: JSON.stringify({
          sessionId: s.id,
          resumeTaskId,
          prompt: text,
          modelId: selectedModel,
          mode,
          contextFile: activeFile || undefined,
        }),
      });
      if (!response.ok) {
        const d = await response.json();
        throw new Error(d.error || "Response failed");
      }
      const reader = response.body!.getReader(),
        decoder = new TextDecoder();
      let buffer = "";
      const event = (v: any) => {
        if (v.type === "user")
          setChat((c) =>
            c
              ? {
                  ...c,
                  title: c.title === "New chat" ? text.slice(0, 52) : c.title,
                  messages: [...c.messages, v.message],
                }
              : c,
          );
        if(v.type==="task")setChat(c=>c?{...c,tasks:[...(c.tasks||[]).filter(t=>t.id!==v.task.id),v.task]}:c);
        if (v.type === "status") setStatus(v.text);
        if (v.type === "thinking") setStatus("Thinking");
        if (v.type === "message-start") setDraft(v.message);
        if (v.type === "token") {
          setStatus("Writing");
          setDraft((d) => (d ? { ...d, content: d.content + v.text } : d));
        }
        if (v.type === "message-end") {
          if (v.message.content)
            setChat((c) =>
              c ? { ...c, messages: [...c.messages, v.message] } : c,
            );
          setDraft(null);
        }
        if (["tool", "proposal", "approval"].includes(v.type)) {
          setActivities((a) => [
            ...a.filter(
              (old) =>
                !(
                  v.type === "tool" &&
                  old.type === "tool" &&
                  old.id === v.id
                ) &&
                !(
                  v.type === "proposal" &&
                  old.type === "proposal" &&
                  old.proposal?.id === v.proposal?.id
                ),
            ),
            v,
          ]);
          if (v.type === "tool")
            setStatus(
              v.status === "running" ? v.name.replaceAll("_", " ") : "Thinking",
            );
        }
        if (v.type === "approval") {
          setPendingApproval(v);
          setStatus("Approval required");
        }
        if (v.type === "proposal") {
          setReview(v.proposal);
          setEditorOpen(true);
          if (!workbenchMode) setPanel("changes");
        }
        if (v.type === "terminal") {
          setTerminal((t) => (t + v.text).slice(-30000));
          setPanel("terminal");
          setEditorOpen(true);
        }
        if (v.type === "preview") {
          setPreview(v);
          if (workbenchMode)
            window.crackedcodeWorkbench!.post({
              command: "preview",
              payload: v,
            });
          else {
            setEditorOpen(true);
            setPanel("preview");
          }
        }
        if (v.type === "error") {
          setChat((c) =>
            c
              ? {
                  ...c,
                  messages: [
                    ...c.messages,
                    {
                      id: crypto.randomUUID(),
                      role: "error",
                      turnId: v.turnId,
                      content: v.text,
                      createdAt: Date.now(),
                    },
                  ],
                }
              : c,
          );
          setStatus("");
        }
        if (v.type === "done") setStatus("");
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let n;
        while ((n = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, n);
          buffer = buffer.slice(n + 1);
          if (line.startsWith("data: ")) event(JSON.parse(line.slice(6)));
        }
      }
    } catch (e) {
      setError((e as Error).message);
      setPrompt(text);
    } finally {
      setDraft(null);
      setPendingApproval(null);
      setStatus("");
      try {
        await refreshSessions();
        await refreshModels();
        const latest = await api<Chat>("/sessions/" + s.id);
        setChat(latest);
        setActivities(
          (latest.events || []).filter((e) => e.type !== "terminal"),
        );
      } finally {
        setBusy(false);
      }
    }
  }
  async function rollbackCodingTask(id:string){
    setBusy(true);setError("");try{const paths=chat?.tasks?.find(t=>t.id===id)?.changes.map(c=>c.path)||[];if(tabs.some(t=>paths.includes(t.path)&&t.content!==t.saved))throw Error("Save or revert unsaved files before restoring this checkpoint");await post("/tasks/rollback",{id});if(chat){const latest=await api<Chat>("/sessions/"+chat.id);setChat(latest);}setTreeVersion(v=>v+1);}
    catch(e){setError((e as Error).message);if(chat)setChat(await api<Chat>("/sessions/"+chat.id));}finally{setBusy(false);}
  }
  async function approve(accept: boolean) {
    if (!pendingApproval) return;
    try {
      await post("/approval", { id: pendingApproval.id, accept });
      setPendingApproval(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function decideProposal(accept: boolean) {
    if (!review) return;
    const open = tabsRef.current.find((t) => t.path === review.path);
    if (
      accept &&
      open &&
      open.content !== open.saved &&
      !window.confirm(
        "Applying this change will discard unsaved edits to " +
          review.path +
          ". Continue?",
      )
    )
      return;
    try {
      const p = await post("/proposal", { id: review.id, accept });
      setReview(p);
      setActivities((as) =>
        as.map((a) => (a.proposal?.id === p.id ? { ...a, proposal: p } : a)),
      );
      if (accept) {
        setTreeVersion((v) => v + 1);
        const f = await api(
          "/file?path=" +
            encodeURIComponent(p.path) +
            (chat ? "&session=" + chat.id : ""),
        );
        setTabs((ts) =>
          ts.map((t) => (t.path === p.path ? { ...f, saved: f.content } : t)),
        );
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function previewPage(e: React.FormEvent) {
    e.preventDefault();
    setPreviewBusy(true);
    try {
      const v = await post("/preview", { url: previewURL });
      setPreview(v);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPreviewBusy(false);
    }
  }
  async function setNetwork(settings: {
    network?: NetworkMode;
    approveWeb?: boolean;
  }) {
    try {
      const b = await post("/settings", settings);
      setBoot((v: any) => ({ ...v, ...b }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function deleteChat(s: Chat) {
    if (busy || !window.confirm("Delete “" + s.title + "”?")) return;
    try {
      await api("/sessions/" + s.id, { method: "DELETE" });
      if (chat?.id === s.id) {
        setChat(null);
        setActivities([]);
        setTabs([]);
        setActiveFile("");
      }
      await refreshSessions();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function openQuick() {
    setQuickOpen(true);
    setFileQuery("");
    try {
      const entries: Entry[] = [];
      async function walk(p: string, depth = 0) {
        if (depth > 5 || entries.length > 400) return;
        const d = await api(
          "/tree?path=" +
            encodeURIComponent(p) +
            (chatRef.current ? "&session=" + chatRef.current.id : ""),
        );
        for (const e of d.entries) {
          if (e.directory) await walk(e.path, depth + 1);
          else entries.push(e);
        }
      }
      await walk("");
      setQuickFiles(entries);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (workbenchMode) return;
      if (library || folderDialog || quickOpen) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "s") {
        e.preventDefault();
        saveCurrent();
      }
      if (e.key === "p") {
        e.preventDefault();
        openQuick();
      }
      if (e.key === "n") {
        e.preventDefault();
        startChat();
      }
      if (e.key === "b") {
        e.preventDefault();
        setSidebar((v) => !v);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [activeFile, chat, changed, library, folderDialog, quickOpen]);
  useEffect(() => {
    if (!workbenchMode) return;
    const listener = (event: Event) => {
      const m = (event as CustomEvent).detail;
      if (m.command === "focus") textarea.current?.focus();
      if (m.command === "new-chat") startChat();
      if (m.command === "open-session") openChat(m.id);
      if (m.command === "models") openLibrary();
      if (m.command === "close-models") setLibrary(false);
      if (m.command === "model-loading") setLoadingModel(m.id || "");
      if (m.command === "select-model") {
        setSelectedModel(m.id);
        refreshModels();
      }
      if (m.command === "context") setActiveFile(m.context?.relativePath || "");
      if (m.command === "selection") {
        setActiveFile(m.path);
        setPrompt(
          (p) =>
            p +
            (p ? "\n\n" : "") +
            `Selected code from ${m.path}:\n\`\`\`\n${m.text}\n\`\`\``,
        );
        textarea.current?.focus();
      }
    };
    window.addEventListener("crackedcode-command", listener);
    return () => window.removeEventListener("crackedcode-command", listener);
  }, [chat, busy, changed, workspace, workbenchMode]);
  const proposals = activities
    .filter((a) => a.type === "proposal")
    .map((a) => a.proposal!);
  const renderedMessages = chat?.messages || [];
  const activityGroups = groupActivities(renderedMessages, activities);
  const openProposal = (proposal: Proposal) => {
    setReview(proposal);
    setPanel("changes");
    setEditorOpen(true);
  };
  return (
    <div
      className={
        "app " +
        (workbenchMode ? "workbench-embedded " : "") +
        (!sidebar ? "sidebar-hidden" : "") +
        (!editorOpen ? " editor-hidden" : " editor-visible")
      }
    >
      <header className="titlebar">
        <div className="window-controls" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <button
          className="brand"
          onClick={() => setSidebar((v) => !v)}
          title="Toggle sidebar"
        >
          <Code2 size={16} />
          <span>crackedcode</span>
        </button>
        <div className="titlebar-project">
          <Folder size={12} />
          <span>{base(workspace) || "crackedcode"}</span>
        </div>
        <div className="titlebar-actions">
          <IconButton
            title="Toggle sidebar (⌘B)"
            onClick={() => setSidebar((v) => !v)}
            active={sidebar}
          >
            <PanelLeft size={15} />
          </IconButton>
          <IconButton
            title="Toggle editor"
            onClick={() => setEditorOpen((v) => !v)}
            active={editorOpen}
          >
            <Columns2 size={15} />
          </IconButton>
        </div>
      </header>
      <aside className="sidebar">
        <div className="sidebar-top">
          <button className="new-chat" onClick={startChat} disabled={busy}>
            <SquarePen size={15} />
            <span>New chat</span>
            <kbd>⌘ N</kbd>
          </button>
        </div>
        <div className="sidebar-label">
          <span>Chats</span>
          <IconButton
            title="Search chats"
            active={searchOpen}
            onClick={() => setSearchOpen((v) => !v)}
          >
            <Search size={14} />
          </IconButton>
        </div>
        {searchOpen && (
          <label className="sidebar-search">
            <Search size={13} />
            <input
              autoFocus
              placeholder="Search chats"
              value={chatFilter}
              onChange={(e) => setChatFilter(e.target.value)}
            />
          </label>
        )}
        <nav className="chat-history" aria-label="Chat history">
          {sessions
            .filter((s) =>
              s.title.toLowerCase().includes(chatFilter.toLowerCase()),
            )
            .map((s) => (
              <div
                className={
                  "history-row " + (chat?.id === s.id ? "selected" : "")
                }
                key={s.id}
              >
                <button
                  className="history-select"
                  onClick={() => openChat(s.id)}
                  disabled={busy}
                  title={s.title}
                >
                  <MessageSquare size={14} />
                  <span>{s.title}</span>
                </button>
                <button
                  className="history-delete"
                  onClick={() => deleteChat(s)}
                  title={"Delete " + s.title}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          {!sessions.length && (
            <span className="history-empty">No chats yet</span>
          )}
        </nav>
        <div className="sidebar-bottom">
          <button className="sidebar-item" onClick={() => openLibrary()}>
            <HardDrive size={15} />
            <span>Models</span>
            <span className="count">{models.length}</span>
          </button>
          <button
            className="workspace-button"
            onClick={chooseFolder}
            disabled={busy}
            title={workspace}
          >
            <span className="workspace-avatar">
              <Folder size={16} />
            </span>
            <span>
              <strong>{base(workspace) || "Open folder"}</strong>
              <small>
                {workspace
                  .replace(/^\/Users\/[^/]+/, "~")
                  .replace(/\/[^/]+$/, "")}
              </small>
            </span>
            <ChevronsUpDown size={13} />
          </button>
        </div>
      </aside>
      <main className="chat-pane">
        <div className="pane-heading">
          <div className="chat-heading">
            <MessageSquare size={14} />
            <span>{chat?.title || "New chat"}</span>
          </div>
          <div className="heading-actions">
            <IconButton title="New chat" disabled={busy} onClick={startChat}>
              <Plus size={16} />
            </IconButton>
            <IconButton title="Model settings" onClick={() => openLibrary()}>
              <SlidersHorizontal size={15} />
            </IconButton>
          </div>
        </div>
        <div className="conversation" ref={scroll}>
          {!renderedMessages.length && !busy ? (
            <div className="empty-chat">
              <div className="empty-mark">
                <Code2 size={33} strokeWidth={1.35} />
              </div>
              <h1>New chat</h1>
              <div className="starter-actions">
                <button
                  onClick={() => {
                    setPrompt(
                      "Explore this project and explain its structure.",
                    );
                    textarea.current?.focus();
                  }}
                >
                  <FolderOpen size={14} />
                  Explore project
                  <ArrowUpRight size={12} />
                </button>
                <button
                  onClick={() => {
                    setPrompt(
                      activeFile
                        ? "Review " +
                            activeFile +
                            " for bugs and suggest improvements."
                        : "Inspect this project and identify one concrete issue worth fixing.",
                    );
                    textarea.current?.focus();
                  }}
                >
                  <Search size={14} />
                  Review code
                  <ArrowUpRight size={12} />
                </button>
              </div>
            </div>
          ) : (
            <div className="message-list">
              {renderedMessages.map((m) => (
                <div className="chat-entry" key={m.id}>
                  <article className={"message " + m.role}>
                    {m.role === "user" ? (
                      <>
                        <div className="user-content">
                          {m.contextFile && (
                            <div className="message-context">
                              <FileCode2 size={12} />
                              {base(m.contextFile)}
                            </div>
                          )}
                          {m.content}
                        </div>
                      </>
                    ) : m.role === "error" ? (
                      <div className="message-error">
                        <AlertCircle size={14} />
                        <span>
                          {m.content}
                          <time
                            dateTime={new Date(m.createdAt).toISOString()}
                            title="Saved error"
                          >
                            {new Date(m.createdAt).toLocaleString(undefined, {
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </time>
                        </span>
                      </div>
                    ) : (
                      <>
                        <div className="assistant-label">
                          <Code2 size={15} />
                          <span>crackedcode</span>
                          <button
                            title="Copy response"
                            onClick={() => copyText(m.content)}
                          >
                            <Copy size={12} />
                          </button>
                        </div>
                        <div className="markdown">
                          <Markdown text={m.content} />
                        </div>
                        {m.interrupted && (
                          <span className="muted">Stopped</span>
                        )}
                      </>
                    )}
                  </article>
                  {m.role==="user"&&chat?.tasks?.filter(t=>t.turnIds[0]===m.id).map(task=><TaskPanel key={task.id} task={task} busy={busy||!!prompt.trim()} onResume={id=>send(undefined,id)} onRollback={rollbackCodingTask}/>)}
                  {m.role === "user" && activityGroups.has(m.id) && (
                    <TurnActivity
                      activities={activityGroups.get(m.id)!}
                      onReview={openProposal}
                    />
                  )}
                </div>
              ))}
              {draft?.content && (
                <article className="message assistant">
                  <div className="assistant-label">
                    <Code2 size={15} />
                    <span>crackedcode</span>
                  </div>
                  <div className="markdown">
                    <Markdown text={draft.content} />
                  </div>
                </article>
              )}
              {busy && (
                <div className="working">
                  <LoaderCircle size={13} className="spin" />
                  <span>{status || "Working"}</span>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="composer-area">
          {!busy&&chat?.tasks?.slice(-1).filter(t=>["interrupted","stopped","needs-fix","rollback-interrupted"].includes(t.status)).map(t=><div className="task-recovery" key={t.id}><span>{t.status==="rollback-interrupted"?"Rollback interrupted":"Task "+t.status.replaceAll("-"," ")}</span><button disabled={!!prompt.trim()} onClick={()=>t.status==="rollback-interrupted"?rollbackCodingTask(t.id):send(undefined,t.id)}>{t.status==="rollback-interrupted"?"Resume rollback":"Resume task"}</button></div>)}
          {workbenchMode && review && (
            <div className="native-review">
              <button
                onClick={() =>
                  window.crackedcodeWorkbench!.post({
                    command: "review",
                    id: review.id,
                  })
                }
              >
                <FileCode2 size={13} />
                <span>{review.path}</span>
              </button>
              {review.status === "pending" ? (
                <>
                  <button
                    className="secondary small"
                    onClick={() => decideProposal(false)}
                  >
                    Reject
                  </button>
                  <button
                    className="primary small"
                    onClick={() => decideProposal(true)}
                  >
                    <Check size={12} />
                    Apply
                  </button>
                </>
              ) : (
                <small>{review.status}</small>
              )}
            </div>
          )}

          {pendingApproval && (
            <div className="approval-card">
              <div>
                {pendingApproval.web ? (
                  <Globe size={14} />
                ) : (
                  <Terminal size={14} />
                )}
                {pendingApproval.web && (
                  <span className="approval-kind">
                    {pendingApproval.web === "search" ? "Search" : "Open"}
                    {pendingApproval.network === "private"
                      ? " over Tor"
                      : " directly"}
                  </span>
                )}
                <code>{pendingApproval.command}</code>
              </div>
              <div className="approval-actions">
                <button
                  className="secondary small"
                  onClick={() => approve(false)}
                >
                  Decline
                </button>
                <button className="primary small" onClick={() => approve(true)}>
                  {pendingApproval.web ? (
                    <>
                      <ArrowUpRight size={12} />
                      Send
                    </>
                  ) : (
                    <>
                      <Play size={12} />
                      Run once
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
          {activeFile && (
            <button
              className="context-chip"
              onClick={() => {
                setPanel("files");
                setEditorOpen(true);
              }}
            >
              <FileIcon name={activeFile} size={12} />
              {base(activeFile)}
              <span>Current file</span>
            </button>
          )}
          <form
            className={"composer " + (busy ? "is-running" : "")}
            onSubmit={send}
          >
            <textarea
              ref={textarea}
              aria-label="Message crackedcode"
              placeholder="Ask, plan, build…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="composer-toolbar">
              <div className="composer-left">
                <div className="popover-anchor">
                  <button
                    className="mode-button"
                    type="button"
                    onClick={() => setModePicker((v) => !v)}
                  >
                    <Code2 size={13} />
                    {mode === "agent" ? "Agent" : "Ask"}
                    <ChevronDown size={11} />
                  </button>
                  {modePicker && (
                    <div className="mode-menu">
                      <button
                        type="button"
                        onClick={() => {
                          setMode("agent");
                          setModePicker(false);
                        }}
                      >
                        <Code2 size={14} />
                        Agent{mode === "agent" && <Check size={13} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMode("ask");
                          setModePicker(false);
                        }}
                      >
                        <MessageSquare size={14} />
                        Ask{mode === "ask" && <Check size={13} />}
                      </button>
                    </div>
                  )}
                </div>
                <div className="popover-anchor model-anchor">
                  <button
                    className="model-button"
                    type="button"
                    onClick={() => {
                      setPicker((v) => !v);
                      setModelFilter("");
                    }}
                    disabled={busy || !!loadingModel}
                  >
                    {loadingModel ? (
                      <LoaderCircle size={12} className="spin" />
                    ) : (
                      <span
                        className={
                          "model-dot " +
                          (activeModel === selectedModel ? "loaded" : "")
                        }
                      />
                    )}
                    <ModelName model={chosen} />
                    <ChevronDown size={11} />
                  </button>
                  {picker && (
                    <div className="model-picker">
                      <label className="picker-search">
                        <Search size={13} />
                        <input
                          autoFocus
                          placeholder="Search downloaded models"
                          value={modelFilter}
                          onChange={(e) => setModelFilter(e.target.value)}
                        />
                      </label>
                      <div className="picker-caption">Downloaded</div>
                      <div className="picker-models">
                        {models
                          .filter((m) =>
                            m.name
                              .toLowerCase()
                              .includes(modelFilter.toLowerCase()),
                          )
                          .map((m) => (
                            <button
                              type="button"
                              disabled={!m.compatible}
                              key={m.id}
                              title={m.unavailable || m.filename}
                              onClick={() => load(m)}
                            >
                              <HardDrive size={13} />
                              <span>
                                <strong>{m.name}</strong>
                                <small>
                                  {m.format} · {size(m.size)}
                                  {!m.compatible
                                    ? " · " + (m.unavailable || "Unavailable")
                                    : ""}
                                </small>
                              </span>
                              {selectedModel === m.id && <Check size={13} />}
                            </button>
                          ))}
                      </div>
                      <button
                        className="picker-manage"
                        type="button"
                        onClick={() => {
                          setPicker(false);
                          openLibrary();
                        }}
                      >
                        <Settings2 size={13} />
                        Manage models
                        <ArrowUpRight size={12} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
              <div className="composer-right">
                <NetworkControl
                  boot={boot}
                  open={networkMenu}
                  setOpen={setNetworkMenu}
                  disabled={busy}
                  onChange={setNetwork}
                  onStatus={(tor) => setBoot((v: any) => ({ ...v, tor }))}
                />
                {busy ? (
                  <button
                    type="button"
                    className="send-button stop"
                    aria-label="Stop response"
                    onClick={() => post("/agent/stop")}
                  >
                    <Square size={13} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send-button"
                    type="submit"
                    aria-label="Send message"
                    disabled={
                      !prompt.trim() || !selectedModel || !!loadingModel
                    }
                  >
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </div>
          </form>
          <div className="composer-footnote">
            <span>
              {loadingModel
                ? modelSetup?.status === "downloading"
                  ? `Downloading MLX tools ${Math.min(100, Math.round((modelSetup.received / modelSetup.size) * 100))}%`
                  : modelSetup?.status === "installing"
                    ? "Installing MLX tools"
                    : "Loading model"
                : activeModel === selectedModel && activeModel
                  ? "Local model connected"
                  : chosen
                    ? "Local inference"
                    : "Choose a local model"}
            </span>
            <span>
              ↵ Send <span className="separator">·</span> ⇧↵ New line
            </span>
          </div>
        </div>
      </main>
      {!workbenchMode && (
        <section className="editor-pane">
          <div className="pane-heading editor-heading">
            <div className="editor-section-tabs">
              {[
                { id: "files", icon: <Code2 size={13} />, label: "Editor" },
                {
                  id: "changes",
                  icon: <GitCompareArrows size={13} />,
                  label: "Changes",
                },
                {
                  id: "terminal",
                  icon: <Terminal size={13} />,
                  label: "Terminal",
                },
                { id: "preview", icon: <Globe size={13} />, label: "Preview" },
              ].map((t) => (
                <button
                  key={t.id}
                  className={panel === t.id ? "selected" : ""}
                  onClick={() => setPanel(t.id)}
                  title={t.label}
                >
                  {t.icon}
                  <span>{t.label}</span>
                  {t.id === "changes" &&
                    proposals.filter((p) => p.status === "pending").length >
                      0 && (
                      <i>
                        {proposals.filter((p) => p.status === "pending").length}
                      </i>
                    )}
                </button>
              ))}
            </div>
            <IconButton
              title="Close editor"
              onClick={() => setEditorOpen(false)}
            >
              <X size={15} />
            </IconButton>
          </div>
          {panel === "files" ? (
            <>
              <div className="editor-tabs">
                <div className="file-tabs">
                  {tabs.map((t) => (
                    <div
                      className={
                        "file-tab " + (activeFile === t.path ? "selected" : "")
                      }
                      key={t.path}
                    >
                      <button onClick={() => setActiveFile(t.path)}>
                        <FileIcon name={t.path} size={13} />
                        <span>{base(t.path)}</span>
                        {t.content !== t.saved && <i className="dirty-dot" />}
                      </button>
                      <button
                        title={"Close " + base(t.path)}
                        onClick={() => closeFile(t.path)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
                <IconButton title="Find file (⌘P)" onClick={openQuick}>
                  <Search size={14} />
                </IconButton>
                <IconButton
                  title="Toggle explorer"
                  active={explorer}
                  onClick={() => setExplorer((v) => !v)}
                >
                  <PanelRight size={14} />
                </IconButton>
              </div>
              <div className="editor-body">
                {explorer && (
                  <aside className="explorer">
                    <div className="explorer-heading">
                      <span>{base(workspace)}</span>
                      <IconButton
                        title="Refresh files"
                        onClick={() => setTreeVersion((v) => v + 1)}
                      >
                        <RefreshCw size={11} />
                      </IconButton>
                    </div>
                    <Tree
                      sessionId={chat?.id}
                      refresh={treeVersion}
                      onOpen={openFile}
                      selected={activeFile}
                    />
                  </aside>
                )}
                <div className="code-editor">
                  {file ? (
                    <>
                      <div className="breadcrumbs">
                        <span>{base(workspace)}</span>
                        <ChevronRight size={11} />
                        <span>{file.path}</span>
                        <button
                          onClick={saveCurrent}
                          disabled={file.content === file.saved}
                          title="Save file (⌘S)"
                        >
                          {file.content === file.saved ? (
                            <Check size={12} />
                          ) : (
                            <>
                              <span>Save</span>
                              <CornerDownLeft size={11} />
                            </>
                          )}
                        </button>
                      </div>
                      <Editor
                        path={workspace + "/" + file.path}
                        language={language(file.path)}
                        value={file.content}
                        theme="crackedcode"
                        onMount={(editor) => {
                          editorRef.current = editor;
                          editor.focus();
                        }}
                        onChange={(value) =>
                          setTabs((ts) =>
                            ts.map((t) =>
                              t.path === activeFile
                                ? { ...t, content: value || "" }
                                : t,
                            ),
                          )
                        }
                        options={{
                          fontFamily:
                            "SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                          fontSize: 12,
                          lineHeight: 21,
                          minimap: { enabled: false },
                          padding: { top: 16, bottom: 20 },
                          scrollBeyondLastLine: false,
                          wordWrap: "on",
                          renderLineHighlight: "line",
                          lineNumbersMinChars: 3,
                          overviewRulerLanes: 0,
                          hideCursorInOverviewRuler: true,
                          automaticLayout: true,
                          tabSize: 2,
                          bracketPairColorization: { enabled: true },
                          smoothScrolling: true,
                        }}
                        loading={
                          <div className="editor-loading">
                            <LoaderCircle size={16} className="spin" />
                          </div>
                        }
                      />
                    </>
                  ) : (
                    <div className="editor-empty">
                      <Code2 size={36} strokeWidth={1} />
                      <button className="open-file-action" onClick={openQuick}>
                        Open a file<kbd>⌘ P</kbd>
                      </button>
                      <button
                        className="open-file-action"
                        onClick={chooseFolder}
                      >
                        Open folder
                        <FolderOpen size={13} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : panel === "changes" ? (
            <div className="changes-panel">
              {review ? (
                <>
                  <div className="review-header">
                    <FileIcon name={review.path} size={14} />
                    <span>{review.path}</span>
                    {review.status === "pending" ? (
                      <>
                        <button
                          className="secondary small"
                          onClick={() => decideProposal(false)}
                        >
                          Reject
                        </button>
                        <button
                          className="primary small"
                          onClick={() => decideProposal(true)}
                        >
                          <Check size={12} />
                          Apply
                        </button>
                      </>
                    ) : (
                      <small>{review.status}</small>
                    )}
                  </div>
                  <ReviewEditor
                    key={review.id}
                    review={review}
                    language={language(review.path)}
                  />
                </>
              ) : (
                <div className="panel-empty">
                  <GitCompareArrows size={27} strokeWidth={1.2} />
                  <span>No proposed changes</span>
                </div>
              )}
            </div>
          ) : panel === "terminal" ? (
            <div className="terminal-panel">
              <div className="terminal-header">
                <Terminal size={13} />
                <span>Agent commands</span>
                <button title="Clear terminal" onClick={() => setTerminal("")}>
                  <Trash2 size={12} />
                </button>
              </div>
              {terminal ? (
                <pre>{terminal}</pre>
              ) : (
                <div className="panel-empty">
                  <Terminal size={27} strokeWidth={1.2} />
                  <span>No command output</span>
                </div>
              )}
            </div>
          ) : (
            <div className="preview-panel">
              <form className="preview-address" onSubmit={previewPage}>
                <Globe size={13} />
                <input
                  aria-label="Preview URL"
                  value={previewURL}
                  onChange={(e) => setPreviewURL(e.target.value)}
                  placeholder="http://localhost:3000"
                />
                <button disabled={previewBusy} title="Open preview">
                  {previewBusy ? (
                    <LoaderCircle size={14} className="spin" />
                  ) : (
                    <ArrowUpRight size={14} />
                  )}
                </button>
              </form>
              {preview ? (
                <>
                  <div className="preview-caption">
                    {preview.title}
                    <span>{preview.url}</span>
                  </div>
                  <div className="preview-image">
                    <img
                      src={preview.image}
                      alt={"Browser screenshot of " + preview.url}
                    />
                  </div>
                </>
              ) : (
                <div className="panel-empty">
                  <Globe size={27} strokeWidth={1.2} />
                  <span>Open a website</span>
                </div>
              )}
            </div>
          )}
        </section>
      )}
      <footer className="statusbar">
        <div>
          <span className="status-dot" />
          <span>{boot?.hardware?.cpu || "Local workspace"}</span>
          <span className="status-divider" />
          <span>
            {boot?.hardware?.memoryGB ? boot.hardware.memoryGB + " GB" : ""}
          </span>
        </div>
        <div>
          {file && (
            <>
              <span>{language(file.path)}</span>
              <span>UTF-8</span>
            </>
          )}
          <button onClick={() => openLibrary()}>
            <HardDrive size={11} />
            {models.filter((m) => m.compatible).length} local models
          </button>
        </div>
      </footer>
      {error && (
        <div className="toast" role="alert">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}
      {library && (
        <ModelLibrary
          models={models}
          needsSelection={!selectedModel}
          hardware={boot?.hardware}
          active={activeModel}
          loading={loadingModel}
          setup={modelSetup}
          offline={boot?.offline}
          onClose={() => setLibrary(false)}
          onLoad={load}
          onRefresh={refreshModels}
        />
      )}
      {folderDialog && (
        <div className="modal-backdrop">
          <form
            className="small-dialog"
            role="dialog"
            aria-label="Open folder"
            onSubmit={(e) => {
              e.preventDefault();
              switchFolder(folderPath);
            }}
          >
            <header>
              <h2>Open folder</h2>
              <IconButton title="Close" onClick={() => setFolderDialog(false)}>
                <X size={16} />
              </IconButton>
            </header>
            <input
              autoFocus
              aria-label="Folder path"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
            />
            <button className="primary">Open folder</button>
          </form>
        </div>
      )}
      {quickOpen && (
        <div
          className="modal-backdrop quick-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setQuickOpen(false);
          }}
        >
          <section className="quick-open" role="dialog" aria-label="Find file">
            <label className="search-field">
              <Search size={16} />
              <input
                autoFocus
                aria-label="Find file"
                placeholder="Find a file…"
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
              />
              <kbd>esc</kbd>
            </label>
            <div>
              {quickFiles
                .filter((f) =>
                  f.path.toLowerCase().includes(fileQuery.toLowerCase()),
                )
                .slice(0, 40)
                .map((f) => (
                  <button key={f.path} onClick={() => openFile(f.path)}>
                    <FileIcon name={f.name} size={14} />
                    <span>{f.name}</span>
                    <small>{f.path}</small>
                  </button>
                ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
