import LibrarySelect from "./LibrarySelect";
import { useEffect, useRef, useState } from "react";
import {
  UserRound,
  Search,
  RefreshCw,
  Download,
  X,
  ExternalLink,
  Pause,
  Play,
  Check,
  Code2,
  ImageIcon,
  Film,
  Layers,
  Trash2,
} from "lucide-react";
import { api, post, formatBytes as bytes, type Model } from "./api";
const host = (command: string, data: object = {}) =>
  window.crackedcodeWorkbench?.post({ command, ...data });
// Coding weights this computer cannot run; setting them up can only fail.
const unusable = (m: any) =>
  ["GGUF", "MLX"].includes(m.format) &&
  ["unsupported", "incomplete", "too-large", "disk"].includes(
    m.compatibility?.status,
  );
const tooBig = (m: any) =>
  unusable(m) || ["too-large", "disk"].includes(m.compatibility?.status);
type Size = {
  filename: string;
  size: number;
  bits: number | null;
  memoryGB: number;
  unavailable: string | null;
};
const sizeName = ({ filename, bits }: Size) => {
  const code = filename.match(
    /(?:^|[-_./])(I?Q\d\w*|(?:MX)?FP\d+\w*|B?F(?:16|32))(?=[-.])/i,
  )?.[1];
  return bits && code ? `${bits}-bit (${code})` : filename;
};
function DeleteButton(props: {
  kind: "model" | "files" | "media";
  id: string;
  name: string;
  size: number;
}) {
  return (
    <button
      className="library-icon"
      title="Delete"
      aria-label={"Delete " + props.name}
      onClick={() => host("library-delete", { item: props })}
    >
      <Trash2 size={13} />
    </button>
  );
}
function AccessActions({ repo }: { repo: string }) {
  return (
    <div className="library-actions">
      <button onClick={() => host("library-account")}>
        Connect Hugging Face
      </button>
      <button onClick={() => host("library-token-page")}>
        Get a read token
      </button>
      <button onClick={() => host("library-source", { repo })}>
        Request access
      </button>
    </div>
  );
}
function MediaRequirements({ requirements }: { requirements: any[] }) {
  return (
    <dl className="library-requirements">
      {requirements?.map((r) => (
        <div key={r.id} data-status={r.status}>
          <dt>
            {r.label}
            <span>
              {
                (
                  {
                    met: "Ready",
                    missing: "Install needed",
                    blocked: "Unavailable",
                    unknown: "Unverified",
                  } as Record<string, string>
                )[r.status]
              }
            </span>
          </dt>
          <dd>
            {r.detail}
            {r.repairApp && (
              <button onClick={() => host("library-reinstall")}>
                <ExternalLink size={13} /> Reinstall crackedcode
              </button>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
export default function ModelLibrary() {
  const [tab, setTab] = useState("installed"),
    [refreshVersion, setRefreshVersion] = useState(0),
    [models, setModels] = useState<Model[]>([]),
    [active, setActive] = useState(""),
    [loading, setLoading] = useState(""),
    [jobs, setJobs] = useState<any[]>([]),
    [legacy, setLegacy] = useState<any[]>([]),
    [packs, setPacks] = useState<any[]>([]),
    [error, setError] = useState(""),
    [pending, setPending] = useState("");
  const [task, setTask] = useState("coding");
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const [account, setAccount] = useState({ connected: false, session: 0 });
  const [manifest, setManifest] = useState<any>(null);
  const [selectedFile, setSelectedFile] = useState("");
  const [setupNotice, setSetupNotice] = useState("");
  const [blockedRepo, setBlockedRepo] = useState("");
  const [installedType, setInstalledType] = useState("all");
  const [mediaDetail, setMediaDetail] = useState<any>(null),
    [mediaVariant, setMediaVariant] = useState("");
  const [installedQuery, setInstalledQuery] = useState("");
  const [query, setQuery] = useState(""),
    [format, setFormat] = useState("all"),
    [sort, setSort] = useState("popular"),
    [results, setResults] = useState<any[]>([]),
    [fetching, setFetching] = useState(false),
    [fetched, setFetched] = useState(0),
    [cached, setCached] = useState(false),
    [fit, setFit] = useState("all"),
    [source, setSource] = useState("trusted"),
    [limit, setLimit] = useState(24),
    [coverage, setCoverage] = useState<any>(null);
  const [repo, setRepo] = useState<any>(null),
    [variant, setVariant] = useState(""),
    [projector, setProjector] = useState(""),
    [kind, setKind] = useState("GGUF"),
    [plan, setPlan] = useState<any>(null);
  const searchId = useRef(0),
    planId = useRef(0);
  async function refresh() {
    const [m, j, n] = await Promise.all([
      api("/models"),
      api("/model-library/jobs"),
      api("/media/native/status"),
    ]);
    setModels(m.models);
    setActive(m.active?.id || "");
    setLoading(m.loading || "");
    setJobs(j.jobs);
    setAccount({ connected: j.connected, session: j.hubSession });
    setLegacy(m.downloads || []);
    setPacks(n.packs?.filter((p: any) => !p.hidden) || []);
  }
  useEffect(() => {
    let live = true;
    const start = async () => {
      try {
        await refresh();
        host("ready-ui");
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    };
    start();
    const timer = setInterval(() => {
      if (!document.hidden) refresh().catch((e) => setError(e.message));
    }, 2500);
    const focus = () => {
      if (!document.hidden) refresh().catch(() => {});
    };
    document.addEventListener("visibilitychange", focus);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", focus);
    };
  }, []);
  useEffect(() => {
    if (tab !== "discover" || !mediaDetail) return;
    let live = true,
      busy = false;
    const timer = setInterval(async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const next = await post("/model-library/media/repository", {
          repo: mediaDetail.repo,
          revision: mediaDetail.revision,
          task: mediaDetail.task,
        });
        if (live) setMediaDetail(next);
      } catch (e) {
        if (live) setError((e as Error).message);
      } finally {
        busy = false;
      }
    }, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [tab, mediaDetail?.repo, mediaDetail?.revision, mediaDetail?.task]);
  useEffect(() => {
    if (tab !== "discover") return;
    const id = ++searchId.current;
    const timer = setTimeout(async () => {
      setFetching(true);
      setError("");
      try {
        const q = query
          .trim()
          .replace(/^https:\/\/huggingface\.co\//, "")
          .replace(/\/$/, "");
        const d = await api(
          "/model-library/search?" +
            new URLSearchParams({
              q,
              task,
              format,
              sort,
              fresh: refreshVersion ? "1" : "0",
              fit: task === "all" ? "all" : fit,
              source,
              limit: String(limit),
            }),
        );
        if (id !== searchId.current) return;
        const entries = d.entries;
        if (
          (task === "coding" || task === "all") &&
          (task === "all" || fit === "all") &&
          /^[\w.-]+\/[\w.-]+$/.test(q) &&
          !entries.some((m: any) => m.repo === q)
        )
          entries.unshift({
            repo: q,
            format:
              task === "all" ? "Repository" : format === "MLX" ? "MLX" : "GGUF",
          });
        setResults(entries);
        setCoverage(d);
        setFetched(d.fetchedAt);
        setCached(d.cached);
        if (d.errors?.length) setError(d.errors.join("; "));
      } catch (e) {
        if (id === searchId.current) {
          setResults([]);
          setError((e as Error).message);
        }
      } finally {
        if (id === searchId.current) setFetching(false);
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      searchId.current++;
    };
  }, [
    tab,
    query,
    task,
    format,
    sort,
    fit,
    source,
    limit,
    refreshVersion,
    account.session,
  ]);
  useEffect(() => setLimit(24), [query, task, format, sort, fit, source]);
  useEffect(() => {
    planId.current++;
    setRepo(null);
    setPlan(null);
    setMediaDetail(null);
    setManifest(null);
    setBlockedRepo("");
    setPending("");
  }, [task, account.session]);
  useEffect(() => {
    if (tab !== "discover") return;
    const t = setInterval(() => {
      if (!document.hidden) setRefreshVersion((v) => v + 1);
    }, 60000);
    return () => clearInterval(t);
  }, [tab]);
  async function action(key: string, fn: () => Promise<any>) {
    setPending(key);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending("");
    }
  }
  function files(entry: any) {
    const id = ++planId.current;
    setManifest(null);
    setMediaDetail(null);
    setRepo(null);
    setSelectedFile("");
    setBlockedRepo(entry.repo);
    action("files", async () => {
      const data = await post("/model-library/files", {
        repo: entry.repo,
        revision: entry.revision,
      });
      if (id === planId.current) {
        setManifest(data);
        document
          .querySelector(".model-library .library-scroll")
          ?.scrollTo(0, 0);
      }
    });
  }
  function setup(entry: any, filename?: string) {
    setBlockedRepo(entry.repo);
    action("setup", async () => {
      const result = await post("/model-library/setup", {
        repo: entry.repo,
        revision: entry.revision,
        format: entry.format,
        task: entry.task,
        filename,
      });
      setSetupNotice(
        result.source !== entry.repo
          ? entry.repo + " · Using a compatible version from " + result.source
          : "",
      );
      setInstalledType("all");
      setTab(result.installed ? "installed" : "downloads");
    });
  }
  async function details(entry: any) {
    setManifest(null);
    setBlockedRepo(entry.repo);
    if (entry.task === "image" || entry.task === "video") {
      const id = ++planId.current;
      setRepo(null);
      setMediaDetail(null);
      setPending(entry.repo);
      setError("");
      try {
        const d = await post("/model-library/media/repository", {
          repo: entry.repo,
          revision: entry.revision,
          task: entry.task,
        });
        if (id !== planId.current) return;
        setMediaDetail(d);
        setMediaVariant(
          d.variants.find(
            (v: any) => v.filename === entry.compatibility?.filename,
          )?.id ||
            d.variants.find((v: any) => v.compatible)?.id ||
            d.variants[0]?.id ||
            "",
        );
      } catch (e) {
        if (id === planId.current) setError((e as Error).message);
      } finally {
        if (id === planId.current) setPending("");
      }
      return;
    }
    setMediaDetail(null);
    const id = ++planId.current;
    setRepo(null);
    setPlan(null);
    setPending(entry.repo);
    setError("");
    try {
      const d = await api(
        "/model-library/repository?" +
          new URLSearchParams({ repo: entry.repo }),
      );
      if (id !== planId.current) return;
      setRepo(d);
      setKind(
        entry.format === "MLX" && d.mlx
          ? "MLX"
          : d.variants.length
            ? "GGUF"
            : "MLX",
      );
      setVariant(
        d.variants.some(
          (v: any) => v.filename === entry.compatibility?.filename,
        )
          ? entry.compatibility.filename
          : d.variants[0]?.filename || "",
      );
      setProjector(d.projectors.length === 1 ? d.projectors[0] : "");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (id === planId.current) setPending("");
    }
  }
  useEffect(() => {
    if (!repo) return;
    const id = ++planId.current;
    setPlan(null);
    setError("");
    if (repo.gated) {
      setPlan({
        compatible: false,
        unavailable:
          repo.access ||
          "Connect Hugging Face with a read token that can access this repository.",
      });
      return;
    }
    if ((kind === "GGUF" && !variant) || (kind === "MLX" && !repo.mlx)) {
      setPlan({ compatible: false, unavailable: "No supported model files" });
      return;
    }
    setPending("plan");
    post("/model-library/plan", {
      repo: repo.repo,
      revision: repo.revision,
      format: kind,
      ...(kind === "GGUF"
        ? { filename: variant, projector: projector || undefined }
        : {}),
    })
      .then((d) => {
        if (id === planId.current) setPlan(d);
      })
      .catch((e) => {
        if (id === planId.current)
          setPlan({ compatible: false, unavailable: e.message });
      })
      .finally(() => {
        if (id === planId.current) setPending("");
      });
  }, [repo, variant, projector, kind]);
  const transfers = jobs.filter((j) => j.status !== "complete");
  const legacyTransfers = legacy.filter((j) => j.status !== "complete");
  const mediaTransfers = packs.filter(
    (p) => p.download && p.download.status !== "complete" && !p.installed,
  );
  const transferCount =
    transfers.length + legacyTransfers.length + mediaTransfers.length;
  const savedFiles = jobs.filter(
    (j) =>
      j.format === "Files" &&
      j.status === "complete" &&
      installedType === "all" &&
      (j.repo + " " + j.filename)
        .toLowerCase()
        .includes(installedQuery.toLowerCase()),
  );
  const shownModels = models.filter(
    (m) =>
      (installedType === "all" || installedType === "coding") &&
      m.name.toLowerCase().includes(installedQuery.toLowerCase()),
  );
  const packRows = (installed: boolean | "downloads") => (
    <>
      {(installed === "downloads"
        ? mediaTransfers
        : packs.filter(
            (p) =>
              p.installed === installed &&
              (installedType === "all" || p.kind === installedType),
          )
      )
        .filter(
          (p) =>
            tab !== "installed" ||
            p.name.toLowerCase().includes(installedQuery.toLowerCase()),
        )
        .map((p) => (
          <article className="library-item" key={p.id}>
            <strong>{p.name}</strong>
            <div className="library-meta">
              {p.kind === "video" ? "Video" : "Image"} · {bytes(p.size)}
            </div>
            <div className="library-actions">
              {p.installed ? (
                <button
                  disabled={!!pending}
                  onClick={() =>
                    action(p.id, async () => {
                      await post("/media/native/selection", {
                        kind: p.kind,
                        id: p.id,
                      });
                      host("library-media", { kind: p.kind });
                    })
                  }
                >
                  Use in Create
                </button>
              ) : p.download &&
                ["downloading", "verifying", "installing"].includes(
                  p.download.status,
                ) ? (
                <>
                  <progress
                    value={p.download.bytes || 0}
                    max={p.download.runtime ? p.download.size || 1 : p.size}
                  />
                  <button
                    aria-label={"Pause " + p.name}
                    onClick={() =>
                      action(p.id, () =>
                        post("/media/native/pause", { id: p.id }),
                      )
                    }
                  >
                    <Pause size={13} />
                  </button>
                </>
              ) : (
                <button
                  disabled={!p.installable || !!pending}
                  onClick={() =>
                    action(p.id, () =>
                      post("/media/native/install", { id: p.id }),
                    )
                  }
                >
                  <Download size={13} />
                  {p.download?.status === "paused"
                    ? "Resume"
                    : p.download?.status === "error"
                      ? "Retry"
                      : p.filesInstalled
                        ? "Install engine"
                        : "Download"}
                </button>
              )}
              {(p.installed ||
                ["paused", "error"].includes(p.download?.status)) && (
                <DeleteButton
                  kind="media"
                  id={p.id}
                  name={p.name}
                  size={p.installed ? p.size : p.download.bytes || 0}
                />
              )}
            </div>
            {installed === "downloads" && p.download && (
              <small>
                {p.download.runtime ? "Media tools · " : ""}
                {p.download.status} · {bytes(p.download.bytes || 0)} /{" "}
                {bytes(p.download.runtime ? p.download.size || 0 : p.size)}
              </small>
            )}
            {!p.installed && (
              <details className="library-pack-requirements">
                <summary>Requirements</summary>
                <MediaRequirements requirements={p.requirements} />
              </details>
            )}
            {p.download?.error && <div role="alert">{p.download.error}</div>}
          </article>
        ))}
    </>
  );
  function discovered(m: any) {
    const key = m.repo + m.format,
      choices: Size[] = m.compatibility?.choices || [],
      size =
        choices.find((c) => c.filename === sizes[key]) ||
        choices.find((c) => c.filename === m.compatibility.filename),
      memoryGB = size?.memoryGB || m.compatibility?.memoryGB,
      status = size?.unavailable
        ? "too-large"
        : m.compatibility?.status || "unknown",
      reason = size?.unavailable || m.compatibility?.reason;
    return (
      <article className="library-item" key={key}>
        <strong>{m.repo.split("/").at(-1)}</strong>
        <div className="library-publisher">{m.repo.split("/")[0]}</div>
        <div className="library-meta">
          {m.format}
          {m.createdAt
            ? " · " + new Date(m.createdAt).toLocaleDateString()
            : ""}
          {m.downloads
            ? " · " +
              Intl.NumberFormat(undefined, { notation: "compact" }).format(
                m.downloads,
              ) +
              " downloads"
            : ""}
        </div>
        <div className={"library-compatibility " + status}>
          {size?.unavailable && !unusable(m)
            ? "This size won’t fit"
            : m.compatibility?.label || m.task || "Not checked"}
          {memoryGB ? ` · about ${memoryGB} GB of memory` : ""}
        </div>
        {["too-large", "disk", "unsupported", "incomplete"].includes(status) &&
          reason && <small className="library-reason">{reason}</small>}
        {m.trusted === false && (
          <small
            className="library-untrusted"
            title="Not from a trusted publisher. Uploads can be mislabeled or modified copies."
          >
            Unverified publisher
          </small>
        )}
        {choices.length > 1 && !unusable(m) && (
          <LibrarySelect
            aria-label={"Size of " + m.repo}
            value={size?.filename || ""}
            onChange={(e) =>
              setSizes((all) => ({ ...all, [key]: e.target.value }))
            }
          >
            {choices.map((c) => (
              <option key={c.filename} value={c.filename}>
                {sizeName(c)} · {bytes(c.size)}
                {c.unavailable
                  ? " · Won’t fit"
                  : c.filename === m.compatibility.filename
                    ? " · Recommended"
                    : ""}
              </option>
            ))}
          </LibrarySelect>
        )}
        <div className="library-actions library-discover-actions">
          {m.compatibility?.status !== "access" && !unusable(m) && (
            <button
              disabled={!!pending || !!size?.unavailable}
              className="library-primary"
              onClick={() =>
                setup(m, m.format === "GGUF" ? size?.filename : undefined)
              }
            >
              <Download size={13} />
              {pending === "setup" && blockedRepo === m.repo
                ? "Checking…"
                : "Download" + (size ? " · " + bytes(size.size) : "")}
            </button>
          )}
          {task !== "all" && !unusable(m) && (
            <button disabled={!!pending} onClick={() => details(m)}>
              {pending === m.repo
                ? "Loading…"
                : task !== "coding" && m.compatibility?.status !== "fits"
                  ? "View requirements"
                  : "More options"}
            </button>
          )}
          <button disabled={!!pending} onClick={() => files(m)}>
            All files
          </button>
        </div>
      </article>
    );
  }
  return (
    <section className="model-library" aria-label="Model Library">
      <header className="library-top">
        <nav aria-label="Model library sections">
          {["installed", "discover", "downloads"].map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                setSetupNotice("");
                setError("");
              }}
            >
              {t === "installed"
                ? "My models"
                : t === "discover"
                  ? "Discover"
                  : `Downloads${transferCount ? " (" + transferCount + ")" : ""}`}
            </button>
          ))}
        </nav>
        <button
          className="library-icon"
          title={
            account.connected
              ? "Manage Hugging Face account"
              : "Connect Hugging Face"
          }
          aria-label={
            account.connected
              ? "Manage Hugging Face account"
              : "Connect Hugging Face"
          }
          onClick={() => host("library-account")}
        >
          <UserRound size={14} />
        </button>
        <button
          className="library-icon"
          aria-label="Refresh library"
          onClick={() => {
            if (tab === "discover") {
              setFetched(0);
              setRefreshVersion((v) => v + 1);
            } else refresh().catch((e) => setError(e.message));
          }}
        >
          <RefreshCw size={14} />
        </button>
      </header>
      {tab !== "downloads" && (
        <nav className="library-types" aria-label="Model types">
          {["all", "coding", "image", "video"].map((type) => {
            const Icon =
              type === "image"
                ? ImageIcon
                : type === "video"
                  ? Film
                  : type === "coding"
                    ? Code2
                    : Layers;
            return (
              <button
                key={type}
                aria-pressed={
                  (tab === "discover" ? task : installedType) === type
                }
                onClick={() => {
                  setInstalledType(type);
                  if (tab === "discover" || type !== "all") {
                    if (type !== task) {
                      setResults([]);
                      setFetched(0);
                      setCoverage(null);
                    }
                    setTask(type);
                  }
                  setError("");
                }}
              >
                <Icon size={14} />
                {type === "all"
                  ? "All"
                  : type === "coding"
                    ? "Coding"
                    : type === "image"
                      ? "Image"
                      : "Video"}
              </button>
            );
          })}
        </nav>
      )}
      {setupNotice && tab !== "discover" && (
        <div role="status" className="library-meta">
          {setupNotice}
        </div>
      )}
      {error && (
        <div className="library-error library-action-error" role="alert">
          <span>{error}</span>
          {blockedRepo && (
            <button
              onClick={() => host("library-source", { repo: blockedRepo })}
            >
              Publisher instructions
            </button>
          )}
          {/token|access|private/i.test(error) && (
            <button onClick={() => host("library-account")}>
              Connect Hugging Face
            </button>
          )}
          {/bundled.*missing/i.test(error) && (
            <button onClick={() => host("library-reinstall")}>
              Reinstall crackedcode
            </button>
          )}
          <button aria-label="Dismiss error" onClick={() => setError("")}>
            <X size={13} />
          </button>
        </div>
      )}
      {tab === "installed" && (
        <>
          <label className="library-search">
            <Search size={14} />
            <input
              aria-label="Search installed models"
              placeholder="Search my models"
              value={installedQuery}
              onChange={(e) => setInstalledQuery(e.target.value)}
            />
          </label>
          <div className="library-scroll">
            {shownModels.map((m) => (
              <article className="library-item" key={m.id} data-model-id={m.id}>
                <strong>{m.name}</strong>
                <div className="library-meta">
                  {m.format}
                  {m.vision || m.projector ? " · Vision" : ""} · {bytes(m.size)}
                </div>
                <small>
                  {m.compatible
                    ? `Uses about ${m.memoryGB} GB of memory`
                    : m.unavailable}
                </small>
                <div className="library-actions">
                  <button
                    disabled={!m.compatible || !!loading || !!pending}
                    onClick={() =>
                      action(m.id, () => post("/models/load", { id: m.id }))
                    }
                  >
                    {loading === m.id ? (
                      "Loading…"
                    ) : active === m.id ? (
                      <>
                        <Check size={13} />
                        Loaded
                      </>
                    ) : (
                      <>
                        <Play size={13} />
                        Load
                      </>
                    )}
                  </button>
                  {active === m.id && (
                    <button
                      disabled={!!loading || !!pending}
                      title="Checks that the model can use the agent’s tools. It does not measure coding quality."
                      onClick={() =>
                        action("check", () =>
                          post("/models/check", { id: m.id }),
                        )
                      }
                    >
                      {pending === "check" ? "Testing…" : "Test with agent"}
                    </button>
                  )}
                  {m.deletable && (
                    <DeleteButton
                      kind="model"
                      id={m.id}
                      name={m.name}
                      size={m.size}
                    />
                  )}
                </div>
                {m.toolCheck && (
                  <small title={m.toolCheck.detail}>
                    {m.toolCheck.passed
                      ? "Agent test passed"
                      : "Agent test failed"}
                  </small>
                )}
              </article>
            ))}
            {!savedFiles.length &&
              !shownModels.length &&
              !packs.some(
                (p) =>
                  p.installed &&
                  (installedType === "all" || p.kind === installedType) &&
                  p.name.toLowerCase().includes(installedQuery.toLowerCase()),
              ) && (
                <div className="library-empty">
                  <p>{installedQuery ? "No matches" : "No models here yet"}</p>
                  {!installedQuery && (
                    <button onClick={() => setTab("discover")}>
                      Find models
                    </button>
                  )}
                </div>
              )}
            {packRows(true)}
            {savedFiles.length > 0 && (
              <section aria-label="Saved repository files">
                <h3>Saved files</h3>
                {savedFiles.map((j) => (
                  <article key={j.id} className="library-item">
                    <strong>{j.repo}</strong>
                    <div className="library-meta">
                      {j.filename} · {bytes(j.size)}
                    </div>
                    <div className="library-actions">
                      <button
                        onClick={() => host("library-reveal", { id: j.id })}
                      >
                        Show in folder
                      </button>
                      <DeleteButton
                        kind="files"
                        id={j.id}
                        name={j.repo}
                        size={j.size}
                      />
                    </div>
                  </article>
                ))}
              </section>
            )}
          </div>
        </>
      )}
      {tab === "discover" && (
        <>
          <label className="library-search">
            <Search size={14} />
            <input
              aria-label="Search Hugging Face models"
              placeholder="Search models or publisher/model"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="library-filters">
            {task === "coding" && (
              <LibrarySelect
                aria-label="Model format"
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                <option value="all">All formats</option>
                <option value="GGUF">GGUF · any computer</option>
                <option value="MLX">MLX · Apple silicon</option>
              </LibrarySelect>
            )}
            <LibrarySelect
              aria-label="Sort by"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="popular">Most downloaded</option>
              <option value="latest">Newest</option>
              <option value="updated">Recently updated</option>
            </LibrarySelect>
            <LibrarySelect
              aria-label="Publishers"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="trusted">Trusted publishers</option>
              <option value="all">All of Hugging Face</option>
            </LibrarySelect>
            {task !== "all" && (
              <LibrarySelect
                aria-label="Hardware filter"
                value={fit}
                onChange={(e) => setFit(e.target.value)}
              >
                <option value="all">All models</option>
                <option value="fits">Fits this computer</option>
              </LibrarySelect>
            )}
          </div>
          <div className="library-scroll">
            {manifest && (
              <section className="library-detail" aria-label="All files">
                <header>
                  <strong>{manifest.repo}</strong>
                  <button
                    aria-label="Close files"
                    onClick={() => setManifest(null)}
                  >
                    <X size={14} />
                  </button>
                </header>
                <div className="library-meta">
                  Version {manifest.revision.slice(0, 8)}
                </div>
                <LibrarySelect
                  aria-label="Files to download"
                  value={selectedFile}
                  onChange={(e) => setSelectedFile(e.target.value)}
                >
                  <option value="">
                    All {manifest.files.length} files ·{" "}
                    {bytes(
                      manifest.files.reduce(
                        (n: number, f: any) => n + (f.size || 0),
                        0,
                      ),
                    )}
                  </option>
                  {manifest.files.map((f: any) => (
                    <option key={f.filename} value={f.filename}>
                      {f.filename} · {bytes(f.size || 0)}
                    </option>
                  ))}
                </LibrarySelect>
                {manifest.access && <p>{manifest.access}</p>}
                <div className="library-actions">
                  {manifest.access ? (
                    <AccessActions repo={manifest.repo} />
                  ) : (
                    <button
                      disabled={!!pending || !manifest.files.length}
                      onClick={() =>
                        action("download-files", async () => {
                          await post("/model-library/download-files", {
                            repo: manifest.repo,
                            revision: manifest.revision,
                            ...(selectedFile
                              ? { filenames: [selectedFile] }
                              : {}),
                          });
                          setInstalledType("all");
                          setTab("downloads");
                        })
                      }
                    >
                      <Download size={14} /> Download files
                    </button>
                  )}
                </div>
              </section>
            )}
            {mediaDetail && (
              <section
                className="library-detail"
                aria-label="Media download details"
              >
                <header>
                  <strong>{mediaDetail.repo}</strong>
                  <button
                    className="library-icon"
                    aria-label="Close media details"
                    onClick={() => {
                      planId.current++;
                      setMediaDetail(null);
                    }}
                  >
                    <X size={13} />
                  </button>
                </header>
                <div className="library-meta">
                  Version {mediaDetail.revision.slice(0, 8)}
                  {typeof mediaDetail.license === "string" &&
                  mediaDetail.license
                    ? " · " + mediaDetail.license
                    : ""}
                </div>
                <button disabled={!!pending} onClick={() => files(mediaDetail)}>
                  All files
                </button>
                {mediaDetail.variants.length > 0 ? (
                  <>
                    {!(
                      mediaDetail.variants.length === 1 &&
                      mediaDetail.variants[0].catalog
                    ) && (
                      <label>
                        Size
                        <LibrarySelect
                          aria-label="Media weights"
                          value={mediaVariant}
                          onChange={(e) => setMediaVariant(e.target.value)}
                        >
                          {mediaDetail.variants.map((v: any) => (
                            <option key={v.id} value={v.id}>
                              {v.filename}
                            </option>
                          ))}
                        </LibrarySelect>
                      </label>
                    )}
                    {mediaDetail.variants
                      .filter((v: any) => v.id === mediaVariant)
                      .map((v: any) => (
                        <div key={v.id}>
                          <div
                            className={"library-compatibility " + v.status}
                            title={v.reason || undefined}
                          >
                            {v.label} · about {v.memoryGB} GB of memory
                          </div>
                          {v.reason && (
                            <p className="library-reason">{v.reason}</p>
                          )}
                          <button
                            disabled={!!pending || !v.installable}
                            onClick={() =>
                              action(v.id, async () => {
                                if (v.installed) {
                                  await post("/media/native/selection", {
                                    kind: mediaDetail.task,
                                    id: v.id,
                                  });
                                  host("library-media", {
                                    kind: mediaDetail.task,
                                  });
                                } else {
                                  await post(
                                    v.catalog
                                      ? "/media/native/install"
                                      : "/model-library/media/install",
                                    {
                                      id: v.id,
                                    },
                                  );
                                  setTab("downloads");
                                }
                              })
                            }
                          >
                            {v.installed ? (
                              <Play size={13} />
                            ) : (
                              <Download size={13} />
                            )}
                            {v.installed
                              ? "Use model"
                              : v.filesInstalled
                                ? "Install engine"
                                : v.engineReady
                                  ? "Download model"
                                  : "Install engine & model"}
                          </button>
                          {!v.filesInstalled && (
                            <span className="library-meta">
                              {" "}
                              {bytes(v.downloadBytes ?? v.size)} download
                            </span>
                          )}
                          <MediaRequirements requirements={v.requirements} />
                        </div>
                      ))}
                  </>
                ) : (
                  <>
                    <div className="library-compatibility unsupported">
                      {mediaDetail.compatibility.label}
                    </div>
                    {mediaDetail.compatibility.status === "access" && (
                      <AccessActions repo={mediaDetail.repo} />
                    )}
                    <MediaRequirements
                      requirements={mediaDetail.compatibility.requirements}
                    />
                    {packs
                      .filter(
                        (p) => p.id === mediaDetail.compatibility.alternativeId,
                      )
                      .map((p) => (
                        <div className="library-alternative" key={p.id}>
                          <strong>{p.name}</strong>
                          <div className="library-meta">
                            {bytes(p.size)} download · about{" "}
                            {p.estimatedMemoryGB} GB of memory
                          </div>
                          <button
                            disabled={!!pending || !p.installable}
                            onClick={() =>
                              action(p.id, async () => {
                                if (p.installed) {
                                  await post("/media/native/selection", {
                                    kind: p.kind,
                                    id: p.id,
                                  });
                                  host("library-media", { kind: p.kind });
                                } else {
                                  await post("/media/native/install", {
                                    id: p.id,
                                  });
                                  setTab("downloads");
                                }
                              })
                            }
                          >
                            {p.installed
                              ? "Use " + p.name
                              : "Install " + p.name}
                          </button>
                          {!p.installable && (
                            <MediaRequirements requirements={p.requirements} />
                          )}
                        </div>
                      ))}
                  </>
                )}
                <button
                  className="library-icon"
                  aria-label="Open media model on Hugging Face"
                  onClick={() =>
                    host("library-source", { repo: mediaDetail.repo })
                  }
                >
                  <ExternalLink size={14} /> View on Hugging Face
                </button>
              </section>
            )}
            {repo && (
              <section
                className="library-detail"
                aria-label="Model download details"
              >
                <header>
                  <strong>{repo.repo}</strong>
                  <button
                    className="library-icon"
                    aria-label="Close model details"
                    onClick={() => {
                      planId.current++;
                      setRepo(null);
                      setPlan(null);
                      setPending("");
                    }}
                  >
                    <X size={14} />
                  </button>
                </header>
                <div className="library-meta">
                  Version {repo.revision.slice(0, 8)}
                  {typeof repo.license === "string" && repo.license
                    ? " · " + repo.license
                    : ""}
                </div>
                <button disabled={!!pending} onClick={() => files(repo)}>
                  All files
                </button>
                {repo.mlx && repo.variants.length > 0 && (
                  <LibrarySelect
                    aria-label="Download format"
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                  >
                    <option>GGUF</option>
                    <option>MLX</option>
                  </LibrarySelect>
                )}
                {kind === "GGUF" && (
                  <>
                    <label>
                      Size
                      <LibrarySelect
                        aria-label="Model weights"
                        value={variant}
                        onChange={(e) => setVariant(e.target.value)}
                      >
                        {repo.variants.map((v: any) => (
                          <option key={v.filename} value={v.filename}>
                            {v.filename}
                            {v.size ? " · " + bytes(v.size) : ""}
                          </option>
                        ))}
                      </LibrarySelect>
                    </label>
                    {repo.projectors.length > 0 && (
                      <label>
                        Image support file
                        <LibrarySelect
                          aria-label="Image support file"
                          value={projector}
                          onChange={(e) => setProjector(e.target.value)}
                        >
                          <option value="">None</option>
                          {repo.projectors.map((p: string) => (
                            <option key={p}>{p}</option>
                          ))}
                        </LibrarySelect>
                      </label>
                    )}
                  </>
                )}
                {pending === "plan" ? (
                  <p role="status">Checking files…</p>
                ) : (
                  plan && (
                    <>
                      <div className="library-meta">
                        {plan.size ? bytes(plan.size) : ""}
                        {plan.memoryGB
                          ? ` · uses about ${plan.memoryGB} GB of memory`
                          : ""}
                      </div>
                      {repo.gated && <AccessActions repo={repo.repo} />}
                      {!plan.compatible && (
                        <div role="status">{plan.unavailable}</div>
                      )}
                      <div className="library-actions">
                        <button
                          disabled={!plan.compatible || !!pending}
                          onClick={() =>
                            action("install", async () => {
                              await post("/model-library/install", {
                                id: plan.id,
                              });
                              setTab("downloads");
                            })
                          }
                        >
                          <Download size={14} />
                          Download
                        </button>
                        <button
                          className="library-icon"
                          aria-label="Open model on Hugging Face"
                          onClick={() =>
                            host("library-source", { repo: repo.repo })
                          }
                        >
                          <ExternalLink size={14} />
                        </button>
                      </div>
                    </>
                  )
                )}
              </section>
            )}
            {fetching && (
              <p role="status" className="library-empty">
                Searching Hugging Face…
              </p>
            )}
            {[results.filter((m) => !tooBig(m)), results.filter(tooBig)].map(
              (group, blocked) =>
                group.length > 0 && (
                  <section key={blocked}>
                    <h3>
                      {blocked
                        ? "Won’t run on this computer"
                        : sort === "latest"
                          ? "Newest"
                          : sort === "updated"
                            ? "Recently updated"
                            : "Most downloaded"}
                    </h3>
                    {group.map(discovered)}
                  </section>
                ),
            )}
            {!fetching && !results.length && !error && (
              <p className="library-empty">No matching models</p>
            )}
            {coverage?.hasMore && (
              <button
                className="library-more"
                disabled={fetching}
                onClick={() => setLimit((n) => Math.min(120, n + 24))}
              >
                Load more models
              </button>
            )}
            {coverage && task !== "all" && (
              <p className="library-updated">
                {coverage.hardware?.cpu} · {coverage.hardware?.memoryGB} GB RAM
                · {coverage.scanned} models checked
                {coverage.unknown ? ` · ${coverage.unknown} unknown` : ""}
              </p>
            )}
            {fetched > 0 && (
              <p className="library-updated">
                Hugging Face · {cached ? "Saved results · " : ""}
                {new Date(fetched).toLocaleString()}
              </p>
            )}
          </div>
        </>
      )}
      {tab === "downloads" && (
        <div className="library-scroll">
          {packRows("downloads")}
          {transfers.map((j) => (
            <article className="library-item" key={j.id}>
              <strong>{j.repo}</strong>
              <div className="library-meta">
                {j.format} · {j.filename === "MLX" ? "Model pack" : j.filename}
              </div>
              <div className="library-transfer">
                <span>{j.status}</span>
                <span>
                  {bytes(j.received || 0)} / {bytes(j.size)}
                </span>
              </div>
              {["downloading", "verifying", "installing"].includes(
                j.status,
              ) && <progress value={j.received || 0} max={j.size} />}
              <div className="library-actions">
                {["paused", "error"].includes(j.status) && (
                  <button
                    disabled={!!pending || j.external}
                    onClick={() =>
                      action(j.id, () =>
                        post("/model-library/install", { id: j.id }),
                      )
                    }
                  >
                    <Download size={13} />
                    {j.status === "error" ? "Retry" : "Resume"}
                  </button>
                )}
                {["downloading", "verifying"].includes(j.status) && (
                  <button
                    onClick={() =>
                      action(j.id, () =>
                        post("/model-library/pause", { id: j.id }),
                      )
                    }
                  >
                    <Pause size={13} />
                    Pause
                  </button>
                )}
                {["paused", "error"].includes(j.status) && (
                  <DeleteButton
                    kind="files"
                    id={j.id}
                    name={j.repo}
                    size={j.received || 0}
                  />
                )}
              </div>
              {j.error && <div className="library-error">{j.error}</div>}
            </article>
          ))}
          {legacyTransfers.map((j) => (
            <article className="library-item" key={j.key}>
              <strong>{j.filename}</strong>
              <div className="library-meta">
                {j.status} · {bytes(j.received || 0)} / {bytes(j.size)}
              </div>
            </article>
          ))}
          {!transferCount && (
            <div className="library-empty">
              <p>Nothing downloading</p>
              <button
                onClick={() => {
                  setInstalledType("all");
                  setInstalledQuery("");
                  setTab("installed");
                }}
              >
                View my models
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
