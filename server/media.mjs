import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { dataDir } from "./state.mjs";
export const mediaDir =
  process.env.CRACKEDCODE_MEDIA_DIR || path.join(dataDir, "media");
const uuid = (v) => {
  if (typeof v !== "string" || !/^[a-f0-9-]{36}$/.test(v))
    throw Error("Invalid media ID");
  return v;
};
const read = async (file, fallback) => {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
};
const write = async (file, data) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + crypto.randomUUID() + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file);
};
const assetFile = (id) => path.join(mediaDir, "assets", uuid(id) + ".json");
function imageType(bytes) {
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return ["png", "image/png"];
  if (bytes[0] === 255 && bytes[1] === 216) return ["jpg", "image/jpeg"];
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return ["webp", "image/webp"];
  throw Error("Choose a PNG, JPEG or WebP image");
}
export async function saveAsset(bytes, ext, mime, origin) {
  const id = crypto.randomUUID();
  const file = path.join(mediaDir, "assets", id + "." + ext);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes, { mode: 0o600 });
  const data = {
    id,
    ext,
    mime,
    origin,
    size: bytes.length,
    createdAt: Date.now(),
  };
  await write(assetFile(id), data);
  return data;
}
export async function mediaAsset(id) {
  const a = await read(assetFile(id));
  if (!a || !["png", "jpg", "webp", "mp4", "webm"].includes(a.ext))
    throw Error("Media output not found");
  return { ...a, path: path.join(mediaDir, "assets", uuid(id) + "." + a.ext) };
}
export async function mediaPreview(id) {
  const a = await mediaAsset(id);
  if (a.size > 64 * 1024 ** 2)
    throw Error("Output is too large for inline preview. Export it to view.");
  return {
    id,
    dataUrl:
      "data:" +
      a.mime +
      ";base64," +
      (await fs.readFile(a.path)).toString("base64"),
  };
}
export async function removeAsset(id) {
  const a = await read(assetFile(uuid(id)));
  if (!a) return;
  await fs.rm(path.join(mediaDir, "assets", id + "." + a.ext), { force: true });
  await fs.rm(assetFile(id), { force: true });
}
export const maxOpenedVideoBytes = 64 * 1024 ** 2;
/** Open an existing image or MP4/WebM clip in Create so a region of it can be fixed. */
export async function mediaOpen(base64, label = "Opened media") {
  if (
    typeof base64 !== "string" ||
    base64.length > Math.ceil(maxOpenedVideoBytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  )
    throw Error("Choose an image or a video under 64 MB");
  const bytes = Buffer.from(base64, "base64");
  let type;
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp")
    type = ["mp4", "video/mp4"];
  else if (
    bytes.length >= 4 &&
    bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))
  )
    type = ["webm", "video/webm"];
  else {
    if (bytes.length > 32 * 1024 ** 2)
      throw Error("Choose an image under 32 MB");
    type = imageType(bytes);
  }
  if (bytes.length > maxOpenedVideoBytes)
    throw Error("Choose an image or a video under 64 MB");
  const a = await saveAsset(bytes, ...type, "opened");
  a.label = String(label)
    .replace(/[\x00-\x1f]/g, "")
    .slice(0, 120);
  await write(assetFile(a.id), a);
  return a;
}
export async function mediaUpload(base64, label = "Input image") {
  if (
    typeof base64 !== "string" ||
    base64.length > 12 * 1024 ** 2 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  )
    throw Error("Choose an image under 8 MB");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 8 * 1024 ** 2) throw Error("Choose an image under 8 MB");
  const [ext, mime] = imageType(bytes);
  const a = await saveAsset(bytes, ext, mime, "input");
  a.label = String(label)
    .replace(/[\x00-\x1f]/g, "")
    .slice(0, 120);
  await write(assetFile(a.id), a);
  return a;
}
const active = new Set(["queued", "running"]);
async function jobs() {
  await fs.mkdir(path.join(mediaDir, "jobs"), { recursive: true });
  return (
    await Promise.all(
      (await fs.readdir(path.join(mediaDir, "jobs")))
        .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
        .map((f) => read(path.join(mediaDir, "jobs", f))),
    )
  )
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}
// New generations run natively; these jobs come from older ComfyUI versions.
// Their runtime is gone, so one that never finished is shown as interrupted.
export async function mediaList() {
  const list = (await jobs()).map((job) =>
    active.has(job.status) ? { ...job, status: "interrupted" } : job,
  );
  await fs.mkdir(path.join(mediaDir, "assets"), { recursive: true });
  const inputs = (
    await Promise.all(
      (await fs.readdir(path.join(mediaDir, "assets")))
        .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
        .map((f) => read(path.join(mediaDir, "assets", f))),
    )
  ).filter((a) => a?.origin === "input");
  return { jobs: list, inputs };
}
