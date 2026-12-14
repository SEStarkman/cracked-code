// Pinned Python media runtime: long-video assembly, LTX video and region fixes.
import { managedMediaRuntimeStatus } from "./managed-media-runtime.mjs";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { state } from "./state.mjs";
import { verifiedDownload } from "./downloads.mjs";
import { readJSON as read, writeJSON as write } from "./json-file.mjs";
import { nativeRoot, nativeLock } from "./native-media.mjs";
export const mediaRuntime = JSON.parse(
  await fs.readFile(new URL("./media-runtime.json", import.meta.url), "utf8"),
);
// The data folder keeps its original name so existing installs reuse the runtime.
const root = path.join(nativeRoot, "training"),
  runtime = path.join(root, "runtime", mediaRuntime.version);
const python = path.join(runtime, "python/bin/python3.13"),
  worker = fileURLToPath(new URL("./media-worker/worker.py", import.meta.url));
let setup = null;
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
  os.totalmem() >= mediaRuntime.minimumMemoryGB * 1024 ** 3;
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
          "Managed media file failed verification; move it aside before retrying",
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
// The worker writes machine events to stdout and tqdm progress to stderr.
// Never merge the two streams before reconstructing JSON lines.
export function workerEventReader(onEvent) {
  let pending = "";
  return (stream, chunk) => {
    if (stream !== "stdout") return;
    pending += chunk.toString();
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (!line.startsWith("CRACKEDCODE_EVENT ")) continue;
      let event;
      try {
        event = JSON.parse(line.slice(18));
      } catch {
        continue;
      }
      if (event && typeof event === "object" && !Array.isArray(event))
        onEvent(event);
    }
    if (pending.length > 65536) pending = "";
  };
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
    const events = workerEventReader((e) => {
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
              "Local media process failed: " +
                tail.replace(/\u001b\[[0-9;]*m/g, "").slice(-900),
          ),
        );
    });
  });
}
export async function mediaRuntimeReady() {
  return (await managedMediaRuntimeStatus(runtime, mediaRuntime)).ready;
}
export async function mediaRuntimeStatus() {
  return {
    ...(await managedMediaRuntimeStatus(runtime, mediaRuntime)),
    setup: setup?.state || (await read(path.join(root, "setup.json"), null)),
  };
}
export function mediaRuntimePause() {
  if (setup) setup.pause = true;
  setup?.controller.abort();
  return { paused: true };
}
export async function stopMediaRuntime() {
  mediaRuntimePause();
  if (setup) await setup.promise;
}
export async function installMediaRuntime() {
  if (state.offline) throw Error("Downloads are disabled in offline mode");
  if (!compatible())
    throw Error(
      "Media tools require Apple silicon, macOS 26, and an estimated 64 GB memory",
    );
  if (await mediaRuntimeReady()) return { status: "complete", stage: "Ready" };
  if (setup) return setup.state;
  const release = await nativeLock("media-runtime-setup"),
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
      if (!(await mediaRuntimeReady())) {
        await fs.rm(path.join(runtime, "ready.json"), { force: true });
        await download([
          {
            a: mediaRuntime.python,
            file: path.join(root, "downloads/python.tar.gz"),
          },
          ...mediaRuntime.packages.map((a) => ({
            a,
            file: path.join(root, "downloads/wheels", a.filename),
          })),
        ]);
        controller.signal.throwIfAborted();
        s.stage = "Installing local media tools";
        s.status = "installing";
        await runMediaProcess(
          "/usr/bin/tar",
          ["-xzf", path.join(root, "downloads/python.tar.gz"), "-C", runtime],
          { signal: controller.signal },
        );
        const requirements = path.join(runtime, "requirements.txt");
        await fs.writeFile(
          requirements,
          mediaRuntime.packages
            .map((a) => `${a.name}==${a.version} --hash=sha256:${a.sha256}`)
            .join("\n"),
        );
        await runMediaProcess(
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
        await runMediaProcess(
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
          version: mediaRuntime.version,
        });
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
async function runWorker(mode, request, dir, options = {}) {
  const requestFile = path.join(dir, mode + ".json");
  await write(requestFile, request);
  const log = await fs.open(path.join(dir, mode + ".log"), "a");
  try {
    return await runMediaProcess(
      python,
      ["-I", "-B", "-u", worker, mode, requestFile],
      { logFile: log, onChild: options.onChild, onEvent: options.onEvent },
    );
  } finally {
    await log.close();
  }
}
export async function assembleVideo(request, dir) {
  if (!(await mediaRuntimeReady()))
    throw Error("Download media tools for longer videos");
  return runWorker("assemble", request, dir);
}
process.on("exit", () => setup?.controller.abort());

export async function generateLocalVideo(
  plan,
  references,
  output,
  options = {},
) {
  if (!(await mediaRuntimeReady()))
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
    options,
  );
  if (!result.generatedVideo)
    throw Error("Local video generation did not complete");
  return result;
}

export async function regionLocalVideo(plan, references, output, options = {}) {
  if (!(await mediaRuntimeReady()))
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
    options,
  );
  if (!result.editedVideo) throw Error("The video fix did not complete");
  return result;
}
