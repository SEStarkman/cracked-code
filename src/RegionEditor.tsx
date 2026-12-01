import { useEffect, useRef, useState } from "react";
import { Brush, Square, Eraser, Wand2, X } from "lucide-react";

export type RegionFix = {
  mask: string;
  prompt: string;
  startSeconds?: number;
  endSeconds?: number;
};
type Point = { x: number; y: number };
const maxFixSeconds = 5;
const round = (v: number) => Math.round(v * 10) / 10;

/** Mark part of an image or video and describe the fix. The mask is exported at the media's natural size. */
export default function RegionEditor({
  src,
  video,
  pending,
  onCancel,
  onSubmit,
}: {
  src: string;
  video: boolean;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (fix: RegionFix) => void;
}) {
  const [size, setSize] = useState<{ width: number; height: number }>(),
    [tool, setTool] = useState<"brush" | "box">("brush"),
    [brush, setBrush] = useState(4),
    [marked, setMarked] = useState(false),
    [prompt, setPrompt] = useState(""),
    [duration, setDuration] = useState(0),
    [time, setTime] = useState(0),
    [start, setStart] = useState(0),
    [end, setEnd] = useState(0);
  const paint = useRef<HTMLCanvasElement>(null),
    ghost = useRef<HTMLCanvasElement>(null),
    player = useRef<HTMLVideoElement>(null),
    drag = useRef<{ from: Point; last: Point } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);
  const radius = () =>
    size ? Math.max(2, (Math.max(size.width, size.height) * brush) / 200) : 8;
  function point(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * (size?.width || 1)) / rect.width,
      y: ((e.clientY - rect.top) * (size?.height || 1)) / rect.height,
    };
  }
  function stroke(from: Point, to: Point) {
    const c = paint.current?.getContext("2d");
    if (!c) return;
    c.strokeStyle = c.fillStyle = "#ff5a4f";
    c.lineCap = "round";
    c.lineWidth = radius() * 2;
    c.beginPath();
    c.moveTo(from.x, from.y);
    c.lineTo(to.x, to.y);
    c.stroke();
    setMarked(true);
  }
  function box(from: Point, to: Point, layer: HTMLCanvasElement | null) {
    const c = layer?.getContext("2d");
    if (!c || !size) return;
    if (layer === ghost.current) c.clearRect(0, 0, size.width, size.height);
    c.fillStyle = "#ff5a4f";
    c.fillRect(
      Math.min(from.x, to.x),
      Math.min(from.y, to.y),
      Math.abs(to.x - from.x),
      Math.abs(to.y - from.y),
    );
  }
  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!size || pending) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    drag.current = { from: p, last: p };
    if (tool === "brush") stroke(p, p);
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    if (tool === "brush") stroke(d.last, p);
    else box(d.from, p, ghost.current);
    d.last = p;
  }
  function up(e: React.PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d || tool !== "box" || !size) return;
    const p = point(e);
    ghost.current?.getContext("2d")?.clearRect(0, 0, size.width, size.height);
    if (Math.abs(p.x - d.from.x) < 2 || Math.abs(p.y - d.from.y) < 2) return;
    box(d.from, p, paint.current);
    setMarked(true);
  }
  function clear() {
    if (!size) return;
    paint.current?.getContext("2d")?.clearRect(0, 0, size.width, size.height);
    setMarked(false);
  }
  function exportMask() {
    const source = paint.current!,
      out = document.createElement("canvas");
    out.width = source.width;
    out.height = source.height;
    const pixels = source
      .getContext("2d")!
      .getImageData(0, 0, source.width, source.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const on = pixels.data[i + 3] > 0 ? 255 : 0;
      pixels.data.set([on, on, on, 255], i);
    }
    out.getContext("2d")!.putImageData(pixels, 0, 0);
    return out.toDataURL("image/png").split(",")[1];
  }
  function loaded(width: number, height: number, seconds = 0) {
    setSize({ width, height });
    if (seconds) {
      setDuration(seconds);
      setStart(0);
      setEnd(round(Math.min(seconds, 2)));
    }
  }
  const span = end - start,
    rangeValid =
      !video ||
      (start >= 0 &&
        end <= duration + 0.05 &&
        span > 0 &&
        span <= maxFixSeconds + 1e-6);
  const aspect = size ? size.width / size.height : 16 / 9;
  return (
    <form
      className="region-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!marked || !prompt.trim() || !rangeValid || pending) return;
        onSubmit({
          mask: exportMask(),
          prompt: prompt.trim(),
          ...(video
            ? { startSeconds: start, endSeconds: Math.min(end, duration) }
            : {}),
        });
      }}
    >
      <div
        className="region-stage"
        style={{
          aspectRatio: `${aspect}`,
          width: `min(100%, calc(min(58vh, 620px) * ${aspect}))`,
        }}
      >
        {video ? (
          <video
            ref={player}
            src={src}
            muted
            playsInline
            preload="auto"
            aria-label="Video to fix"
            onLoadedMetadata={(e) =>
              loaded(
                e.currentTarget.videoWidth,
                e.currentTarget.videoHeight,
                e.currentTarget.duration,
              )
            }
          />
        ) : (
          <img
            src={src}
            alt="Image to fix"
            onLoad={(e) =>
              loaded(
                e.currentTarget.naturalWidth,
                e.currentTarget.naturalHeight,
              )
            }
          />
        )}
        {size && (
          <>
            <canvas
              ref={paint}
              width={size.width}
              height={size.height}
              className="region-paint"
              aria-hidden="true"
            />
            <canvas
              ref={ghost}
              width={size.width}
              height={size.height}
              className="region-ghost"
              aria-label="Mark the part to fix"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={() => (drag.current = null)}
            />
          </>
        )}
      </div>
      <div className="region-tools" role="toolbar" aria-label="Marking tools">
        <button
          type="button"
          aria-pressed={tool === "brush"}
          onClick={() => setTool("brush")}
        >
          <Brush size={14} /> Brush
        </button>
        <button
          type="button"
          aria-pressed={tool === "box"}
          onClick={() => setTool("box")}
        >
          <Square size={14} /> Box
        </button>
        {tool === "brush" && (
          <label className="region-size">
            Size
            <input
              type="range"
              min={1}
              max={12}
              value={brush}
              aria-label="Brush size"
              onChange={(e) => setBrush(Number(e.target.value))}
            />
          </label>
        )}
        <button type="button" onClick={clear} disabled={!marked}>
          <Eraser size={14} /> Clear
        </button>
      </div>
      {video && duration > 0 && (
        <div className="region-time">
          <label>
            Frame
            <input
              type="range"
              min={0}
              max={duration}
              step={1 / 24}
              value={time}
              aria-label="Frame"
              onChange={(e) => {
                const t = Number(e.target.value);
                setTime(t);
                if (player.current) player.current.currentTime = t;
              }}
            />
          </label>
          <label>
            From
            <input
              type="number"
              min={0}
              max={round(duration)}
              step={0.1}
              value={start}
              aria-label="Fix from seconds"
              onChange={(e) => setStart(Number(e.target.value))}
            />
          </label>
          <label>
            To
            <input
              type="number"
              min={0}
              max={round(duration)}
              step={0.1}
              value={end}
              aria-label="Fix to seconds"
              onChange={(e) => setEnd(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setStart(round(time));
              setEnd(round(Math.min(duration, time + 2)));
            }}
          >
            From here
          </button>
        </div>
      )}
      {video && !rangeValid && (
        <div className="media-error" role="alert">
          Choose up to {maxFixSeconds} seconds inside the clip
        </div>
      )}
      <label>
        Fix
        <textarea
          aria-label="Fix description"
          placeholder={
            video
              ? "Remove the glitch on the sleeve"
              : "Remove the text from the shirt"
          }
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={2}
          maxLength={1000}
        />
      </label>
      <div className="region-actions">
        <button type="button" onClick={onCancel}>
          <X size={14} /> Cancel
        </button>
        <button
          className="primary"
          type="submit"
          disabled={!marked || !prompt.trim() || !rangeValid || pending}
        >
          <Wand2 size={14} /> {pending ? "Starting…" : "Fix region"}
        </button>
      </div>
    </form>
  );
}
