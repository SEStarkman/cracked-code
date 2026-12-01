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
export function localMediaEndpoint(value) {
  const u = new URL(value);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ||
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.search ||
    u.hash
  )
    throw Error("Use a local HTTP endpoint such as http://127.0.0.1:8000");
  return u.origin;
}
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
const jobFile = (id) => path.join(mediaDir, "jobs", uuid(id) + ".json");
const assetFile = (id) => path.join(mediaDir, "assets", uuid(id) + ".json");
async function request(endpoint, route, body) {
  const r = await fetch(localMediaEndpoint(endpoint) + route, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: body ? { "Content-Type": "application/json" } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(8000),
  });
  const text = await r.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw Error("The local runtime returned an invalid response");
  }
  if (!r.ok || data.error) {
    const message =
      typeof data.error === "object" ? data.error.message : data.error;
    throw Error(
      String(
        message || "Local runtime request failed (" + r.status + ")",
      ).slice(0, 600),
    );
  }
  return data;
}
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
const updating = new Map();
async function lockJob(id) {
  const name = jobFile(id) + ".lock";
  for (let n = 0; n < 2; n++) {
    try {
      return await fs.open(name, "wx");
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const s = await fs.stat(name).catch(() => null);
      if (s && Date.now() - s.mtimeMs > 120000)
        await fs.rm(name, { force: true });
      else return null;
    }
  }
  return null;
}

async function update(job) {
  if (!active.has(job.status) || !job.promptId) return job;
  if (updating.has(job.id)) return updating.get(job.id);
  const promise = (async () => {
    const lock = await lockJob(job.id);
    if (!lock) return read(jobFile(job.id));
    try {
      job = await read(jobFile(job.id));
      if (!active.has(job.status)) return job;
      const history = await request(
        job.endpoint,
        "/history/" + encodeURIComponent(job.promptId),
      );
      const item = history[job.promptId];
      if (item) {
        const failure = item.status?.messages?.find((m) =>
          ["execution_error", "execution_interrupted"].includes(m[0]),
        );
        if (failure) {
          job.status =
            failure[0] === "execution_interrupted" ? "cancelled" : "failed";
          job.error = failure[1]?.exception_message || "Generation interrupted";
        } else if (item.status?.completed) {
          const references = Object.values(item.outputs || {}).flatMap((out) =>
            ["images", "videos", "gifs"].flatMap((k) => out[k] || []),
          );
          for (const ref of references) {
            if (
              !ref.filename ||
              /[\\/]/.test(ref.filename) ||
              ref.subfolder?.split(/[\\/]/).some((x) => x === "..") ||
              ref.type !== "output"
            )
              continue;
            const ext = path.extname(ref.filename).slice(1).toLowerCase();
            const mime = {
              png: "image/png",
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              webp: "image/webp",
              mp4: "video/mp4",
              webm: "video/webm",
            }[ext];
            if (!mime) continue;
            const r = await fetch(
              job.endpoint +
                "/view?" +
                new URLSearchParams({
                  filename: ref.filename,
                  subfolder: ref.subfolder || "",
                  type: "output",
                }),
              { redirect: "error", signal: AbortSignal.timeout(60000) },
            );
            if (!r.ok) throw Error("Could not retrieve generated output");
            const size = Number(r.headers.get("content-length") || 0);
            if (size > 256 * 1024 ** 2)
              throw Error("Output exceeds the 256 MB limit");
            const chunks = [];
            let length = 0;
            for await (const b of r.body) {
              length += b.length;
              if (length > 256 * 1024 ** 2)
                throw Error("Output exceeds the 256 MB limit");
              chunks.push(b);
            }
            const bytes = Buffer.concat(chunks);
            const valid = mime.startsWith("image/")
              ? (() => {
                  try {
                    return imageType(bytes)[1] === mime;
                  } catch {
                    return false;
                  }
                })()
              : ext === "mp4"
                ? bytes.toString("ascii", 4, 8) === "ftyp"
                : bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
            if (!valid) {
              const error = new Error(
                "Runtime returned an invalid media output",
              );
              error.terminal = true;
              throw error;
            }
            const asset = await saveAsset(
              bytes,
              ext === "jpeg" ? "jpg" : ext,
              mime,
              "generated",
            );
            job.outputs.push(asset);
          }
          job.status = job.outputs.length ? "complete" : "failed";
          if (!job.outputs.length)
            job.error =
              "Runtime finished without a supported image or video output";
        }
      } else {
        const queue = await request(job.endpoint, "/queue");
        if (queue.queue_running?.some((x) => x[1] === job.promptId))
          job.status = "running";
        else if (!queue.queue_pending?.some((x) => x[1] === job.promptId)) {
          job.status = "interrupted";
          job.error = "Runtime no longer has this generation";
        }
      }
      const latest = await read(jobFile(job.id));
      if (latest?.cancelRequested) {
        job.cancelRequested = true;
        if (job.status === "interrupted") job.status = "cancelled";
      }
      delete job.connectionError;
      await write(jobFile(job.id), job);
    } catch (e) {
      if (e.terminal) {
        job.status = "failed";
        job.error = e.message;
        await write(jobFile(job.id), job);
      } else job.connectionError = "Local runtime unavailable: " + e.message;
    } finally {
      await lock.close();
      await fs.rm(jobFile(job.id) + ".lock", { force: true });
    }
    return job;
  })();
  updating.set(job.id, promise);
  try {
    return await promise;
  } finally {
    updating.delete(job.id);
  }
}
export async function mediaList(refresh = true) {
  const list = await jobs();
  const refreshed = refresh
    ? [...(await Promise.all(list.slice(0, 30).map(update))), ...list.slice(30)]
    : list;
  await fs.mkdir(path.join(mediaDir, "assets"), { recursive: true });
  const inputs = (
    await Promise.all(
      (await fs.readdir(path.join(mediaDir, "assets")))
        .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
        .map((f) => read(path.join(mediaDir, "assets", f))),
    )
  ).filter((a) => a?.origin === "input");
  return { jobs: refreshed, inputs };
}
export async function mediaCancel(id) {
  const job = await read(jobFile(id));
  if (!job || !active.has(job.status)) throw Error("Generation is not active");
  job.cancelRequested = true;
  await write(jobFile(id), job);
  await request(job.endpoint, "/queue", { delete: [job.promptId] });
  const queue = await request(job.endpoint, "/queue");
  if (queue.queue_running?.some((x) => x[1] === job.promptId)) {
    const p = (job.runtimeVersion || "").split(".").map(Number);
    if (!(p[0] > 0 || p[1] > 20 || (p[1] === 20 && p[2] >= 1)))
      throw Error("Running cancellation requires ComfyUI 0.20.1 or newer");
    await request(job.endpoint, "/interrupt", { prompt_id: job.promptId });
  }
  return update(job);
}
