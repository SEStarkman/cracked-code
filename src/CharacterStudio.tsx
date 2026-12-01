import { useEffect, useRef, useState } from "react";
import { X, Plus, Pause, Play, UserRound, Download } from "lucide-react";
import { api, post } from "./api";
type Photo = { id: string; preview: string };
type TrainingJob = {
  id: string;
  name: string;
  status: string;
  stage: string;
  step: number;
  steps: number;
  photo?: number;
  totalPhotos?: number;
  secondsPerStep?: number;
  previewProgress?: { step: number; total: number };
  error?: string;
  previews?: { id: string }[];
};
type TrainingStatus = {
  ready: boolean;
  compatible: boolean;
  minimumMemoryGB: number;
  size: number;
  setup?: {
    status: string;
    stage: string;
    bytes: number;
    size?: number;
    error?: string;
  };
  jobs: TrainingJob[];
};
type ImagePack = {
  installed: boolean;
  compatible: boolean;
  size: number;
  download?: { status: string; bytes: number; error?: string };
};
export default function CharacterStudio({
  open,
  close,
  imagePack,
  onChange,
}: {
  open: boolean;
  close: () => void;
  imagePack?: ImagePack;
  onChange: () => Promise<void>;
}) {
  const [status, setStatus] = useState<TrainingStatus>(),
    [name, setName] = useState(""),
    [face, setFace] = useState<Photo[]>([]),
    [body, setBody] = useState<Photo[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [previews, setPreviews] = useState<Record<string, string>>({});
  const dialog = useRef<HTMLElement>(null),
    refreshing = useRef(false),
    alive = useRef(true);
  async function refresh() {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const s = await api<TrainingStatus>("/media/training/status");
      if (alive.current) setStatus(s);
    } finally {
      refreshing.current = false;
    }
  }
  useEffect(() => {
    if (!open) return;
    alive.current = true;
    const previous = document.activeElement as HTMLElement;
    dialog.current?.querySelector<HTMLElement>("button")?.focus();
    refresh().catch((e) => setError(e.message));
    const timer = setInterval(
      () =>
        refresh().catch((e) => {
          if (alive.current) setError(e.message);
        }),
      2000,
    );
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      if (e.key === "Tab") {
        const items = Array.from(
            dialog.current?.querySelectorAll<HTMLElement>(
              "button:not(:disabled),input:not(:disabled),a[href]",
            ) || [],
          ).filter((el) => el.getClientRects().length > 0),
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
    document.addEventListener("keydown", key);
    return () => {
      alive.current = false;
      clearInterval(timer);
      document.removeEventListener("keydown", key);
      previous?.focus();
    };
  }, [open]);
  useEffect(() => {
    for (const job of status?.jobs || [])
      for (const a of job.previews || [])
        if (!previews[a.id])
          api<{ dataUrl: string }>("/media/preview?id=" + a.id)
            .then((p) => {
              if (alive.current)
                setPreviews((v) => ({ ...v, [a.id]: p.dataUrl }));
            })
            .catch(() => {});
  }, [status?.jobs]);
  async function action(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function upload(files: FileList | null, role: "face" | "body") {
    if (!files?.length) return;
    await action(async () => {
      if (face.length + body.length + files.length > 40)
        throw Error("Choose up to 40 photos");
      for (const f of Array.from(files)) {
        if (f.size > 8 * 1024 ** 2) throw Error("Choose photos under 8 MB");
        const data = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => reject(Error("Could not read photo"));
          r.readAsDataURL(f);
        });
        const a = await post<{ id: string }>("/media/input", {
          filename: f.name,
          base64: data.split(",")[1],
        });
        const photo = { id: a.id, preview: data };
        (role === "face" ? setFace : setBody)((p) => [...p, photo]);
      }
    });
  }
  const imageReady = !!imagePack?.installed;
  const running = status?.jobs.some((j) =>
      ["preparing", "training", "validating"].includes(j.status),
    ),
    installing =
      (status?.setup &&
        ["downloading", "installing", "verifying"].includes(
          status.setup.status,
        )) ||
      !!(
        imagePack?.download &&
        ["downloading", "verifying"].includes(imagePack.download.status)
      );
  const downloadSize =
    (status?.size || 0) + (imageReady ? 0 : imagePack?.size || 0);
  if (!open) return null;
  return (
    <div className="media-models-overlay">
      <section
        ref={dialog}
        className="media-models-dialog character-studio"
        role="dialog"
        aria-modal="true"
        aria-label="Train character"
      >
        <header>
          <h2>
            <UserRound size={18} /> Train character
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close character training"
          >
            <X size={17} />
          </button>
        </header>
        {error && (
          <div className="media-error" role="alert">
            {error}
          </div>
        )}
        {status && (!status.ready || !imageReady) && (
          <div className="character-setup">
            <div>
              <strong>Character models &amp; tools</strong>
              <small>
                {(downloadSize / 1024 ** 3).toFixed(1)} GB download · ≈{" "}
                {status.minimumMemoryGB} GB memory
              </small>
            </div>
            {installing ? (
              <>
                <span role="status">
                  {status.setup?.status === "complete"
                    ? "Downloading image model"
                    : status.setup?.stage || "Downloading image model"}
                </span>
                <button
                  disabled={busy}
                  onClick={() =>
                    action(() =>
                      Promise.all([
                        post("/media/training/pause-setup", {}),
                        post("/media/native/pause", { id: "klein" }),
                      ]),
                    )
                  }
                >
                  Pause download
                </button>
              </>
            ) : (
              <button
                className="primary"
                disabled={
                  busy || !status.compatible || imagePack?.compatible === false
                }
                onClick={() =>
                  action(() =>
                    Promise.all([
                      ...(status.ready
                        ? []
                        : [post("/media/training/install", {})]),
                      ...(imageReady
                        ? []
                        : [post("/media/native/install", { id: "klein" })]),
                    ]),
                  )
                }
              >
                <Download size={14} />
                {status.setup ? "Resume download" : "Download tools"}
              </button>
            )}
            {imagePack?.download?.error && (
              <div className="media-error" role="alert">
                {imagePack.download.error}
              </div>
            )}
            {status.setup?.error && (
              <div className="media-error" role="alert">
                {status.setup.error}
              </div>
            )}
            {!status.compatible && (
              <small>
                Requires Apple silicon, macOS 26 and approximately{" "}
                {status.minimumMemoryGB} GB memory
              </small>
            )}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            action(async () => {
              await post("/media/training/jobs", {
                name,
                face: face.map((p) => p.id),
                body: body.map((p) => p.id),
              });
              setName("");
              setFace([]);
              setBody([]);
            });
          }}
        >
          <label className="character-name">
            Character name
            <input
              aria-label="Character name"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <div className="character-photo-columns">
            {(["face", "body"] as const).map((role) => {
              const photos = role === "face" ? face : body;
              return (
                <section key={role} className="character-photo-section">
                  <h3>
                    {role === "face" ? "Face photos" : "Full-body photos"}{" "}
                    <span>{photos.length}/3 minimum</span>
                  </h3>
                  <div className="character-photo-grid">
                    {photos.map((p, i) => (
                      <div className="character-photo" key={p.id}>
                        <img
                          src={p.preview}
                          alt={`${role === "face" ? "Face" : "Full-body"} photo ${i + 1}`}
                        />
                        <button
                          type="button"
                          aria-label={`Remove ${role} photo ${i + 1}`}
                          disabled={busy}
                          onClick={() =>
                            (role === "face" ? setFace : setBody)((v) =>
                              v.filter((a) => a.id !== p.id),
                            )
                          }
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <label className="media-upload character-upload">
                    <Plus size={16} /> Add{" "}
                    {role === "face" ? "face" : "full-body"} photos
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      disabled={busy}
                      aria-label={
                        role === "face"
                          ? "Upload face photos"
                          : "Upload full-body photos"
                      }
                      onChange={(e) => {
                        upload(e.target.files, role);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </section>
              );
            })}
          </div>
          <div className="character-train-row">
            <button
              className="primary"
              type="submit"
              disabled={
                busy ||
                running ||
                !status?.ready ||
                !status.compatible ||
                !imageReady ||
                !name.trim() ||
                face.length < 3 ||
                body.length < 3
              }
            >
              {busy ? "Preparing…" : "Train character"}
            </button>
          </div>
        </form>
        {!!status?.jobs.length && (
          <div className="character-training-history">
            <h3>Training</h3>
            {status.jobs.map((j) => (
              <article className="character-training-job" key={j.id}>
                <div className="character-training-heading">
                  <strong>{j.name}</strong>
                  <span role="status">{j.stage}</span>
                  {["preparing", "training", "validating"].includes(
                    j.status,
                  ) ? (
                    <button
                      disabled={busy || j.stage === "Saving checkpoint"}
                      onClick={() =>
                        action(() =>
                          post("/media/training/pause", { id: j.id }),
                        )
                      }
                    >
                      <Pause size={13} />
                      Pause
                    </button>
                  ) : ["paused", "interrupted", "failed"].includes(j.status) ? (
                    <button
                      disabled={busy || running || !status.ready}
                      onClick={() =>
                        action(() =>
                          post("/media/training/resume", { id: j.id }),
                        )
                      }
                    >
                      <Play size={13} />
                      Resume
                    </button>
                  ) : null}
                </div>
                {["training", "paused", "interrupted"].includes(j.status) && (
                  <>
                    <progress max={j.steps} value={j.step} />
                    <small>
                      {j.step} / {j.steps} steps
                      {j.secondsPerStep &&
                      j.secondsPerStep > 0 &&
                      j.status === "training"
                        ? ` · ≈ ${Math.ceil(((j.steps - j.step) * j.secondsPerStep) / 60)} min remaining`
                        : ""}
                    </small>
                  </>
                )}
                {j.status === "validating" && j.previewProgress && (
                  <>
                    <progress
                      max={j.previewProgress.total}
                      value={j.previewProgress.step}
                    />
                    <small>
                      {j.previewProgress.step} / {j.previewProgress.total} image
                      steps
                    </small>
                  </>
                )}
                {j.status === "preparing" && j.photo !== undefined && (
                  <small>
                    {j.photo} / {j.totalPhotos} photos
                  </small>
                )}
                {j.error && (
                  <div className="media-error" role="alert">
                    {j.error}
                  </div>
                )}
                {j.previews && (
                  <div className="character-validation-images">
                    {j.previews.map((a, i) => (
                      <img
                        key={a.id}
                        src={previews[a.id]}
                        alt={`${j.name} ${i ? "full-body" : "portrait"} training validation`}
                      />
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
