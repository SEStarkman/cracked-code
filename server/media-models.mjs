import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { state } from "./state.mjs";
import { verifiedDownload } from "./downloads.mjs";
const catalog = JSON.parse(
  await fs.readFile(new URL("./media-catalog.json", import.meta.url), "utf8"),
);
const active = new Map();
const states = new Map();
function directory() {
  const d = process.env.CRACKEDCODE_MEDIA_MODELS_DIR;
  if (!d || !path.isAbsolute(d))
    throw Error("Choose the ComfyUI checkpoints folder first");
  return d;
}
export async function mediaCatalog() {
  const dir = process.env.CRACKEDCODE_MEDIA_MODELS_DIR;
  const entries = await Promise.all(
    catalog.map(async (a) => {
      const file = dir ? path.join(dir, a.filename) : null;
      const stat = file ? await fs.stat(file).catch(() => null) : null;
      const partial = file
        ? await fs.stat(file + ".partial").catch(() => null)
        : null;
      return {
        ...a,
        compatible: os.totalmem() >= a.estimatedMemoryGB * 1024 ** 3,
        installed: stat?.size === a.size,
        download:
          states.get(a.id) ||
          (partial ? { status: "paused", bytes: partial.size } : null),
      };
    }),
  );
  return { directory: dir || null, entries };
}
export async function installMediaModel(id) {
  if (state.offline)
    throw Error("Model downloads are disabled in offline mode");
  const a = catalog.find((a) => a.id === id);
  if (!a) throw Error("Unknown media model");
  if (active.has(id)) return states.get(id);
  if (os.totalmem() < a.estimatedMemoryGB * 1024 ** 3)
    throw Error("This model exceeds the estimated hardware requirements");
  const dir = directory(),
    target = path.join(dir, a.filename);
  if ((await fs.stat(target).catch(() => null))?.size === a.size)
    throw Error("A model with this filename is already installed");
  const controller = new AbortController();
  active.set(id, controller);
  const s = { status: "downloading", bytes: 0 };
  states.set(id, s);
  verifiedDownload(a, target, {
    signal: controller.signal,
    onProgress(bytes, status) {
      s.bytes = bytes;
      s.status = status;
    },
  })
    .catch((e) => {
      s.status = controller.signal.aborted ? "paused" : "error";
      s.error = controller.signal.aborted ? undefined : e.message;
    })
    .finally(() => active.delete(id));
  return s;
}
export function pauseMediaModel(id) {
  active.get(id)?.abort();
  return states.get(id) || { status: "paused" };
}
export function mediaModelSource(id) {
  const a = catalog.find((a) => a.id === id);
  if (!a) throw Error("Unknown model");
  return "https://huggingface.co/" + a.repo;
}

export function pauseAllMediaModels() {
  for (const c of active.values()) c.abort();
}
