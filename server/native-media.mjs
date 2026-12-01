import { mediaRequirements } from "./media-requirements.mjs";
import {
  validMediaPack,
  mediaCompatibility,
  mediaToolsDiskBytes,
} from "./media-pipelines.mjs";
import { hardwareInfo, diskInfo } from "./hardware.mjs";
import {
  videoProfile,
  videoDuration,
  videoContinuity,
  videoOptions,
  videoChoice,
} from "./video-profiles.mjs";
import {
  nativeEditRequest,
  maskFromRgba,
  regionCrop,
  cropPixels,
  resizePixels,
  growMask,
  featherMask,
  compositePixels,
  rgbaToRgb,
} from "./region-edit.mjs";
import { decodePng, encodePng, pngSize as decodePngSize } from "./png.mjs";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { assetsRoot } from "./assets.mjs";
import { mediaDir, mediaAsset, saveAsset, removeAsset } from "./media.mjs";
import { state } from "./state.mjs";
import { verifiedDownload } from "./downloads.mjs";
export const nativeCatalog = JSON.parse(
  await fs.readFile(
    new URL("./native-media-catalog.json", import.meta.url),
    "utf8",
  ),
);
export const nativeRoot = path.join(mediaDir, "native");
const root = nativeRoot;
export const nativeBinary =
  process.env.CRACKEDCODE_DIFFUSION_PATH ||
  path.join(assetsRoot, "diffusion/sd-cli");
export const nativeRead = async (file, fallback) => {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
};
export const nativeWrite = async (file, data) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + crypto.randomUUID() + ".tmp";
  await fs.writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
};
export const nativeId = (v) => {
  if (
    typeof v !== "string" ||
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
  )
    throw Error("Invalid media ID");
  return v;
};
const read = nativeRead,
  write = nativeWrite,
  id = nativeId,
  lock = nativeLock,
  binary = nativeBinary;
const file = (p, a) => path.join(root, "models", p.id, a.filename);
const jobFile = (v) => path.join(root, "jobs", id(v) + ".json");
async function syncMediaPacks() {
  const directory = path.join(root, "library/installed");
  for (const name of await fs.readdir(directory).catch(() => [])) {
    if (!/^media-[a-f0-9]{24}\.json$/.test(name)) continue;
    const pack = await nativeRead(path.join(directory, name), null).catch(
      () => null,
    );
    if (validMediaPack(pack) && !nativeCatalog.some((p) => p.id === pack.id))
      nativeCatalog.push(pack);
  }
}
export async function registerMediaPack(pack) {
  if (!validMediaPack(pack)) throw Error("Invalid media pipeline manifest");
  await nativeWrite(
    path.join(root, "library/installed", pack.id + ".json"),
    pack,
  );
  await syncMediaPacks();
}
const downloads = new Map();
let active = null;
async function verified(p, a) {
  const f = file(p, a),
    s = await fs.stat(f).catch(() => null),
    r = await read(f + ".verified.json", null);
  return !!(
    s &&
    s.size === a.size &&
    r?.sha256 === a.sha256 &&
    r.mtime === s.mtimeMs
  );
}
const supported = () =>
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  Number(os.release().split(".")[0]) >= 25;
export async function nativeLock(name) {
  const p = path.join(root, name + ".lock");
  await fs.mkdir(root, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      const h = await fs.open(p, "wx");
      await h.writeFile(JSON.stringify({ pid: process.pid }));
      await h.close();
      return async () => fs.rm(p, { force: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const owner = await read(p, null).catch(() => null);
      if (!owner) throw Error("Media engine is starting; retry shortly");
      try {
        process.kill(owner.pid, 0);
        throw Error("Another crackedcode window is using this media operation");
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
        await fs.rm(p, { force: true });
      }
    }
  }
  throw Error("Media engine is busy");
}
async function videoHardware() {
  const { modelStatus, getModel } = await import("./models.mjs");
  const id = modelStatus().active?.id;
  const codingMemoryGB =
    modelStatus().active?.memoryGB ||
    (id ? (await getModel(id).catch(() => null))?.memoryGB || 0 : 0);
  return { memoryGB: os.totalmem() / 1024 ** 3, codingMemoryGB };
}
export async function nativeMediaStatus() {
  await fs.mkdir(root, { recursive: true });
  await syncMediaPacks();
  const hw = hardwareInfo(),
    videoMemory = await videoHardware(),
    codingMemoryGB = videoMemory.codingMemoryGB,
    diskBytes = (await diskInfo(root)).availableBytes;
  const { characterRuntimeStatus } = await import("./character-training.mjs"),
    runtime = await characterRuntimeStatus();
  const packs = await Promise.all(
    nativeCatalog.map(async (p) => {
      const flags = await Promise.all(p.files.map((a) => verified(p, a))),
        filesInstalled = flags.every(Boolean);
      const downloadBytes = p.files.reduce(
          (n, a, i) => n + (flags[i] ? 0 : a.size),
          0,
        ),
        setupBytes =
          (p.pipeline || p.id) === "ltx" && !runtime.ready
            ? mediaToolsDiskBytes
            : 0;
      const compatibility = mediaCompatibility(
        { ...p, pipeline: p.pipeline || p.id },
        { hardware: hw, codingMemoryGB, diskBytes, downloadBytes, setupBytes },
      );
      let download = downloads.get(p.id)?.state || null;
      if (
        download &&
        (p.pipeline || p.id) === "ltx" &&
        !runtime.ready &&
        ["downloading", "installing", "paused", "failed"].includes(
          runtime.setup?.status,
        )
      )
        download = { ...runtime.setup, runtime: true };
      return {
        ...p,
        files: undefined,
        filesInstalled,
        compatibility,
        compatible: compatibility.status === "fits",
        installed:
          filesInstalled && ((p.pipeline || p.id) !== "ltx" || runtime.ready),
        download,
      };
    }),
  );
  const available =
    supported() &&
    (await fs.access(binary, fs.constants.X_OK).then(
      () => true,
      () => false,
    ));
  for (const p of packs) {
    p.engineReady =
      available && ((p.pipeline || p.id) !== "ltx" || runtime.ready);
    p.installable = available && p.compatible;
    // Only the LTX pipeline accepts a chosen length and resolution; other video packs keep their fixed preset.
    if (p.kind === "video")
      p.videoOptions =
        (p.pipeline || p.id) === "ltx" ? videoOptions(videoMemory) : null;
    p.requirements = mediaRequirements(
      p.compatibility,
      { hardware: hw, codingMemoryGB, diskBytes },
      {
        engineReady: p.engineReady,
        engineAvailable: available,
        installed: p.filesInstalled,
        files: nativeCatalog.find((a) => a.id === p.id)?.files.length,
        size: p.size,
        setupError: !available
          ? "Bundled media engine is missing or unsupported. Install a complete crackedcode app for Apple silicon and macOS 26 or later."
          : (p.pipeline || p.id) === "ltx"
            ? runtime.reason || runtime.setup?.error
            : null,
      },
    );
  }
  const pack = (id) => packs.find((p) => p.id === id);
  return {
    engine: "native",
    version: "e637c7b",
    // Region fixes use the models verified for masked regeneration: FLUX.2 Klein (images) and LTX retake (video).
    regionEdit: {
      image: !!(pack("klein")?.installed && pack("klein")?.engineReady),
      video: !!(
        pack("ltx")?.installed &&
        pack("ltx")?.engineReady &&
        pack("ltx")?.compatible
      ),
    },
    supported: supported(),
    available,
    minimumMacOS: "26.0",
    selection: await read(path.join(root, "selection.json"), {
      image: "klein",
      video: "ltx",
    }),
    memoryGB: Math.floor(os.totalmem() / 1024 ** 3),
    packs,
    videoQualities: await Promise.all(
      ["auto", "preview", "high"].map(async (quality) => {
        try {
          return {
            ...videoProfile({ quality }, await videoHardware()),
            id: quality,
            label:
              quality === "auto"
                ? "Auto"
                : quality === "preview"
                  ? "Preview"
                  : "High",
            compatible: supported(),
          };
        } catch {
          return {
            id: quality,
            label:
              quality === "auto"
                ? "Auto"
                : quality === "preview"
                  ? "Preview"
                  : "High",
            compatible: false,
          };
        }
      }),
    ),
  };
}
export async function nativeMediaSelect({ kind, id }) {
  const status = await nativeMediaStatus();
  if (
    !["image", "video"].includes(kind) ||
    !status.packs.some(
      (p) => p.id === id && p.kind === kind && p.installed && !p.hidden,
    )
  )
    throw Error("Choose an installed generation model");
  const release = await lock("selection");
  try {
    const selection = await read(path.join(root, "selection.json"), {
      image: "klein",
      video: "ltx",
    });
    selection[kind] = id;
    await write(path.join(root, "selection.json"), selection);
    return selection;
  } finally {
    await release();
  }
}
export async function nativeMediaInstall(packId) {
  await syncMediaPacks();
  const p = nativeCatalog.find((p) => p.id === packId);
  if (!p) throw Error("Unknown media model");
  if (state.offline)
    throw Error("Model downloads are disabled in offline mode");
  if (!supported())
    throw Error(
      "The bundled native media engine requires Apple silicon and macOS 26 or later",
    );
  await fs.mkdir(root, { recursive: true });
  const flags = await Promise.all(p.files.map((a) => verified(p, a))),
    downloadBytes = p.files.reduce((n, a, i) => n + (flags[i] ? 0 : a.size), 0);
  const runtimeNeeded =
    (p.pipeline || p.id) === "ltx" &&
    !(await (await import("./character-training.mjs")).characterRuntimeReady());
  const fit = mediaCompatibility(
    { ...p, pipeline: p.pipeline || p.id },
    {
      hardware: hardwareInfo(),
      diskBytes: (await diskInfo(root)).availableBytes,
      codingMemoryGB: (await videoHardware()).codingMemoryGB,
      downloadBytes,
      setupBytes: runtimeNeeded ? mediaToolsDiskBytes : 0,
    },
  );
  if (fit.status !== "fits") throw Error(fit.reason || fit.label);
  if (downloads.has(packId)) return downloads.get(packId).state;
  const release = await lock("download-" + p.id);
  const controller = new AbortController(),
    s = { status: "downloading", bytes: 0, size: p.size };
  downloads.set(p.id, { controller, state: s });
  (async () => {
    const progress = new Map(p.files.map((a) => [a.role, 0]));
    let failure;
    try {
      if ((p.pipeline || p.id) === "ltx") {
        const { characterRuntimeInstall } =
          await import("./character-training.mjs");
        await characterRuntimeInstall();
      }
      const results = await Promise.allSettled(
        p.files.map(async (a) => {
          try {
            controller.signal.throwIfAborted();
            if (!(await verified(p, a))) {
              const f = file(p, a);
              // Reuse an already verified companion without changing its original pack.
              for (const prior of nativeCatalog.filter((v) => v.id !== p.id)) {
                const existing = prior.files.find(
                  (v) => v.sha256 === a.sha256 && v.size === a.size,
                );
                if (existing && (await verified(prior, existing))) {
                  await fs.mkdir(path.dirname(f), { recursive: true });
                  await fs.link(file(prior, existing), f).catch((e) => {
                    if (e.code !== "EEXIST" && e.code !== "EXDEV") throw e;
                  });
                  break;
                }
              }
              if ((await fs.stat(f).catch(() => null))?.size === a.size) {
                const hash = crypto.createHash("sha256");
                for await (const b of createReadStream(f)) {
                  controller.signal.throwIfAborted();
                  hash.update(b);
                }
                if (hash.digest("hex") !== a.sha256)
                  throw Error(
                    "An existing managed model failed verification; move it aside before retrying",
                  );
              } else
                await verifiedDownload(a, f, {
                  signal: controller.signal,
                  onProgress: (bytes, status) => {
                    progress.set(a.role, bytes);
                    s.bytes = [...progress.values()].reduce((a, b) => a + b, 0);
                    s.status = status;
                    s.component = a.role;
                  },
                });
              const stat = await fs.stat(f);
              await write(f + ".verified.json", {
                sha256: a.sha256,
                mtime: stat.mtimeMs,
              });
            }
            progress.set(a.role, a.size);
            s.bytes = [...progress.values()].reduce((a, b) => a + b, 0);
          } catch (e) {
            if (!controller.signal.aborted) {
              failure = e;
              controller.abort();
            }
            throw e;
          }
        }),
      );
      if (failure) throw failure;
      const rejected = results.find((r) => r.status === "rejected");
      if (rejected) throw rejected.reason;
      s.status = "complete";
    } catch (e) {
      const paused = controller.signal.aborted && !failure;
      s.status = paused ? "paused" : "error";
      s.error = paused ? undefined : e.message;
    } finally {
      await release();
      downloads.delete(p.id);
      await write(path.join(root, "downloads", p.id + ".json"), s);
    }
  })();
  return s;
}
export function nativeMediaPause(packId) {
  downloads.get(packId)?.controller.abort();
  if (
    (nativeCatalog.find((p) => p.id === packId)?.pipeline || packId) === "ltx"
  )
    import("./character-training.mjs")
      .then((t) => t.characterRuntimePause())
      .catch(() => {});
  return { paused: true };
}
export async function stopNativeMedia() {
  for (const d of downloads.values()) d.controller.abort();
  const running = active;
  if (running) {
    running.job.cancelRequested = true;
    running.child?.kill("SIGTERM");
    await running.promise;
  }
}
export async function nativeMediaDownloads() {
  const s = await nativeMediaStatus();
  for (const p of s.packs)
    if (!p.download)
      p.download = await read(
        path.join(root, "downloads", p.id + ".json"),
        null,
      );
  return s;
}
export function nativeMediaPlan(
  input,
  hardware = { memoryGB: os.totalmem() / 1024 ** 3 },
) {
  if (/<lora:/i.test(input.prompt || ""))
    throw Error("Select a saved character instead of entering adapter tags");
  if (!["image", "video"].includes(input.kind))
    throw Error("Choose image or video");
  if (
    typeof input.prompt !== "string" ||
    !input.prompt.trim() ||
    input.prompt.length > 4000
  )
    throw Error("Describe what you want to create");
  const refs = input.references ?? [];
  if (
    !Array.isArray(refs) ||
    refs.length > 4 ||
    new Set(refs).size !== refs.length
  )
    throw Error("Choose up to four reference images");
  refs.forEach(id);
  const portrait = /\b(portrait|vertical|9:16)\b/i.test(input.prompt),
    wide = /\b(landscape|widescreen|horizontal|16:9)\b/i.test(input.prompt);
  let width = input.kind === "image" ? 768 : 512,
    height = input.kind === "image" ? width : 320;
  if (portrait) {
    width = input.kind === "image" ? 512 : 320;
    if (input.kind === "video") height = 512;
  }
  if (wide) {
    height = input.kind === "image" ? 512 : 320;
    if (input.kind === "video") width = 512;
  }
  const a = input.advanced || {};
  const integer = (v, min, max, label) => {
    if (!Number.isInteger(v) || v < min || v > max)
      throw Error("Invalid " + label);
    return v;
  };
  if (a.width !== undefined)
    width = integer(
      a.width,
      256,
      input.kind === "image" ? 1024 : 1280,
      "width",
    );
  if (a.height !== undefined)
    height = integer(
      a.height,
      256,
      input.kind === "image" ? 1024 : 1280,
      "height",
    );
  if (width % 64 || height % 64)
    throw Error("Dimensions must be multiples of 64");
  if (input.kind !== "video" && input.video !== undefined)
    throw Error("Length and resolution apply to video");
  const choice = input.kind === "video" ? videoChoice(input.video) : {};
  let renderProfile;
  if (input.kind === "video") {
    renderProfile = videoProfile(
      {
        quality: input.quality,
        width: choice.width ?? a.width,
        height: choice.height ?? a.height,
        portrait,
      },
      hardware,
    );
    width = renderProfile.width;
    height = renderProfile.height;
    if (a.steps !== undefined && a.steps !== 8)
      throw Error(
        "Video uses the automatic distilled preset. Reset Advanced to Auto",
      );
  }
  const seed =
    a.seed === undefined
      ? crypto.randomInt(0, 2147483647)
      : integer(a.seed, 0, 2147483647, "seed");
  const seconds =
    input.kind === "video"
      ? (choice.seconds ?? videoDuration(input.prompt))
      : 2;
  const shots = [];
  const frames =
    a.frames === undefined
      ? seconds * 24 + 1
      : integer(a.frames, 9, 1441, "frames");
  if (input.kind === "video" && (frames - 1) % 8)
    throw Error("Video frames must be 8n+1");
  const imageModel = input.imageModel || "klein";
  const family =
    nativeCatalog.find((p) => p.id === imageModel)?.pipeline || imageModel;
  const checkpoint = ["sd15", "sdxl"].includes(family);
  if (checkpoint && refs.length > 1)
    throw Error(
      "Choose one reference image for this Stable Diffusion checkpoint.",
    );
  const imageSteps = family === "qwen-image-21" ? 30 : checkpoint ? 25 : 4;
  const steps =
    a.steps === undefined
      ? input.kind === "image"
        ? imageSteps
        : 8
      : integer(a.steps, 1, 40, "steps");
  return {
    kind: input.kind,
    model: input.kind === "image" ? imageModel : input.videoModel || "ltx",
    imageModel,
    imageSteps,
    videoModel: input.videoModel || "ltx",
    prompt: input.prompt.trim(),
    references: refs,
    characterId: input.characterId ? id(input.characterId) : null,
    width,
    height,
    seed,
    steps,
    frames,
    fps: input.kind === "video" ? 24 : 16,
    presetVersion: 5,
    ...(renderProfile
      ? {
          renderProfile,
          quality: renderProfile.quality,
          continuity: videoContinuity(frames),
        }
      : {}),
    shots,
    duration:
      input.kind === "video"
        ? a.frames === undefined
          ? seconds
          : (frames - 1) / 24
        : undefined,
    negativePrompt:
      "blurry, low quality, compression artifacts, accidental text",
  };
}
export function nativeMediaArgs(plan, pack, paths, references, output) {
  if (["sd15", "sdxl"].includes(pack.id)) {
    if (references.length > 1)
      throw Error("Choose one reference image for this checkpoint.");
    return [
      "-m",
      paths.checkpoint,
      "-p",
      plan.imagePrompt || plan.prompt,
      "-W",
      String(plan.width),
      "-H",
      String(plan.height),
      "--steps",
      String(plan.kind === "video" ? plan.imageSteps : plan.steps),
      "-s",
      String(plan.seed),
      "--cfg-scale",
      "7",
      "--sampling-method",
      "euler",
      "-o",
      output,
      ...(references.length ? ["-i", references[0], "--strength", "0.65"] : []),
    ];
  }
  const image = pack.id === "klein" || pack.id === "qwen-image-21";
  const args = [
    "--diffusion-model",
    pack.id === "klein" && plan.adapter
      ? plan.adapter.modelPath
      : paths.diffusion,
    "--vae",
    paths.vae,
    image ? "--llm" : "--t5xxl",
    image ? paths.llm : paths.t5xxl,
    "-p",
    image ? plan.imagePrompt || plan.prompt : plan.prompt,
    "-W",
    String(plan.width),
    "-H",
    String(plan.height),
    "--steps",
    String(image && plan.kind === "video" ? plan.imageSteps || 4 : plan.steps),
    "-s",
    String(plan.seed),
    "--cfg-scale",
    pack.id === "klein"
      ? String(plan.imageCfg || (plan.adapter ? 1.5 : 1))
      : "6.0",
    "--sampling-method",
    "euler",
    "-o",
    output,
  ];
  if (image) {
    // The bundled Metal backend crashes in the INT8 Qwen3-VL prompt encoder.
    // Keep diffusion and decoding on Metal and place just the encoder on CPU.
    if (pack.id === "qwen-image-21") args.push("--backend", "te=cpu");
    if (plan.adapter) args.push("--lora-model-dir", plan.adapter.dir);
    args.push("--offload-to-cpu");
    for (const r of references) args.push("-r", r);
    // Masked regeneration: white mask pixels are repainted, the rest is kept as latent context.
    if (plan.editImage)
      args.push("-i", plan.editImage, "--mask", plan.editMask);
  } else {
    args.push(
      "-M",
      "vid_gen",
      "--video-frames",
      String(plan.frames),
      "--fps",
      String(plan.fps),
      "--flow-shift",
      "3.0",
      "-n",
      plan.negativePrompt ||
        "blurry, low quality, compression artifacts, accidental text",
    );
    if (references[0]) args.push("-i", references[0]);
  }
  return args;
}
export function nativeMediaProgress(text, steps) {
  const clean = text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");
  const matches = [
    ...clean.matchAll(
      /\|\s*(\d+)\/(\d+)\s+-\s*[\d.]+(?:s\/it|it\/s)(?:\s+-\s*ETA\s+([\d:]+))?/g,
    ),
  ];
  const m = matches
    .filter(
      (m) =>
        Number(m[2]) === steps && Number(m[1]) > 0 && Number(m[1]) <= steps,
    )
    .at(-1);
  if (!m || (!m[3] && Number(m[1]) !== steps)) return null;
  return { step: Number(m[1]), total: steps, eta: m[3] || "00:00" };
}
async function mutateJob(jobId, update) {
  let release;
  for (let i = 0; i < 50 && !release; i++) {
    try {
      release = await lock("job-" + id(jobId));
    } catch (e) {
      if (!/Another crackedcode|starting/.test(e.message) || i === 49) throw e;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  try {
    const current = await read(jobFile(jobId), null);
    const next = update(current);
    await write(jobFile(jobId), next);
    return next;
  } finally {
    await release();
  }
}
async function commitJob(job) {
  return mutateJob(job.id, (current) => {
    if (current?.cancelRequested) job.cancelRequested = true;
    if (job.cancelRequested && job.status === "complete") {
      job.status = "cancelled";
      job.stage = "Cancelled";
      job.outputs = [];
    }
    if (
      current &&
      ["complete", "cancelled", "failed", "interrupted"].includes(
        current.status,
      ) &&
      ["queued", "running"].includes(job.status)
    )
      return current;
    return job;
  });
}
async function nativeJobs() {
  await fs.mkdir(path.join(root, "jobs"), { recursive: true });
  const jobs = await Promise.all(
    (await fs.readdir(path.join(root, "jobs")))
      .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
      .map((f) => read(path.join(root, "jobs", f), null)),
  );
  for (const j of jobs) {
    if (j?.id === active?.job.id) {
      j.progress = active.job.progress;
      j.stage = active.job.stage;
      for (const key of ["window", "totalWindows", "secondsGenerated"])
        j[key] = active.job[key];
    }
    if (j && ["running", "queued"].includes(j.status)) {
      let live = true;
      try {
        process.kill(j.ownerPID, 0);
      } catch {
        live = false;
      }
      if (!live) {
        j.status = "interrupted";
        j.error = "Generation was interrupted when crackedcode closed";
        await commitJob(j);
      }
    }
  }
  return jobs.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
}
export async function nativeMediaList() {
  return {
    jobs: await nativeJobs(),
    characters: await read(path.join(root, "characters.json"), []),
  };
}
export async function nativeMediaCharacter(input) {
  if (
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 60
  )
    throw Error("Name the character");
  if (
    !Array.isArray(input.references) ||
    !input.references.length ||
    input.references.length > 4
  )
    throw Error("Choose one to four character references");
  for (const r of input.references) {
    const a = await mediaAsset(id(r));
    if (!a.mime.startsWith("image/")) throw Error("Choose image references");
  }
  const release = await lock("characters");
  try {
    const list = await read(path.join(root, "characters.json"), []);
    const c = {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      references: [...new Set(input.references)],
      createdAt: Date.now(),
    };
    list.push(c);
    await write(path.join(root, "characters.json"), list);
    return c;
  } finally {
    await release();
  }
}
export async function nativeMediaGenerate(input) {
  const selection = await read(path.join(root, "selection.json"), {
    image: "klein",
    video: "ltx",
  });
  input = {
    imageModel: selection.image,
    videoModel: selection.video,
    ...input,
  };
  await syncMediaPacks();
  const plan = nativeMediaPlan(
    input,
    input.kind === "video" ? await videoHardware() : undefined,
  );
  if (plan.characterId) {
    const c = (await read(path.join(root, "characters.json"), [])).find(
      (c) => c.id === plan.characterId,
    );
    if (!c) throw Error("Character not found");
    const { trainedCharacterAdapter } =
      await import("./character-training.mjs");
    plan.adapter = await trainedCharacterAdapter(c);
    plan.references = [...new Set([...c.references, ...plan.references])];
    if (plan.references.length > 4)
      throw Error("Choose up to four character and scene references combined");
  }
  plan.imagePrompt = plan.references.length
    ? "Preserve the same person, face, body proportions and identifying features from the supplied reference images. " +
      plan.prompt
    : plan.prompt;
  if (plan.adapter) {
    plan.imageSteps = 28;
    if (plan.kind === "image" && input.advanced?.steps === undefined)
      plan.steps = 28;
  }
  if (plan.adapter)
    plan.imagePrompt =
      plan.adapter.trigger +
      ", a " +
      plan.adapter.appearance +
      ". " +
      plan.imagePrompt;
  if (plan.shots.length) {
    const { characterRuntimeReady } = await import("./character-training.mjs");
    if (!(await characterRuntimeReady()))
      throw Error("Download character training tools for longer videos first");
  }
  const status = await nativeMediaStatus();
  for (const [kind, selection] of [
    ["image", plan.imageModel],
    ["video", plan.videoModel],
  ]) {
    if (
      !nativeCatalog.some(
        (p) => p.kind === kind && p.id === selection && !p.hidden,
      )
    )
      throw Error("Select an installed matching generation model");
  }
  if (plan.adapter && plan.imageModel !== "klein")
    throw Error(
      "Trained characters require their original image base; select FLUX.2 Klein 4B",
    );
  if (!status.available)
    throw Error(
      status.supported
        ? "The bundled media engine is missing; reinstall crackedcode"
        : "Native media requires Apple silicon and macOS 26 or later",
    );
  const needed =
    plan.kind === "video"
      ? plan.adapter
        ? [plan.videoModel]
        : [plan.imageModel, plan.videoModel]
      : plan.adapter
        ? []
        : [plan.imageModel];
  for (const p of needed.map((id) => status.packs.find((p) => p.id === id))) {
    if (!p?.compatible)
      throw Error("This model exceeds the estimated memory budget");
    if (!p.installed) throw Error("Download " + p.name + " in Models first");
  }
  plan.modelSnapshots = needed.map((packId) => {
    const p = nativeCatalog.find((p) => p.id === packId);
    return {
      id: p.id,
      files: p.files.map(({ filename, repo, revision, sha256 }) => ({
        filename,
        repo,
        revision,
        sha256,
      })),
    };
  });
  const references = [];
  for (const r of plan.references) {
    const a = await mediaAsset(r);
    if (!a.mime.startsWith("image/")) throw Error("Choose image references");
    references.push(a.path);
  }
  const release = await lock("generation");
  const job = {
    id: crypto.randomUUID(),
    engine: "native",
    ...plan,
    status: "queued",
    stage: "Starting",
    ownerPID: process.pid,
    createdAt: Date.now(),
    outputs: [],
  };
  try {
    await commitJob(job);
  } catch (e) {
    await release();
    throw e;
  }
  active = { job, child: null, promise: null };
  active.promise = run(job, references)
    .catch(() => {})
    .finally(async () => {
      active = null;
      await release();
    });
  return job;
}
async function run(job, references) {
  const dir = path.join(root, "runs", job.id);
  let timer;
  try {
    await fs.mkdir(dir, { recursive: true });
    job.status = "running";
    await commitJob(job);
    async function stage(packId, refs, output, overrides = {}) {
      const stagePlan = {
        ...job,
        ...overrides,
        videoModelRoot: path.join(root, "models", job.videoModel || "ltx"),
      };
      const latest = await read(jobFile(job.id), null);
      if (job.cancelRequested || latest?.cancelRequested) {
        job.cancelRequested = true;
        throw Error("Cancelled");
      }
      const pack = nativeCatalog.find((p) => p.id === packId),
        pipeline = pack.pipeline || pack.id,
        image = pack.kind === "image",
        paths = Object.fromEntries(
          pack.files.map((a) => [a.role, file(pack, a)]),
        );
      job.stage = job.edit
        ? "Fixing region"
        : image
          ? job.kind === "video"
            ? "Composing first frame"
            : "Generating image"
          : "Generating video";
      delete job.progress;
      await commitJob(job);
      if (job.cancelRequested) throw Error("Cancelled");
      if (pipeline === "ltx" || (image && job.adapter?.engine === "mlx")) {
        const { generateCharacterImage, generateLocalVideo, regionLocalVideo } =
          await import("./character-training.mjs");
        const generate =
          pipeline === "ltx"
            ? job.edit
              ? regionLocalVideo
              : generateLocalVideo
            : generateCharacterImage;
        let started = Date.now(),
          phase;
        timer = setInterval(async () => {
          try {
            if ((await read(jobFile(job.id), null))?.cancelRequested) {
              job.cancelRequested = true;
              active.child?.kill("SIGTERM");
            }
          } catch {}
        }, 500);
        try {
          await generate(stagePlan, refs, output, {
            onChild: (child) => {
              active.child = child;
            },
            onEvent: (e) => {
              if (e.stage && e.stage !== phase) {
                phase = e.stage;
                started = Date.now();
                delete job.progress;
              }
              if (pipeline === "ltx" && e.stage) job.stage = e.stage;
              for (const key of ["window", "totalWindows", "secondsGenerated"])
                if (e[key] !== undefined) job[key] = e[key];
              if (e.stage?.startsWith("Decoding")) delete job.progress;
              if (e.step) {
                const remaining = Math.max(
                  0,
                  Math.round(
                    ((Date.now() - started) / 1000 / e.step) *
                      (e.total - e.step),
                  ),
                );
                job.progress = {
                  step: e.step,
                  total: e.total,
                  eta:
                    Math.floor(remaining / 60) +
                    ":" +
                    String(remaining % 60).padStart(2, "0"),
                };
              }
            },
          });
        } finally {
          clearInterval(timer);
          active.child = null;
        }
      } else
        await new Promise((resolve, reject) => {
          const child = spawn(
            binary,
            nativeMediaArgs(
              stagePlan,
              { ...pack, id: pipeline },
              paths,
              refs,
              output,
            ),
            {
              cwd: dir,
              env: { ...process.env, PATH: "/usr/bin:/bin" },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          active.child = child;
          let tail = "",
            applied = null;
          const consume = (b) => {
            tail = (tail + b.toString()).slice(-2000);
            const count = [
              ...tail.matchAll(
                /\((\d+) \/ (\d+)\) LoRA tensors have been applied/g,
              ),
            ].at(-1);
            if (count) applied = [Number(count[1]), Number(count[2])];
            const progress = nativeMediaProgress(
              tail,
              image && job.kind === "video" ? job.imageSteps || 4 : job.steps,
            );
            if (progress) {
              job.progress = progress;
              if (progress.step === progress.total)
                job.stage =
                  pipeline === "wan" ? "Decoding video" : "Decoding image";
            }
          };
          child.stdout.on("data", consume);
          child.stderr.on("data", consume);
          child.on("error", reject);
          child.on("close", (code, signal) => {
            active.child = null;
            if (job.cancelRequested || signal === "SIGTERM")
              reject(Error("Cancelled"));
            else if (code !== 0)
              reject(
                Error(
                  "Native model generation failed. " +
                    tail.replace(/\u001b\[[0-9;]*m/g, "").slice(-500),
                ),
              );
            else if (
              image &&
              job.adapter &&
              (!applied ||
                applied[0] !== job.adapter.tensors ||
                applied[1] !== job.adapter.tensors)
            )
              reject(
                Error("The image engine did not apply every character weight"),
              );
            else resolve();
          });
          timer = setInterval(async () => {
            try {
              const latest = await read(jobFile(job.id), null);
              if (latest?.cancelRequested) {
                job.cancelRequested = true;
                child.kill("SIGTERM");
              }
            } catch {}
          }, 500);
        });
      clearInterval(timer);
      const bytes = await fs.readFile(output);
      if (bytes.length < 128 || bytes.length > 256 * 1024 ** 2)
        throw Error("Native output has an invalid size");
      const video = pipeline === "wan" || pipeline === "ltx";
      const mp4 = pipeline === "ltx";
      if (
        video
          ? mp4
            ? bytes.subarray(4, 8).toString() !== "ftyp"
            : !bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))
          : !bytes
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      )
        throw Error("Native output has an invalid format");
      if (overrides.raw) return output;
      return saveAsset(
        bytes,
        video ? (mp4 ? "mp4" : "webm") : "png",
        video ? (mp4 ? "video/mp4" : "video/webm") : "image/png",
        "generated",
      );
    }
    let firstFrame, result;
    if (job.edit && job.kind === "image") {
      result = await imageRegionFix(job, dir, stage);
    } else if (job.edit) {
      const source = await mediaAsset(job.edit.source),
        mask = await mediaAsset(job.edit.mask);
      result = await stage(job.videoModel, [], path.join(dir, "output.mp4"), {
        editSourcePath: source.path,
        editMaskPath: mask.path,
      });
    } else if (job.kind === "video" && job.shots.length) {
      const sources = [];
      for (const [index, shot] of job.shots.entries()) {
        job.shot = index + 1;
        job.totalShots = job.shots.length;
        const keyframe = await stage(
          job.imageModel,
          references,
          path.join(dir, `frame-${index}.png`),
          { seed: job.seed + index },
        );
        firstFrame ||= keyframe;
        const shotFile = path.join(dir, `shot-${index}.mp4`);
        await stage(
          job.videoModel,
          [(await mediaAsset(keyframe.id)).path],
          shotFile,
          { frames: shot.frames, seed: job.seed + index },
        );
        sources.push({ file: shotFile, frames: shot.frames - 1 });
      }
      job.stage = "Assembling video";
      delete job.progress;
      await commitJob(job);
      const { assembleCharacterVideo } =
        await import("./character-training.mjs");
      const movie = path.join(dir, "output.mp4");
      await assembleCharacterVideo(
        {
          sources,
          output: movie,
          width: job.width,
          height: job.height,
          fps: job.fps,
        },
        dir,
      );
      result = await saveAsset(
        await fs.readFile(movie),
        "mp4",
        "video/mp4",
        "generated",
      );
    } else {
      if (job.kind === "video") {
        firstFrame = await stage(
          job.imageModel,
          references,
          path.join(dir, "first-frame.png"),
        );
        references = [(await mediaAsset(firstFrame.id)).path];
      }
      result = await stage(
        job.model,
        references,
        path.join(dir, job.kind === "video" ? "output.mp4" : "output.png"),
      );
    }
    const latest = await read(jobFile(job.id), null);
    if (latest?.cancelRequested || job.cancelRequested) {
      job.status = "cancelled";
      job.stage = "Cancelled";
    } else {
      job.outputs = [result, ...(firstFrame ? [firstFrame] : [])];
      job.status = "complete";
      job.stage = "Complete";
    }
  } catch (e) {
    job.status =
      job.cancelRequested || e.message === "Cancelled" ? "cancelled" : "failed";
    job.error = job.status === "failed" ? e.message : undefined;
    job.stage = job.status === "failed" ? "Failed" : "Cancelled";
  } finally {
    clearInterval(timer);
    job.completedAt = Date.now();
    await commitJob(job);
    await fs.rm(dir, { recursive: true, force: true });
  }
}
function runTool(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let tail = "";
    child.stderr.on("data", (b) => {
      tail = (tail + b).slice(-500);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(Error("Could not read the image. " + tail.trim())),
    );
  });
}
async function sourcePixels(asset, dir) {
  let bytes = await fs.readFile(asset.path),
    image;
  if (asset.mime === "image/png")
    try {
      image = decodePng(bytes);
    } catch {}
  if (!image) {
    // JPEG, WebP and PNG variants this codec does not read are normalized by macOS Image I/O.
    const file = path.join(dir, "source.png");
    await runTool("/usr/bin/sips", [
      "-s",
      "format",
      "png",
      asset.path,
      "--out",
      file,
    ]);
    image = decodePng(await fs.readFile(file));
  }
  return {
    width: image.width,
    height: image.height,
    rgb: rgbaToRgb(image.data),
  };
}
async function imageRegionFix(job, dir, stage) {
  const source = await sourcePixels(await mediaAsset(job.edit.source), dir);
  const { width, height } = source;
  const marked = maskFromRgba(
    decodePng(await fs.readFile((await mediaAsset(job.edit.mask)).path)),
  );
  if (marked.width !== width || marked.height !== height)
    throw Error("The marked region does not match the image size");
  const crop = regionCrop(marked.bounds, width, height);
  const scale = crop.workWidth / crop.width,
    radius = Math.max(3, Math.round(Math.min(width, height) / 160));
  // The model sees a context crop scaled to its working size, with the mark grown so seams are regenerated too.
  const cropImage = path.join(dir, "crop.png"),
    cropMask = path.join(dir, "crop-mask.png");
  await fs.writeFile(
    cropImage,
    encodePng(
      crop.workWidth,
      crop.workHeight,
      resizePixels(
        cropPixels(source.rgb, width, 3, crop),
        crop.width,
        crop.height,
        3,
        crop.workWidth,
        crop.workHeight,
      ),
    ),
  );
  const workMask = resizePixels(
    cropPixels(marked.mask, width, 1, crop).map((v) => v * 255),
    crop.width,
    crop.height,
    1,
    crop.workWidth,
    crop.workHeight,
  ).map((v) => (v > 0 ? 1 : 0));
  const grown = growMask(
    workMask,
    crop.workWidth,
    crop.workHeight,
    Math.ceil(radius * 2 * scale) + 4,
  );
  await fs.writeFile(
    cropMask,
    encodePng(
      crop.workWidth,
      crop.workHeight,
      grown.map((v) => v * 255),
      1,
    ),
  );
  const output = await stage(
    job.imageModel,
    [cropImage],
    path.join(dir, "fixed.png"),
    {
      kind: "image",
      width: crop.workWidth,
      height: crop.workHeight,
      steps: 4,
      imagePrompt: job.prompt,
      editImage: cropImage,
      editMask: cropMask,
      adapter: undefined,
      raw: true,
    },
  );
  const fixed = decodePng(await fs.readFile(output));
  if (fixed.width !== crop.workWidth || fixed.height !== crop.workHeight)
    throw Error("The image engine returned the wrong size");
  const back = resizePixels(
    rgbaToRgb(fixed.data),
    crop.workWidth,
    crop.workHeight,
    3,
    crop.width,
    crop.height,
  );
  const generated = Uint8Array.from(source.rgb);
  for (let y = 0; y < crop.height; y++)
    generated.set(
      back.subarray(y * crop.width * 3, (y + 1) * crop.width * 3),
      ((crop.y + y) * width + crop.x) * 3,
    );
  const pixels = compositePixels(
    source.rgb,
    generated,
    featherMask(marked.mask, width, height, radius),
  );
  return saveAsset(
    encodePng(width, height, pixels),
    "png",
    "image/png",
    "generated",
  );
}
export async function nativeMediaEdit(input) {
  const source = await mediaAsset(id(input?.source));
  const request = nativeEditRequest(input, source);
  let marked;
  try {
    marked = maskFromRgba(decodePng(Buffer.from(input.mask, "base64")));
  } catch (e) {
    throw Error(
      e.message === "Mark the part to fix"
        ? e.message
        : "The marked region is not a valid image",
    );
  }
  if (request.kind === "image" && source.mime === "image/png") {
    const size = decodePngSize(await fs.readFile(source.path));
    if (size && (size.width !== marked.width || size.height !== marked.height))
      throw Error("The marked region does not match the image size");
  }
  await syncMediaPacks();
  const status = await nativeMediaStatus();
  if (!status.available)
    throw Error(
      status.supported
        ? "The bundled media engine is missing; reinstall crackedcode"
        : "Native media requires Apple silicon and macOS 26 or later",
    );
  if (!status.regionEdit[request.kind])
    throw Error(
      request.kind === "image"
        ? "Download FLUX.2 Klein 4B in Models first"
        : "Download LTX-2.3 Distilled in Models first",
    );
  const model = request.kind === "image" ? "klein" : "ltx",
    pack = nativeCatalog.find((p) => p.id === model);
  const maskAsset = await saveAsset(
    encodePng(
      marked.width,
      marked.height,
      marked.mask.map((v) => v * 255),
      1,
    ),
    "png",
    "image/png",
    "edit-mask",
  );
  const release = await lock("generation");
  const job = {
    id: crypto.randomUUID(),
    engine: "native",
    kind: request.kind,
    model,
    imageModel: "klein",
    videoModel: "ltx",
    prompt: request.prompt,
    references: [],
    characterId: null,
    width: marked.width,
    height: marked.height,
    seed: request.seed ?? crypto.randomInt(0, 2147483647),
    steps: request.kind === "image" ? 4 : 8,
    shots: [],
    edit: {
      source: source.id,
      sourceMime: source.mime,
      mask: maskAsset.id,
      ...(request.kind === "video"
        ? { startSeconds: request.startSeconds, endSeconds: request.endSeconds }
        : {}),
    },
    renderProfile:
      request.kind === "video" ? { decodeBudgetGB: 12 } : undefined,
    modelSnapshots: [
      {
        id: pack.id,
        files: pack.files.map(({ filename, repo, revision, sha256 }) => ({
          filename,
          repo,
          revision,
          sha256,
        })),
      },
    ],
    presetVersion: 5,
    status: "queued",
    stage: "Starting",
    ownerPID: process.pid,
    createdAt: Date.now(),
    outputs: [],
  };
  try {
    await commitJob(job);
  } catch (e) {
    await release();
    throw e;
  }
  active = { job, child: null, promise: null };
  active.promise = run(job, [])
    .catch(() => {})
    .finally(async () => {
      active = null;
      await release();
    });
  return job;
}
/** Keep a finished fix in history, or discard it and delete its output. */
export async function nativeMediaEditDecision(input) {
  const jobId = id(input?.id);
  if (typeof input.keep !== "boolean") throw Error("Choose keep or discard");
  const release = await lock("job-" + jobId);
  try {
    const job = await read(jobFile(jobId), null);
    if (!job?.edit) throw Error("Fix not found");
    if (job.status !== "complete") throw Error("Wait for the fix to finish");
    if (job.edit.decision) return job;
    if (input.keep) {
      job.edit.decision = "kept";
      await write(jobFile(jobId), job);
      return job;
    }
    await fs.rm(jobFile(jobId), { force: true });
    for (const a of [...job.outputs.map((a) => a.id), job.edit.mask])
      await removeAsset(a).catch(() => {});
    return { id: jobId, discarded: true };
  } finally {
    await release();
  }
}
export async function nativeMediaCancel(jobId) {
  id(jobId);
  if (active?.job.id === jobId) {
    active.job.cancelRequested = true;
    active.child?.kill("SIGTERM");
  }
  return mutateJob(jobId, (job) => {
    if (!job) throw Error("Generation not found");
    if (["queued", "running"].includes(job.status)) job.cancelRequested = true;
    return job;
  });
}
process.on("exit", () => active?.child?.kill("SIGTERM"));
