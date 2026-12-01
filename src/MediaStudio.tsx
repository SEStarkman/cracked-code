import CharacterStudio from "./CharacterStudio";
import RegionEditor, { type RegionFix } from "./RegionEditor";
import { useEffect, useRef, useState } from "react";
import { api, post, setToken } from "./api";
import {
  ImageIcon,
  Film,
  Download,
  Play,
  Square,
  RefreshCw,
  X,
  UserRound,
  Plus,
  FolderOpen,
  Wand2,
  Check,
  Trash2,
} from "lucide-react";
type Asset = {
  id: string;
  mime: string;
  ext: string;
  size: number;
  label?: string;
};
type Character = {
  id: string;
  name: string;
  references: string[];
  training?: { status: string };
};
type Job = {
  id: string;
  engine?: string;
  kind: string;
  model: string;
  imageModel?: string;
  videoModel?: string;
  prompt?: string;
  status: string;
  stage?: string;
  progress?: { step: number; total: number; eta: string };
  error?: string;
  createdAt: number;
  outputs: Asset[];
  references?: string[];
  seed: number;
  width: number;
  height: number;
  shot?: number;
  totalShots?: number;
  secondsGenerated?: number;
  continuity?: { mode: string; windows: number };
  shots?: { seconds: number; frames: number }[];
  duration?: number;
  frames?: number;
  fps?: number;
  edit?: {
    source: string;
    sourceMime?: string;
    mask: string;
    startSeconds?: number;
    endSeconds?: number;
    decision?: string;
  };
};
type VideoOptions = {
  lengths: number[];
  defaultLength: number;
  resolutions: { width: number; height: number }[];
  defaultResolution: { width: number; height: number };
};
type Pack = {
  id: string;
  name: string;
  kind: string;
  size: number;
  estimatedMemoryGB: number;
  installed: boolean;
  compatible: boolean;
  hidden?: boolean;
  videoOptions?: VideoOptions | null;
  download?: {
    status: string;
    bytes: number;
    error?: string;
    runtime?: boolean;
  };
};
type Engine = {
  available: boolean;
  supported: boolean;
  memoryGB: number;
  packs: Pack[];
  selection?: { image: string; video: string };
  regionEdit?: { image: boolean; video: boolean };
};
const sizeKey = (s: { width: number; height: number }) =>
  `${s.width}x${s.height}`;
export default function MediaStudio() {
  const [engine, setEngine] = useState<Engine>(),
    [kind, setKind] = useState("image"),
    [prompt, setPrompt] = useState(""),
    [references, setReferences] = useState<string[]>([]),
    [inputs, setInputs] = useState<Asset[]>([]),
    [jobs, setJobs] = useState<Job[]>([]),
    [characters, setCharacters] = useState<Character[]>([]),
    [character, setCharacter] = useState(""),
    [name, setName] = useState(""),
    [savingCharacter, setSavingCharacter] = useState(false),
    [selected, setSelected] = useState(""),
    [preview, setPreview] = useState(""),
    [thumbnails, setThumbnails] = useState<Record<string, string>>({}),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [ready, setReady] = useState(false),
    [modelsOpen, setModelsOpen] = useState(false),
    [trainingOpen, setTrainingOpen] = useState(false),
    [advanced, setAdvanced] = useState<Record<string, number>>({}),
    [videoLength, setVideoLength] = useState<number>(),
    [videoSize, setVideoSize] = useState(""),
    [opened, setOpened] = useState<Asset>(),
    [fixing, setFixing] = useState(false),
    [before, setBefore] = useState("");
  const refreshing = useRef(false),
    dialogRef = useRef<HTMLElement>(null);
  const selectedJob = jobs.find((j) => j.id === selected),
    asset = selectedJob ? selectedJob.outputs[0] : opened;
  const allImages = [
    ...inputs,
    ...jobs.flatMap((j) =>
      j.outputs
        .filter((a) => a.mime.startsWith("image/"))
        .map((a) => ({ ...a, label: j.prompt || j.model })),
    ),
  ];
  const pickedCharacter = characters.find((c) => c.id === character),
    effectiveReferences = [
      ...new Set([...(pickedCharacter?.references || []), ...references]),
    ];
  const pack = engine?.packs.find(
      (p) =>
        p.id ===
        (kind === "image"
          ? engine?.selection?.image || "klein"
          : engine?.selection?.video || "ltx"),
    ),
    needsImage = kind === "video" && !pickedCharacter?.training;
  const videoOptions = kind === "video" ? pack?.videoOptions : undefined,
    length = videoOptions?.lengths.includes(videoLength as number)
      ? (videoLength as number)
      : videoOptions?.defaultLength,
    resolution =
      videoOptions?.resolutions.find((r) => sizeKey(r) === videoSize) ||
      videoOptions?.defaultResolution,
    fixKind = asset?.mime.startsWith("video/") ? "video" : "image",
    canFix =
      !!asset &&
      !!engine?.regionEdit?.[fixKind] &&
      (!selectedJob || selectedJob.status === "complete"),
    comparing =
      !!selectedJob?.edit && selectedJob.status === "complete" && !!asset;
  const packsReady =
    !!pack?.installed &&
    (!needsImage ||
      !!engine?.packs.find(
        (p) => p.id === (engine?.selection?.image || "klein"),
      )?.installed);
  async function refresh() {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const [n, l, s] = await Promise.all([
        api<{ jobs: Job[]; characters: Character[] }>("/media/native/jobs"),
        api<{ jobs: Job[]; inputs: Asset[] }>("/media/archive"),
        api<Engine>("/media/native/status"),
      ]);
      setJobs([...n.jobs, ...l.jobs].sort((a, b) => b.createdAt - a.createdAt));
      setCharacters(n.characters);
      setInputs(l.inputs);
      setEngine(s);
    } finally {
      refreshing.current = false;
    }
  }
  useEffect(() => {
    const listener = (event: Event) => {
      const m = (event as CustomEvent).detail;
      if (m.command !== "media-kind" || !["image", "video"].includes(m.kind))
        return;
      setKind(m.kind);
      api<Engine>("/media/native/status")
        .then(setEngine)
        .catch((e) => setError(e.message));
    };
    window.addEventListener("crackedcode-command", listener);
    return () => window.removeEventListener("crackedcode-command", listener);
  }, []);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const b = await api("/bootstrap");
        if (!alive) return;
        setToken(b.clientToken);
        await refresh();
        if (alive) {
          setReady(true);
          window.crackedcodeWorkbench?.post({ command: "ready-ui" });
        }
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    const timer = setInterval(
      () =>
        refresh().catch((e) => {
          if (alive) setError(e.message);
        }),
      2500,
    );
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    setPreview("");
    if (asset)
      api<{ dataUrl: string }>("/media/preview?id=" + asset.id)
        .then((v) => {
          if (alive) setPreview(v.dataUrl);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    return () => {
      alive = false;
    };
  }, [asset?.id]);
  useEffect(() => {
    let alive = true;
    setBefore("");
    setFixing(false);
    const source = selectedJob?.edit?.source;
    if (source)
      api<{ dataUrl: string }>("/media/preview?id=" + source)
        .then((v) => {
          if (alive) setBefore(v.dataUrl);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    return () => {
      alive = false;
    };
  }, [selectedJob?.id, selectedJob?.edit?.source]);
  useEffect(() => {
    let alive = true;
    for (const r of effectiveReferences) {
      if (!thumbnails[r])
        api<{ dataUrl: string }>("/media/preview?id=" + r)
          .then((v) => {
            if (alive) setThumbnails((t) => ({ ...t, [r]: v.dataUrl }));
          })
          .catch((e) => {
            if (alive) setError(e.message);
          });
    }
    return () => {
      alive = false;
    };
  }, [effectiveReferences.join("|")]);
  useEffect(() => {
    if (!modelsOpen) return;
    const previous = document.activeElement as HTMLElement;
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setModelsOpen(false);
      }
      if (e.key === "Tab") {
        const items = Array.from(
            dialogRef.current?.querySelectorAll<HTMLElement>(
              "button:not(:disabled),a[href]",
            ) || [],
          ),
          first = items[0],
          last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [modelsOpen]);
  async function action(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setPending(true);
    setError("");
    try {
      if (effectiveReferences.length + files.length > 4)
        throw Error("Choose up to four references");
      for (const file of Array.from(files)) {
        if (file.size > 8 * 1024 ** 2) throw Error("Choose images under 8 MB");
        const base64 = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result).split(",")[1]);
          r.onerror = () => reject(Error("Could not read image"));
          r.readAsDataURL(file);
        });
        const a = await post<Asset>("/media/input", {
          base64,
          filename: file.name,
        });
        setReferences((r) => [...r, a.id]);
        setInputs((r) => [a, ...r]);
      }
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function open(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setError("");
    try {
      if (file.size > 64 * 1024 ** 2)
        throw Error("Choose an image or a video under 64 MB");
      const base64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1]);
        r.onerror = () => reject(Error("Could not read file"));
        r.readAsDataURL(file);
      });
      const a = await post<Asset>("/media/open", {
        base64,
        filename: file.name,
      });
      setSelected("");
      setOpened(a);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function fix(region: RegionFix) {
    if (!asset || pending) return;
    setPending(true);
    setError("");
    try {
      const j = await post<Job>("/media/native/edits", {
        source: asset.id,
        ...region,
      });
      setFixing(false);
      setSelected(j.id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function decide(keep: boolean) {
    if (!selectedJob) return;
    const id = selectedJob.id,
      source = selectedJob.edit?.source;
    await action(async () => {
      await post("/media/native/edits/decision", { id, keep });
      if (!keep) {
        const parent = jobs.find((j) => j.outputs[0]?.id === source);
        setSelected(parent?.id || "");
      }
    });
  }
  async function generate(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const j = await post<Job>("/media/native/jobs", {
        kind,
        imageModel: engine?.selection?.image || "klein",
        videoModel: engine?.selection?.video || "ltx",
        prompt,
        references,
        characterId: character || undefined,
        advanced,
        ...(kind === "video" && videoOptions && length && resolution
          ? {
              video: {
                seconds: length,
                width: resolution.width,
                height: resolution.height,
              },
            }
          : {}),
      });
      setSelected(j.id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  function addReference(a: Asset) {
    if (effectiveReferences.includes(a.id)) return;
    if (effectiveReferences.length >= 4) {
      setError("Choose up to four references");
      return;
    }
    setReferences((r) => [...r, a.id]);
  }
  function exportAsset(a: Asset) {
    if (window.crackedcodeWorkbench)
      window.crackedcodeWorkbench.post({ command: "media-export", id: a.id });
    else if (preview) {
      const link = document.createElement("a");
      link.href = preview;
      link.download = "crackedcode-" + a.id + "." + a.ext;
      link.click();
    }
  }
  return (
    <div className="media-studio">
      <header className="media-header">
        <h1>Create</h1>
        <div className="media-tabs" role="tablist" aria-label="Generation type">
          {["image", "video"].map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={kind === k}
              className={kind === k ? "active" : ""}
              onClick={() => {
                setKind(k);
                setAdvanced({});
              }}
            >
              {k === "image" ? <ImageIcon size={15} /> : <Film size={15} />}{" "}
              {k === "image" ? "Image" : "Video"}
            </button>
          ))}
        </div>
        <button onClick={() => setModelsOpen(true)}>Models</button>
        <label className="media-open" title="Open an image or video">
          <FolderOpen size={15} /> Open
          <input
            aria-label="Open an image or video"
            type="file"
            accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
            onChange={(e) => {
              open(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        <span className="media-native-status" role="status">
          {engine?.available
            ? "On device"
            : ready
              ? "Engine unavailable"
              : "Starting"}
        </span>
      </header>
      {ready && !engine?.available && (
        <div className="media-error" role="alert">
          {engine?.supported
            ? "Native media runtime missing. Reinstall crackedcode."
            : "Native media requires Apple silicon and macOS 26 or later."}
        </div>
      )}
      {error && (
        <div className="media-error" role="alert">
          {error}
          <button onClick={() => setError("")} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}
      {modelsOpen && (
        <div className="media-models-overlay">
          <section
            ref={dialogRef}
            className="media-models-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Media models"
          >
            <header>
              <h2>Media models</h2>
              <button
                onClick={() => setModelsOpen(false)}
                aria-label="Close media models"
              >
                <X size={16} />
              </button>
            </header>
            {engine?.packs
              .filter((p) => !p.hidden)
              .map((p) => (
                <div className="media-model-entry" key={p.id}>
                  <div>
                    <strong>{p.name}</strong>
                    <small>
                      {p.kind === "image" ? "Images & references" : "Video"} ·{" "}
                      {(p.size / 1024 ** 3).toFixed(1)} GB · ≈{" "}
                      {p.estimatedMemoryGB} GB memory
                    </small>
                    <button
                      onClick={() =>
                        window.crackedcodeWorkbench?.post({
                          command: "media-native-source",
                          id: p.id,
                        })
                      }
                    >
                      Source & license
                    </button>
                  </div>
                  {p.installed ? (
                    <span>Downloaded</span>
                  ) : p.download &&
                    ["downloading", "verifying", "installing"].includes(
                      p.download.status,
                    ) ? (
                    <div>
                      <span>
                        {p.download.runtime
                          ? "Installing runtime"
                          : p.download.status +
                            " · " +
                            Math.round((p.download.bytes / p.size) * 100) +
                            "%"}
                      </span>
                      <button
                        onClick={() =>
                          action(() =>
                            post("/media/native/pause", { id: p.id }),
                          )
                        }
                      >
                        Pause
                      </button>
                    </div>
                  ) : (
                    <button
                      className="primary"
                      disabled={!p.compatible}
                      onClick={() =>
                        action(() =>
                          post("/media/native/install", { id: p.id }),
                        )
                      }
                    >
                      {p.download ? "Resume" : "Download"}
                    </button>
                  )}
                  {p.download?.error && (
                    <small className="media-download-error">
                      {p.download.error}
                    </small>
                  )}
                  {!p.compatible && (
                    <small>
                      Requires macOS 26 and approximately {p.estimatedMemoryGB}{" "}
                      GB memory
                    </small>
                  )}
                </div>
              ))}
          </section>
        </div>
      )}
      <CharacterStudio
        open={trainingOpen}
        close={() => setTrainingOpen(false)}
        imagePack={engine?.packs.find((p) => p.id === "klein")}
        onChange={refresh}
      />
      <div className="media-body">
        <form className="media-controls" onSubmit={generate}>
          <label className="media-character-select">
            Model
            <select
              aria-label="Generation model"
              value={pack?.id || (kind === "image" ? "klein" : "ltx")}
              onChange={(e) =>
                action(() =>
                  post("/media/native/selection", { kind, id: e.target.value }),
                )
              }
            >
              {engine?.packs
                .filter(
                  (p) =>
                    p.kind === kind &&
                    !p.hidden &&
                    (p.installed || p.id === pack?.id),
                )
                .map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.installed}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Describe it
            <textarea
              aria-label="Creation prompt"
              placeholder={
                kind === "image"
                  ? "The same person, walking through Tokyo at night…"
                  : "The person turns toward the camera and smiles…"
              }
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={7}
              maxLength={4000}
            />
          </label>
          {videoOptions && length && resolution && (
            <div className="media-video-options">
              <label className="media-character-select">
                Length
                <select
                  aria-label="Video length"
                  value={length}
                  onChange={(e) => setVideoLength(Number(e.target.value))}
                >
                  {videoOptions.lengths.map((s) => (
                    <option key={s} value={s}>
                      {s} s
                    </option>
                  ))}
                </select>
              </label>
              <label className="media-character-select">
                Resolution
                <select
                  aria-label="Video resolution"
                  value={sizeKey(resolution)}
                  onChange={(e) => setVideoSize(e.target.value)}
                >
                  {videoOptions.resolutions.map((r) => (
                    <option key={sizeKey(r)} value={sizeKey(r)}>
                      {r.width} × {r.height}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <label className="media-character-select">
            <span>
              <UserRound size={14} /> Character
            </span>
            <select
              aria-label="Character"
              value={character}
              onChange={(e) => setCharacter(e.target.value)}
            >
              <option value="">None</option>
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.training?.status === "trained"
                    ? " · Trained"
                    : " · References"}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="media-train-character"
            onClick={() => setTrainingOpen(true)}
          >
            <UserRound size={14} />
            Train character
          </button>
          <div className="media-reference-section">
            <div className="media-reference-heading">
              <span>References</span>
              <label className="media-upload" title="Add reference images">
                <Plus size={15} />
                <input
                  aria-label="Add reference images"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  disabled={pending || effectiveReferences.length >= 4}
                  onChange={(e) => {
                    upload(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
            <div className="media-reference-grid">
              {effectiveReferences.map((r) => (
                <div className="media-reference" key={r}>
                  {thumbnails[r] ? (
                    <img
                      src={thumbnails[r]}
                      alt={
                        allImages.find((a) => a.id === r)?.label ||
                        "Character reference"
                      }
                    />
                  ) : (
                    <ImageIcon size={24} />
                  )}
                  <button
                    type="button"
                    aria-label="Remove reference"
                    title={
                      pickedCharacter?.references.includes(r)
                        ? "Clear character to remove its references"
                        : "Remove reference"
                    }
                    disabled={pickedCharacter?.references.includes(r)}
                    onClick={() =>
                      setReferences((v) => v.filter((id) => id !== r))
                    }
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
            {!!effectiveReferences.length && !character && (
              <button
                className="media-save-character"
                type="button"
                onClick={() => setSavingCharacter((v) => !v)}
              >
                <UserRound size={13} /> Save character
              </button>
            )}
            {savingCharacter && (
              <div className="media-character-save">
                <input
                  aria-label="Character name"
                  value={name}
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                />
                <button
                  type="button"
                  disabled={!name.trim() || pending}
                  onClick={async () => {
                    setPending(true);
                    try {
                      const c = await post<Character>(
                        "/media/native/characters",
                        { name, references: effectiveReferences },
                      );
                      setCharacter(c.id);
                      setReferences([]);
                      setSavingCharacter(false);
                      setName("");
                      await refresh();
                    } catch (e) {
                      setError((e as Error).message);
                    } finally {
                      setPending(false);
                    }
                  }}
                >
                  Save
                </button>
              </div>
            )}
          </div>
          <details className="media-advanced">
            <summary>Advanced</summary>
            <div className="media-fields">
              {(kind === "video"
                ? ["seed"]
                : ["width", "height", "seed", "steps"]
              ).map((key) => (
                <label key={key}>
                  {key[0].toUpperCase() + key.slice(1)}
                  <input
                    type="number"
                    aria-label={key[0].toUpperCase() + key.slice(1)}
                    placeholder="Auto"
                    value={advanced[key] ?? ""}
                    min={key === "seed" ? 0 : 1}
                    onChange={(e) =>
                      setAdvanced((a) => {
                        const copy = { ...a };
                        if (e.target.value === "") delete copy[key];
                        else copy[key] = Number(e.target.value);
                        return copy;
                      })
                    }
                  />
                </label>
              ))}
            </div>
            <button type="button" onClick={() => setAdvanced({})}>
              Reset to auto
            </button>
          </details>
          {ready && engine?.available && !packsReady ? (
            <button
              type="button"
              className="primary media-generate"
              onClick={() => setModelsOpen(true)}
            >
              <Download size={14} /> Download models
            </button>
          ) : (
            <button
              className="primary media-generate"
              type="submit"
              disabled={
                !ready || !engine?.available || pending || !prompt.trim()
              }
            >
              <Play size={14} />
              {pending ? "Starting…" : "Generate"}
            </button>
          )}
        </form>
        <section className="media-results" aria-label="Generated media">
          {fixing && asset && preview ? (
            <RegionEditor
              key={asset.id}
              src={preview}
              video={fixKind === "video"}
              pending={pending}
              onCancel={() => setFixing(false)}
              onSubmit={fix}
            />
          ) : comparing && preview ? (
            <div className="media-compare">
              {[
                ["Before", before],
                ["After", preview],
              ].map(([label, src]) => (
                <figure key={label}>
                  {src ? (
                    fixKind === "video" ? (
                      <video
                        src={src}
                        controls
                        loop
                        aria-label={label + " video"}
                      />
                    ) : (
                      <img src={src} alt={label} />
                    )
                  ) : (
                    <RefreshCw size={24} className="spin" />
                  )}
                  <figcaption>{label}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <div className="media-preview">
              {preview ? (
                asset?.mime.startsWith("video/") ? (
                  <video
                    key={asset.id}
                    src={preview}
                    controls
                    aria-label="Generated video"
                  />
                ) : (
                  <img src={preview} alt="Generated image" />
                )
              ) : (
                <div className="media-preview-empty">
                  {selectedJob &&
                  ["running", "queued"].includes(selectedJob.status) ? (
                    <>
                      <RefreshCw size={30} className="spin" />
                      <span>
                        {selectedJob.stage || selectedJob.status}
                        {selectedJob.totalShots
                          ? ` · Shot ${selectedJob.shot}/${selectedJob.totalShots}`
                          : selectedJob.secondsGenerated !== undefined &&
                              selectedJob.status === "running"
                            ? ` · ${selectedJob.secondsGenerated}/${selectedJob.duration} s`
                            : ""}
                      </span>
                      {selectedJob.progress && (
                        <small>
                          {selectedJob.progress.step} /{" "}
                          {selectedJob.progress.total} steps
                          {selectedJob.progress.step <
                          selectedJob.progress.total
                            ? " · " + selectedJob.progress.eta + " remaining"
                            : ""}
                        </small>
                      )}
                    </>
                  ) : kind === "image" ? (
                    <ImageIcon size={45} />
                  ) : (
                    <Film size={45} />
                  )}
                </div>
              )}
            </div>
          )}
          {!selectedJob && opened && !fixing && (
            <div className="media-output-bar">
              <span>{opened.label || "Opened"}</span>
              <div>
                {canFix && (
                  <button onClick={() => setFixing(true)} disabled={!preview}>
                    <Wand2 size={14} /> Fix
                  </button>
                )}
              </div>
            </div>
          )}
          {selectedJob && !fixing && (
            <div className="media-output-bar">
              <span>
                {selectedJob.stage || selectedJob.status}
                {selectedJob.totalShots
                  ? ` · Shot ${selectedJob.shot}/${selectedJob.totalShots}`
                  : selectedJob.secondsGenerated !== undefined &&
                      selectedJob.status === "running"
                    ? ` · ${selectedJob.secondsGenerated}/${selectedJob.duration} s`
                    : ""}
              </span>
              <div>
                {comparing && !selectedJob.edit?.decision && (
                  <>
                    <button onClick={() => decide(true)}>
                      <Check size={14} /> Keep
                    </button>
                    <button onClick={() => decide(false)}>
                      <Trash2 size={14} /> Discard
                    </button>
                  </>
                )}
                {canFix && (
                  <button onClick={() => setFixing(true)} disabled={!preview}>
                    <Wand2 size={14} /> Fix
                  </button>
                )}
                {asset?.mime.startsWith("image/") && (
                  <button onClick={() => addReference(asset)}>
                    Use as reference
                  </button>
                )}
                {asset && (
                  <button onClick={() => exportAsset(asset)}>
                    <Download size={14} /> Export
                  </button>
                )}
                {["running", "queued"].includes(selectedJob.status) && (
                  <button
                    onClick={() =>
                      action(() =>
                        post(
                          selectedJob.engine === "native"
                            ? "/media/native/cancel"
                            : "/media/cancel",
                          { id: selectedJob.id },
                        ),
                      )
                    }
                  >
                    <Square size={13} /> Cancel
                  </button>
                )}
              </div>
            </div>
          )}
          {selectedJob?.error && (
            <div className="media-error" role="status">
              {selectedJob.error}
            </div>
          )}
          {selectedJob?.engine === "native" &&
            selectedJob.status === "complete" && (
              <details className="media-generation-details">
                <summary>Generation details</summary>
                <span>
                  {engine?.packs.find(
                    (p) =>
                      p.id ===
                      ((selectedJob.kind === "image"
                        ? selectedJob.imageModel
                        : selectedJob.videoModel) || selectedJob.model),
                  )?.name || selectedJob.model}{" "}
                  · {selectedJob.width}×{selectedJob.height} · Seed{" "}
                  {selectedJob.seed} · {selectedJob.references?.length || 0}{" "}
                  references
                  {selectedJob.kind === "video" && selectedJob.duration
                    ? ` · ${selectedJob.duration} s · ${selectedJob.continuity?.mode === "latent-carry" ? "Continuous" : `${selectedJob.shots?.length || 1} ${(selectedJob.shots?.length || 1) === 1 ? "shot" : "shots"}`}`
                    : ""}
                </span>
                {selectedJob.outputs.slice(1).map((a) => (
                  <button key={a.id} onClick={() => addReference(a)}>
                    Use first frame as reference
                  </button>
                ))}
              </details>
            )}
          <div className="media-history" aria-label="Generation history">
            {jobs.map((j) => (
              <button
                key={j.id}
                className={j.id === selected ? "selected" : ""}
                onClick={() => setSelected(j.id)}
              >
                {j.edit ? (
                  <Wand2 size={16} />
                ) : j.kind === "image" ? (
                  <ImageIcon size={16} />
                ) : (
                  <Film size={16} />
                )}
                <span>
                  <strong>{j.prompt || j.model}</strong>
                  <small>
                    {new Date(j.createdAt).toLocaleString()} · {j.width}×
                    {j.height}
                  </small>
                </span>
                <span className="media-job-status">{j.status}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
