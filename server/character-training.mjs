import { managedMediaRuntimeStatus } from "./managed-media-runtime.mjs";
import { trainingEventReader } from "./training-events.mjs";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { state } from "./state.mjs";
import { verifiedDownload } from "./downloads.mjs";
import { mediaAsset, saveAsset } from "./media.mjs";
import {
  nativeRoot,
  nativeLock,
  nativeRead as read,
  nativeWrite as write,
  nativeId as uuid,
  nativeCatalog,
  nativeMediaArgs,
  nativeBinary,
  nativeMediaStatus,
} from "./native-media.mjs";
export const trainingRuntime = JSON.parse(
  await fs.readFile(
    new URL("./training-runtime.json", import.meta.url),
    "utf8",
  ),
);
export const trainingModels = JSON.parse(
  await fs.readFile(
    new URL("./training-model-catalog.json", import.meta.url),
    "utf8",
  ),
);
const root = path.join(nativeRoot, "training"),
  runtime = path.join(root, "runtime", trainingRuntime.version),
  models = path.join(root, "models");
const python = path.join(runtime, "python/bin/python3.13"),
  worker = fileURLToPath(new URL("./training/worker.py", import.meta.url));
let setup = null,
  active = null;
const env = () => ({
  ...process.env,
  PATH: "/usr/bin:/bin",
  PYTHONPATH: "",
  PYTHONHOME: "",
  HF_HUB_OFFLINE: "1",
  TRANSFORMERS_OFFLINE: "1",
  HF_HUB_DISABLE_TELEMETRY: "1",
  HF_HOME: path.join(root, "cache"),
  MPLCONFIGDIR: path.join(root, "cache/matplotlib"),
  TOKENIZERS_PARALLELISM: "false",
});
const compatible = () =>
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  Number(os.release().split(".")[0]) >= 25 &&
  os.totalmem() >= trainingRuntime.minimumMemoryGB * 1024 ** 3;
async function hashFile(file) {
  const h = crypto.createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest("hex");
}
async function verified(file, a) {
  const stat = await fs.stat(file).catch(() => null),
    r = await read(file + ".verified.json", null);
  return !!(
    stat &&
    stat.size === a.size &&
    r?.sha256 === a.sha256 &&
    r.mtime === stat.mtimeMs
  );
}
async function artifact(a, file, controller, progress) {
  if (!(await verified(file, a))) {
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.size === a.size) {
      if ((await hashFile(file)) !== a.sha256)
        throw Error(
          "Managed training file failed verification; move it aside before retrying",
        );
    } else
      await verifiedDownload(a, file, {
        signal: controller.signal,
        onProgress: progress,
      });
    await write(file + ".verified.json", {
      sha256: a.sha256,
      mtime: (await fs.stat(file)).mtimeMs,
    });
  }
}
export async function runMediaProcess(
  exe,
  args,
  { signal, onEvent = () => {}, onChild = () => {}, logFile } = {},
) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      env: env(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "",
      result = {};
    onChild(child);
    const stop = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", stop, { once: true });
    const events = trainingEventReader((e) => {
      result = { ...result, ...e };
      onEvent(e);
    });
    const consume = (stream, b) => {
      const text = b.toString();
      tail = (tail + text).slice(-10000);
      if (logFile) logFile.write(text);
      events(stream, b);
    };
    child.stdout.on("data", (b) => consume("stdout", b));
    child.stderr.on("data", (b) => consume("stderr", b));
    child.on("error", reject);
    child.on("close", (code, signalName) => {
      signal?.removeEventListener("abort", stop);
      if (code === 0) resolve({ ...result, log: tail });
      else
        reject(
          Error(
            result.error ||
              "Local character process failed: " +
                tail.replace(/\u001b\[[0-9;]*m/g, "").slice(-900),
          ),
        );
    });
  });
}
const runProcess = runMediaProcess;
export async function characterRuntimeReady() {
  return (await managedMediaRuntimeStatus(runtime, trainingRuntime)).ready;
}
async function ready() {
  if (!(await characterRuntimeReady())) return false;
  for (const p of trainingModels)
    for (const a of p.files)
      if (!(await verified(path.join(models, p.id, a.filename), a)))
        return false;
  return true;
}
export async function characterRuntimeStatus() {
  return {
    ...(await managedMediaRuntimeStatus(runtime, trainingRuntime)),
    setup: setup?.state || (await read(path.join(root, "setup.json"), null)),
  };
}
export async function characterTrainingStatus() {
  return {
    compatible: compatible(),
    minimumMemoryGB: trainingRuntime.minimumMemoryGB,
    ready: await ready(),
    size:
      trainingRuntime.python.size +
      trainingRuntime.packages.reduce((s, p) => s + p.size, 0) +
      trainingModels.reduce(
        (s, p) => s + p.files.reduce((n, a) => n + a.size, 0),
        0,
      ),
    setup: setup?.state || (await read(path.join(root, "setup.json"), null)),
    jobs: await characterTrainingList(),
  };
}
export const characterTrainingInstall = () => installRuntime(true, "training");
export const characterRuntimeInstall = () => installRuntime(false, "video");
export function characterRuntimePause() {
  if (setup?.owner === "video") characterTrainingPauseSetup();
}
async function installRuntime(includeModels, owner) {
  if (state.offline) throw Error("Downloads are disabled in offline mode");
  if (!compatible())
    throw Error(
      "Media tools require Apple silicon, macOS 26, and an estimated 64 GB memory",
    );
  if (includeModels ? await ready() : await characterRuntimeReady())
    return { status: "complete", stage: "Ready" };
  if (setup) {
    if (includeModels) {
      setup.needsModels = true;
      setup.owner = "training";
    }
    return setup.state;
  }
  const release = await nativeLock("training-setup"),
    controller = new AbortController(),
    s = {
      status: "downloading",
      stage: "Downloading media tools",
      bytes: 0,
      size: 0,
    };
  setup = {
    controller,
    state: s,
    child: null,
    promise: null,
    needsModels: includeModels,
    owner,
  };
  setup.promise = (async () => {
    try {
      await fs.mkdir(runtime, { recursive: true });
      const progress = new Map();
      async function download(all) {
        s.size += all.reduce((v, { a }) => v + a.size, 0);
        let cursor = 0,
          failure;
        const workers = await Promise.allSettled(
          Array.from({ length: 3 }, async () => {
            try {
              while (cursor < all.length) {
                const { a, file } = all[cursor++];
                controller.signal.throwIfAborted();
                await artifact(a, file, controller, (bytes, status) => {
                  progress.set(file, bytes);
                  s.bytes = [...progress.values()].reduce((a, b) => a + b, 0);
                  s.stage =
                    status === "verifying"
                      ? "Verifying media files"
                      : "Downloading media files";
                });
                progress.set(file, a.size);
                s.bytes = [...progress.values()].reduce((a, b) => a + b, 0);
              }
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
        const rejected = workers.find((r) => r.status === "rejected");
        if (rejected) throw rejected.reason;
      }
      if (!(await characterRuntimeReady())) {
        await fs.rm(path.join(runtime, "ready.json"), { force: true });
        await download([
          {
            a: trainingRuntime.python,
            file: path.join(root, "downloads/python.tar.gz"),
          },
          ...trainingRuntime.packages.map((a) => ({
            a,
            file: path.join(root, "downloads/wheels", a.filename),
          })),
        ]);
        controller.signal.throwIfAborted();
        s.stage = "Installing local media tools";
        s.status = "installing";
        await runProcess(
          "/usr/bin/tar",
          ["-xzf", path.join(root, "downloads/python.tar.gz"), "-C", runtime],
          { signal: controller.signal },
        );
        const requirements = path.join(runtime, "requirements.txt");
        await fs.writeFile(
          requirements,
          trainingRuntime.packages
            .map((a) => `${a.name}==${a.version} --hash=sha256:${a.sha256}`)
            .join("\n"),
        );
        await runProcess(
          python,
          [
            "-I",
            "-m",
            "pip",
            "--isolated",
            "install",
            "--no-index",
            "--no-deps",
            "--force-reinstall",
            "--require-hashes",
            "--find-links",
            path.join(root, "downloads/wheels"),
            "-r",
            requirements,
          ],
          { signal: controller.signal },
        );
        await runProcess(
          python,
          [
            "-I",
            "-c",
            "import mlx.core as mx, mflux, av, cv2, mlx_arsenal, mlx_lm, imageio_ffmpeg; from transformers import Florence2ForConditionalGeneration; assert mx.default_device().type == mx.gpu",
          ],
          { signal: controller.signal },
        );
        controller.signal.throwIfAborted();
        await write(path.join(runtime, "ready.json"), {
          version: trainingRuntime.version,
        });
      }
      if (setup.needsModels) {
        s.status = "downloading";
        await download(
          trainingModels.flatMap((p) =>
            p.files.map((a) => ({
              a,
              file: path.join(models, p.id, a.filename),
            })),
          ),
        );
      }
      controller.signal.throwIfAborted();
      s.status = "complete";
      s.stage = "Ready";
    } catch (e) {
      s.status = setup.pause ? "paused" : "failed";
      s.error = setup.pause ? undefined : e.message;
      controller.abort();
    } finally {
      await write(path.join(root, "setup.json"), s);
      setup = null;
      await release();
    }
  })();
  return s;
}
export function characterTrainingPauseSetup() {
  if (setup) setup.pause = true;
  setup?.controller.abort();
  return { paused: true };
}
const jobPath = (id) => path.join(root, "jobs", uuid(id), "job.json");
async function saveJob(j) {
  j.updatedAt = Date.now();
  await write(jobPath(j.id), j);
}
export async function characterTrainingList() {
  const dirs = await fs.readdir(path.join(root, "jobs")).catch(() => []),
    list = [];
  for (const d of dirs) {
    if (!/^[a-f0-9-]{36}$/.test(d)) continue;
    const j = await read(jobPath(d), null);
    if (!j) continue;
    if (j.id === active?.job.id) {
      list.push({ ...active.job });
      continue;
    }
    if (["preparing", "training", "validating"].includes(j.status)) {
      let alive = true;
      try {
        process.kill(j.ownerPID, 0);
      } catch {
        alive = false;
      }
      if (!alive) {
        j.status = "interrupted";
        j.stage = "Interrupted";
        await saveJob(j);
      }
    }
    list.push(j);
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}
export function characterTrainingConfig({
  dataset,
  output,
  photoCount,
  steps,
  modelPath,
}) {
  return {
    model: "flux2-klein-base-4b",
    model_path: modelPath,
    data: dataset,
    seed: 42,
    steps: 50,
    guidance: 1,
    quantize: 8,
    gradient_checkpointing: true,
    cache_limit_gb: 8,
    max_resolution: 512,
    training_loop: {
      num_epochs: Math.ceil(steps / photoCount) + 2,
      batch_size: 1,
      timestep_low: 0,
      timestep_high: 50,
      timestep_type: "sigmoid",
    },
    optimizer: { name: "AdamW", learning_rate: 0.0001, max_grad_norm: 1 },
    checkpoint: { save_frequency: 25, output_path: output },
    lora_layers: {
      targets: ["to_q", "to_k", "to_v", "to_out"].map((a) => ({
        module_path: "transformer_blocks.{block}.attn." + a,
        rank: 16,
        blocks: { start: 0, end: 5 },
      })),
    },
  };
}
export async function characterTrainingStart(input) {
  if (!(await ready())) throw Error("Download character training tools first");
  if (
    !(await nativeMediaStatus()).packs.find((p) => p.id === "klein")?.installed
  )
    throw Error("Download the image model in Models first");
  if (!compatible())
    throw Error(
      "This computer does not meet the estimated training memory budget",
    );
  if (
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 60
  )
    throw Error("Name the character");
  const face = input.face,
    body = input.body;
  if (
    !Array.isArray(face) ||
    !Array.isArray(body) ||
    face.length < 3 ||
    body.length < 3 ||
    face.length + body.length > 40
  )
    throw Error(
      "Choose at least three face photos and three full-body photos, up to 40 total",
    );
  const ids = [...face, ...body];
  if (new Set(ids).size !== ids.length)
    throw Error("Choose different photos for each slot");
  const photos = [];
  for (const [role, values] of [
    ["face", face],
    ["body", body],
  ])
    for (const v of values) {
      const a = await mediaAsset(uuid(v));
      if (!["image/png", "image/jpeg", "image/webp"].includes(a.mime))
        throw Error("Choose PNG, JPEG or WebP photos");
      photos.push({ id: v, path: a.path, role });
    }
  const release = await nativeLock("generation");
  if (active) {
    await release();
    throw Error("A character is already training");
  }
  const job = {
    id: crypto.randomUUID(),
    characterId: crypto.randomUUID(),
    name: input.name.trim(),
    trigger: "ccchar" + crypto.randomBytes(5).toString("hex"),
    photos: photos.map(({ id, role }) => ({ id, role })),
    steps: 500,
    status: "preparing",
    stage: "Preparing photos",
    step: 0,
    ownerPID: process.pid,
    createdAt: Date.now(),
    runtimeVersion: trainingRuntime.version,
    presetVersion: 1,
  };
  try {
    await saveJob(job);
  } catch (e) {
    await release();
    throw e;
  }
  launch(job, release);
  return job;
}
function launch(job, release) {
  active = { job, child: null, pause: false, promise: null };
  active.promise = runTraining(job).finally(async () => {
    active = null;
    await release();
  });
}
async function checkpoints(dir) {
  const found = [];
  async function visit(p) {
    for (const d of await fs
      .readdir(p, { withFileTypes: true })
      .catch(() => [])) {
      const f = path.join(p, d.name);
      if (d.isDirectory()) await visit(f);
      else if (/^\d+_checkpoint\.zip$/.test(d.name)) found.push(f);
    }
  }
  await visit(dir);
  return found.sort(
    (a, b) =>
      Number(path.basename(b).split("_")[0]) -
      Number(path.basename(a).split("_")[0]),
  );
}
async function runWorker(mode, request, dir, job, options = {}) {
  const requestFile = path.join(dir, mode + ".json");
  await write(requestFile, request);
  const log = await fs.open(path.join(dir, mode + ".log"), "a"),
    owner = job.id && active?.job.id === job.id ? active : null;
  try {
    return await runProcess(
      python,
      ["-I", "-B", "-u", worker, mode, requestFile],
      {
        logFile: log,
        onChild: (child) => {
          if (owner) owner.child = child;
          options.onChild?.(child);
        },
        onEvent: (e) => {
          options.onEvent?.(e);
          if (e.stage) job.stage = e.stage;
          for (const k of [
            "step",
            "loss",
            "photo",
            "totalPhotos",
            "secondsPerStep",
          ])
            if (e[k] !== undefined) {
              if (mode === "generate" && k === "step")
                job.previewProgress = { step: e.step, total: e.total };
              else job[k] = e[k];
            }
        },
      },
    );
  } finally {
    if (owner) owner.child = null;
    await log.close();
  }
}
async function runTraining(job) {
  const dir = path.dirname(jobPath(job.id)),
    dataset = path.join(dir, "dataset"),
    manifest = path.join(dir, "dataset.json"),
    output = path.join(dir, "checkpoints");
  try {
    job.ownerPID = process.pid;
    job.error = undefined;
    job.inferencePresetVersion = 2;
    if (
      !(await fs.access(manifest).then(
        () => true,
        () => false,
      ))
    ) {
      job.status = "preparing";
      await saveJob(job);
      const photos = [];
      for (const a of job.photos)
        photos.push({ ...a, path: (await mediaAsset(a.id)).path });
      const result = await runWorker(
        "prepare",
        { models, dataset, manifest, trigger: job.trigger, photos },
        dir,
        job,
      );
      if (result.paused || active.pause) throw Error("Paused");
      if (!result.prepared) throw Error("Photo preparation did not complete");
    }
    const prepared = await read(manifest, null);
    if (!prepared?.photos?.length) throw Error("Prepared photos are missing");
    const caption =
      prepared.photos.find((p) => p.role === "face")?.caption || "";
    job.appearance = (
      caption.match(/\b(?:shows|depicts|features) (?:a|an) ([^.;]+)/i)?.[1] ||
      "person"
    )
      .split(/\b(?:wearing|standing|sitting|walking|against|looking)\b/i)[0]
      .trim()
      .slice(0, 200);
    if (active.pause) throw Error("Paused");
    job.status = "training";
    job.stage = "Loading training model";
    await saveJob(job);
    const config = path.join(dir, "config.json");
    await write(
      config,
      characterTrainingConfig({
        dataset,
        output,
        photoCount: job.photos.length,
        steps: job.steps,
        modelPath: path.join(models, "base"),
      }),
    );
    const candidates = await checkpoints(output);
    const resume = candidates.length
      ? (await runWorker("checkpoint", { candidates }, dir, job)).checkpoint
      : undefined;
    if (candidates.length && !resume)
      throw Error(
        "No valid training checkpoint remains; original photos are preserved",
      );
    const trained = await runWorker(
      "train",
      { config, resume, steps: job.steps, photoCount: job.photos.length },
      dir,
      job,
    );
    if (trained.paused || active.pause) throw Error("Paused");
    if (!trained.trained)
      throw Error("Training ended without a complete checkpoint");
    job.status = "validating";
    job.stage = "Checking trained weights";
    await saveJob(job);
    const checkpoint = (
      await runWorker(
        "checkpoint",
        { candidates: await checkpoints(output) },
        dir,
        job,
      )
    ).checkpoint;
    if (!checkpoint) throw Error("Training did not save weights");
    const adapterName = job.characterId + "_" + job.id,
      adapterDir = path.join(root, "adapters");
    await fs.mkdir(adapterDir, { recursive: true });
    const pending = path.join(dir, "adapter.safetensors");
    const converted = await runWorker(
      "convert",
      { checkpoint, output: pending, trigger: job.trigger },
      dir,
      job,
    );
    if (!converted.converted) throw Error("Adapter conversion failed");
    // Publish versioned file only after all projections are recognized and a real render succeeds.
    const adapterPath = path.join(adapterDir, adapterName + ".safetensors");
    await fs.copyFile(pending, adapterPath);
    const anchorFiles = [
      path.join(dir, "anchor-face.png"),
      path.join(dir, "anchor-body.png"),
    ];
    const referencePhotos = ["face", "body"].map(
      (role) => prepared.photos.find((p) => p.role === role)?.file,
    );
    if (referencePhotos.some((p) => !p))
      throw Error("Face and body photos are required");
    await runWorker(
      "anchors",
      { photos: referencePhotos, outputs: anchorFiles },
      dir,
      job,
    );
    const previews = [];
    for (const [i, prompt] of [
      `A studio portrait photograph of ${job.trigger}, a ${job.appearance}, neutral expression, natural light, grey background`,
      `A full body photograph of ${job.trigger}, a ${job.appearance}, wearing a blue shirt and jeans, standing in a garden. Preserve the face and body proportions of the person in the reference images.`,
    ].entries()) {
      if (active.pause) throw Error("Paused");
      job.stage = i ? "Validating full-body image" : "Validating portrait";
      await saveJob(job);
      const file = path.join(dir, "validation-" + i + ".png");
      const result = await runWorker(
        "generate",
        {
          model: path.join(models, "base"),
          adapter: adapterPath,
          tensors: converted.tensors,
          prompt,
          references: anchorFiles,
          width: 512,
          height: i ? 768 : 512,
          steps: 28,
          seed: 42,
          output: file,
        },
        dir,
        job,
      );
      if (!result.generated || result.adapterTensors !== converted.tensors)
        throw Error(
          "The character image engine did not apply every trained weight",
        );
      if (!i) {
        job.stage = "Checking character face";
        await saveJob(job);
        job.identity = (
          await runWorker(
            "identity",
            {
              models,
              references: prepared.photos
                .filter((p) => p.role === "face")
                .map((p) => p.file),
              image: file,
            },
            dir,
            job,
          )
        ).identity;
        if (!job.identity?.passed)
          throw Error(
            "The character preview did not match the uploaded face closely enough. No usable character was published; use clearer face photos and varied full-body photos",
          );
      }
      const bytes = await fs.readFile(file);
      if (
        !bytes
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      )
        throw Error("Character validation image is invalid");
      previews.push(
        await saveAsset(bytes, "png", "image/png", "character-validation"),
      );
    }
    const anchors = [];
    for (const f of anchorFiles)
      anchors.push(
        await saveAsset(
          await fs.readFile(f),
          "png",
          "image/png",
          "character-anchor",
        ),
      );
    if (active.pause) throw Error("Paused");
    const release = await nativeLock("characters");
    try {
      const chars = (
        await read(path.join(nativeRoot, "characters.json"), [])
      ).filter((c) => c.id !== job.characterId);
      chars.push({
        id: job.characterId,
        name: job.name,
        references: anchors.map((a) => a.id),
        createdAt: Date.now(),
        training: {
          status: "trained",
          jobId: job.id,
          trigger: job.trigger,
          appearance: job.appearance,
          identityMode: "adapter+references",
          identity: job.identity,
          adapterName,
          sha256: converted.sha256,
          tensors: converted.tensors,
          steps: job.steps,
          baseModel: "flux2-klein-base-4b",
          inferenceModel: "flux2-klein-base-4b-mlx",
          previews,
          validatedAt: Date.now(),
        },
      });
      await write(path.join(nativeRoot, "characters.json"), chars);
    } finally {
      await release();
    }
    job.status = "complete";
    job.stage = "Trained";
    job.previews = previews;
    job.adapter = {
      name: adapterName,
      sha256: converted.sha256,
      tensors: converted.tensors,
    };
    job.completedAt = Date.now();
  } catch (e) {
    job.status = active?.pause || e.message === "Paused" ? "paused" : "failed";
    job.stage = job.status === "paused" ? "Paused" : "Failed";
    job.error = job.status === "failed" ? e.message : undefined;
  } finally {
    await saveJob(job);
  }
}
export async function characterTrainingResume(id) {
  if (!compatible())
    throw Error(
      "This computer does not meet the estimated training memory budget",
    );
  if (!(await ready())) throw Error("Download character training tools first");
  const job = await read(jobPath(id), null);
  if (!job || !["paused", "interrupted", "failed"].includes(job.status))
    throw Error("This training run cannot be resumed");
  const release = await nativeLock("generation");
  launch(job, release);
  return job;
}
export async function characterTrainingPause(id) {
  uuid(id);
  if (active?.job.id !== id)
    throw Error("This window does not own that training run");
  active.pause = true;
  active.job.stage = "Saving checkpoint";
  active.child?.kill("SIGTERM");
  return { pausing: true };
}
export async function stopCharacterTraining() {
  characterTrainingPauseSetup();
  if (setup) await setup.promise;
  if (active) {
    active.pause = true;
    active.child?.kill("SIGTERM");
    await active.promise;
  }
}
export async function trainedCharacterAdapter(character) {
  const t = character.training;
  if (t?.status !== "trained") return null;
  if (!/^[a-f0-9-]{36}_[a-f0-9-]{36}$/.test(t.adapterName))
    throw Error("Invalid character adapter");
  const file = path.join(root, "adapters", t.adapterName + ".safetensors");
  if ((await hashFile(file)) !== t.sha256)
    throw Error("Character weights failed verification");
  const pack = trainingModels.find((p) => p.id === "base"),
    a = pack.files.find(
      (a) => a.filename === "transformer/diffusion_pytorch_model.safetensors",
    ),
    modelPath = path.join(models, "base");
  if (!(await verified(path.join(modelPath, a.filename), a)))
    throw Error("Download the matching character base model first");
  return {
    name: t.adapterName,
    dir: path.dirname(file),
    trigger: t.trigger,
    appearance: t.appearance || "person",
    sha256: t.sha256,
    tensors: t.tensors,
    modelPath,
    modelSha256: a.sha256,
    inferenceModel: "flux2-klein-base-4b-mlx",
    runtimeVersion: trainingRuntime.version,
    engine: "mlx",
  };
}
export async function assembleCharacterVideo(request, dir) {
  if (!(await characterRuntimeReady()))
    throw Error("Download character training tools for longer videos");
  return runWorker("assemble", request, dir, {});
}
process.on("exit", () => {
  active?.child?.kill("SIGTERM");
  setup?.controller.abort();
});

export async function generateCharacterImage(
  plan,
  references,
  output,
  options = {},
) {
  const result = await runWorker(
    "generate",
    {
      model: plan.adapter.modelPath,
      adapter: path.join(plan.adapter.dir, plan.adapter.name + ".safetensors"),
      tensors: plan.adapter.tensors,
      prompt: plan.imagePrompt || plan.prompt,
      references,
      output,
      width: plan.width,
      height: plan.height,
      steps: plan.kind === "video" ? plan.imageSteps || 28 : plan.steps,
      seed: plan.seed,
    },
    path.dirname(output),
    {},
    options,
  );
  if (!result.generated || result.adapterTensors !== plan.adapter.tensors)
    throw Error(
      "Character generation did not complete with every trained weight",
    );
  return result;
}

export async function generateLocalVideo(
  plan,
  references,
  output,
  options = {},
) {
  if (!(await characterRuntimeReady()))
    throw Error("Download media tools for video generation first");
  const result = await runWorker(
    "video",
    {
      model: path.join(
        plan.videoModelRoot || path.join(nativeRoot, "models/ltx"),
        "ltx",
      ),
      gemma: path.join(
        plan.videoModelRoot || path.join(nativeRoot, "models/ltx"),
        "gemma",
      ),
      prompt: plan.prompt,
      image: references[0] || null,
      width: plan.width,
      height: plan.height,
      frames: plan.frames,
      fps: plan.fps,
      seed: plan.seed,
      output,
      continuity: plan.continuity,
      decodeBudgetGB: plan.renderProfile?.decodeBudgetGB,
    },
    path.dirname(output),
    {},
    options,
  );
  if (!result.generatedVideo)
    throw Error("Local video generation did not complete");
  return result;
}

export async function regionLocalVideo(plan, references, output, options = {}) {
  if (!(await characterRuntimeReady()))
    throw Error("Download media tools for video generation first");
  const modelRoot = plan.videoModelRoot || path.join(nativeRoot, "models/ltx");
  const result = await runWorker(
    "region",
    {
      model: path.join(modelRoot, "ltx"),
      gemma: path.join(modelRoot, "gemma"),
      source: plan.editSourcePath,
      mask: plan.editMaskPath,
      startSeconds: plan.edit.startSeconds,
      endSeconds: plan.edit.endSeconds,
      prompt: plan.prompt,
      seed: plan.seed,
      output,
      decodeBudgetGB: plan.renderProfile?.decodeBudgetGB,
    },
    path.dirname(output),
    {},
    options,
  );
  if (!result.editedVideo) throw Error("The video fix did not complete");
  return result;
}
