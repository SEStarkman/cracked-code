import { validHubRepo } from "./hub-access.mjs";
import { modelContextProfile } from "./model-context.mjs";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { inspectMLX } from "./mlx-models.mjs";
import { draftWeight } from "./model-files.mjs";
import {
  ensureMLX,
  mlxRoot,
  mlxSetupStatus,
  pauseMLXSetup,
} from "./mlx-runtime.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dataDir, state, persist } from "./state.mjs";
import {
  hardwareInfo,
  assessHardware,
  availableMemoryGB,
  diskInfo,
} from "./hardware.mjs";
import { runtimePath, assetStatus } from "./assets.mjs";
import { verifiedDownload } from "./downloads.mjs";
const catalog = JSON.parse(
  await fs.readFile(new URL("./model-catalog.json", import.meta.url), "utf8"),
);
export const modelsDir =
  process.env.CRACKEDCODE_MODELS_DIR || path.join(dataDir, "models");
const downloadControllers = new Map();
export async function modelCatalog() {
  await fs.mkdir(modelsDir, { recursive: true });
  const disk = await diskInfo(modelsDir);
  return {
    entries: catalog.map((m) => ({
      ...m,
      ...assessHardware(hardwareInfo(), m.size),
      diskFits: disk.availableBytes > m.size + 512 * 1024 ** 2,
    })),
    hardware: hardwareInfo(),
    disk,
    assets: await assetStatus(),
  };
}
export function cancelDownloads() {
  for (const c of downloadControllers.values()) c.abort();
}
export async function installCatalogModel(id) {
  const m = catalog.find((m) => m.id === id);
  if (!m) throw new Error("Unknown model");
  const check = assessHardware(hardwareInfo(), m.size);
  if (!check.compatible) throw new Error(check.unavailable);
  return beginDownload(m.repo, m);
}
const home = os.homedir();
let known = new Map(),
  child = null,
  active = null,
  loading = null,
  lastLog = "";
export const downloads = new Map();
const fileId = (p) =>
  crypto.createHash("sha256").update(p).digest("hex").slice(0, 20);
const exists = async (p) => !!(await fs.stat(p).catch(() => null));
// The folder a library download was installed into, found through its receipt.
async function installFolder(dir, root) {
  while (dir !== root && dir.startsWith(root + path.sep)) {
    if (await exists(path.join(dir, ".source.json"))) return dir;
    dir = path.dirname(dir);
  }
  return null;
}
const modelRoots = () => [
  ...(process.env.CRACKEDCODE_ISOLATED === "1"
    ? []
    : [
        path.join(home, ".lmstudio/models"),
        path.join(home, "Library/Application Support/StarkLabs/LocalModels"),
        path.join(home, "Library/Application Support/crackedcode/models"),
      ]),
  modelsDir,
];
export async function discoverModels() {
  const found = [];
  async function walk(dir, source, root, depth = 0) {
    if (depth > 5 || found.length > 150) return;
    for (const e of await fs
      .readdir(dir, { withFileTypes: true })
      .catch(() => [])) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (
        e.isDirectory() &&
        !e.name.startsWith(".") &&
        !e.name.startsWith("runtime-") &&
        e.name !== "cache"
      )
        await walk(p, source, root, depth + 1);
      else if (
        e.isFile() &&
        e.name.endsWith(".gguf") &&
        !/mmproj|lora|imatrix/i.test(e.name) &&
        !draftWeight(e.name)
      ) {
        const stat = await fs.stat(p);
        if (stat.size < 1024 * 1024) continue;
        const siblings = await fs.readdir(dir);
        const projector = siblings.find((n) => /^mmproj.*\.gguf$/i.test(n));
        const shard = e.name.match(/-(\d{5})-of-(\d{5})\.gguf$/i);
        if (shard && Number(shard[1]) !== 1) continue;
        let weightBytes = stat.size,
          missingShard = false;
        if (shard) {
          weightBytes = 0;
          for (let i = 1; i <= Number(shard[2]); i++) {
            const name = e.name.replace(
              /-\d{5}-of-/,
              "-" + String(i).padStart(5, "0") + "-of-",
            );
            const part = await fs.stat(path.join(dir, name)).catch(() => null);
            if (!part) missingShard = true;
            else weightBytes += part.size;
          }
        }
        if (projector)
          weightBytes += (await fs.stat(path.join(dir, projector))).size;
        const assessment = assessHardware(hardwareInfo(), weightBytes);
        if (missingShard) {
          assessment.compatible = false;
          assessment.unavailable =
            "Download every shard before loading this model";
        }
        found.push({
          id: fileId(p),
          name: e.name
            .replace(/(-\d{5}-of-\d{5})?\.gguf$/i, "")
            .replaceAll("-", " "),
          filename: e.name,
          path: p,
          format: "GGUF",
          size: weightBytes,
          ...assessment,
          source,
          deletable:
            source === "crackedcode" &&
            !!(
              (await installFolder(dir, root)) ||
              (await exists(p + ".source.json"))
            ),
          projector: projector ? path.join(dir, projector) : null,
        });
      } else if (e.name === "config.json") {
        const model = await inspectMLX(dir);
        const origin = await fs
          .readFile(path.join(dir, ".source.json"), "utf8")
          .then(JSON.parse)
          .catch(() => null);
        if (model)
          found.push({
            id: fileId(dir),
            name: (typeof origin?.repo === "string"
              ? origin.repo.split("/").at(-1)
              : path.basename(dir)
            ).replaceAll("-", " "),
            filename: path.basename(dir),
            path: dir,
            source,
            ...model,
            deletable:
              source === "crackedcode" && !!(await installFolder(dir, root)),
          });
      }
    }
  }
  for (const root of new Set(modelRoots()))
    await walk(
      root,
      root.includes(".lmstudio")
        ? "LM Studio"
        : root.includes("StarkLabs")
          ? "Stark Labs"
          : "crackedcode",
      root,
    );
  found.sort(
    (a, b) =>
      Number(b.filename.includes("Inkling")) -
        Number(a.filename.includes("Inkling")) || a.name.localeCompare(b.name),
  );
  for (const m of found) m.contextMode = state.contextModes?.[m.id] ?? "auto";
  known = new Map(found.map((m) => [m.id, m]));
  return found;
}
export const modelStatus = () => ({
  active: active
    ? {
        id: active.id,
        endpoint: active.endpoint,
        owned: active.owned,
        contextTokens: active.contextTokens,
        contextMode: active.contextMode,
        maxContextTokens: active.maxContextTokens,
        contextLimit: active.contextLimit,
        kvMemoryGB: active.kvMemoryGB,
        memoryGB: active.memoryGB + (active.kvMemoryGB || 0) * 1.3,
      }
    : null,
  loading: loading?.id || null,
  setup: mlxSetupStatus(),
  error: !active && !loading && lastLog ? lastLog.slice(-1000) : null,
});
export async function getModel(id) {
  if (!known.size) await discoverModels();
  const m = known.get(id);
  if (!m) throw new Error("Downloaded model not found. Refresh the library.");
  if (!m.compatible)
    throw new Error(
      m.unavailable || "Estimated model memory exceeds system memory",
    );
  return m;
}
// Deletes a model crackedcode downloaded. Files from other apps, or copied in
// by hand, are left alone.
export async function deleteModel(id) {
  const m = (await discoverModels()).find((m) => m.id === id);
  if (!m) throw Error("This model is already deleted.");
  if (!m.deletable)
    throw Error(
      "crackedcode did not download this model, so it can’t delete it.",
    );
  if (loading) throw Error("Wait for the model to finish loading.");
  if (active?.id === id) await stopModel();
  const root = modelRoots().find((r) => m.path.startsWith(r + path.sep));
  const folder = await installFolder(
    m.format === "MLX" ? m.path : path.dirname(m.path),
    root,
  );
  if (folder) await fs.rm(folder, { recursive: true, force: true });
  else
    for (const file of [m.path, m.path + ".source.json"])
      await fs.rm(file, { force: true });
  // Drop the publisher folder once it is empty.
  let parent = path.dirname(folder || m.path);
  while (
    parent !== root &&
    (await fs.rmdir(parent).then(
      () => true,
      () => false,
    ))
  )
    parent = path.dirname(parent);
  if (state.selectedModel === id) {
    state.selectedModel = null;
    persist();
  }
  await discoverModels();
}
async function runtime() {
  const h = assessHardware(hardwareInfo(), 0);
  if (!h.compatible) throw new Error(h.unavailable);
  if (await exists(runtimePath)) return runtimePath;
  throw new Error("Bundled runtime is missing. Reinstall crackedcode.");
}
export async function stopModel() {
  pauseMLXSetup();
  if (child) {
    const p = child;
    child = null;
    p.kill("SIGTERM");
    await Promise.race([
      once(p, "exit"),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
    if (p.exitCode === null) p.kill("SIGKILL");
  }
  active = null;
  lastLog = "";
}
export async function loadModel(id, requestedMode) {
  const mode = requestedMode ?? state.contextModes?.[id] ?? "auto";
  if (!["auto", "maximum"].includes(mode))
    throw new Error("Unknown context mode");
  if (loading) {
    if (loading.id !== id || loading.mode !== mode)
      throw new Error("Another model is loading");
    return loading.promise;
  }
  // Explicitly reselecting a memory-limited mode rechecks available RAM.
  // Normal agent requests keep the healthy runtime and its cache.
  if (
    active?.id === id &&
    active.contextMode === mode &&
    !(requestedMode && active.contextLimit === "memory")
  ) {
    try {
      const r = await fetch(active.endpoint + "/health", {
        signal: AbortSignal.timeout(2000),
      });
      if (r.ok) return active;
    } catch {}
    active = null;
  }
  const promise = (async () => {
    const m = await getModel(id);
    const mlx = m.format === "MLX";
    const bin = await fs.realpath(mlx ? await ensureMLX() : await runtime());
    await stopModel();
    const available = availableMemoryGB();
    if (available < m.memoryGB * 0.75)
      throw new Error(
        `Close other applications before loading this model (approximately ${m.memoryGB} GB required).`,
      );
    if (!mlx) {
      const header = await fs.open(m.path, "r");
      try {
        const b = Buffer.alloc(8);
        await header.read(b, 0, 8, 0);
        if (
          b.subarray(0, 4).toString() !== "GGUF" ||
          ![2, 3].includes(b.readUInt32LE(4))
        )
          throw new Error(
            "Unsupported or damaged GGUF file. Download it again.",
          );
      } finally {
        await header.close();
      }
    }
    const cacheDir = path.join(dataDir, "runtime-cache");
    await fs.mkdir(cacheDir, { recursive: true });
    const cache = await fs.realpath(cacheDir);
    const profile = path.join(cache, "model.sb");
    const worker = fileURLToPath(new URL("./mlx-worker.py", import.meta.url));
    // macOS authorizes the physical path. Keep the stored model ID and permit
    // the same model directory when a profile lives behind a symlink.
    const modelDir = await fs.realpath(mlx ? m.path : path.dirname(m.path));
    const modelPath = mlx
      ? modelDir
      : path.join(modelDir, path.basename(m.path));
    const allow = mlx
      ? [
          modelDir,
          await fs.realpath(mlxRoot),
          await fs.realpath(path.dirname(worker)),
          cache,
        ]
      : [modelDir, path.dirname(bin), cache];
    const parents = new Set();
    if (mlx)
      for (const allowed of allow) {
        let p = path.dirname(allowed);
        while (p !== path.dirname(p)) {
          parents.add(p);
          p = path.dirname(p);
        }
      }
    if (process.platform === "darwin")
      await fs.writeFile(
        profile,
        `(version 1)\n(allow default)\n(deny network*)\n(allow network-bind (local ip "localhost:*"))\n(allow network-inbound (local ip "localhost:*"))\n(allow network-outbound (remote ip "localhost:*"))\n(deny file-read* (subpath "/Users"))\n${[...parents].map((p) => `(allow file-read-metadata (literal ${JSON.stringify(p)}))`).join("\n")}\n${allow.map((p) => `(allow file-read* (subpath ${JSON.stringify(p)}))`).join("\n")}\n(deny file-write*)\n(allow file-write* (subpath ${JSON.stringify(cache)}) (literal "/dev/null"))\n(deny process-exec)\n(allow process-exec (literal ${JSON.stringify(bin)}))\n`,
      );
    const port = await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once("error", reject);
      probe.listen(0, "127.0.0.1", () => {
        const number = probe.address().port;
        probe.close(() => resolve(number));
      });
    });
    const endpoint = `http://127.0.0.1:${port}`;
    const contextProfile = await modelContextProfile(m, mode, available);
    const args = mlx
      ? [
          "-I",
          "-B",
          "-u",
          worker,
          modelPath,
          String(port),
          m.vision ? "vision" : "text",
          String(contextProfile.contextTokens),
        ]
      : [
          "-m",
          modelPath,
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--offline",
          "--no-agent",
          "--no-ui-mcp-proxy",
          "--cors-origins",
          "localhost",
          "--ctx-size",
          String(contextProfile.contextTokens),
          "--parallel",
          "1",
          "-ngl",
          process.platform === "darwin" && process.arch === "arm64"
            ? "99"
            : "0",
          "--jinja",
          "--n-predict",
          "6144",
        ];
    if (!mlx && m.projector)
      args.push("--mmproj", path.join(modelDir, path.basename(m.projector)));
    lastLog = "";
    const mac = process.platform === "darwin";
    const p = spawn(
      mac ? "/usr/bin/sandbox-exec" : bin,
      mac ? ["-f", profile, bin, ...args] : args,
      {
        windowsHide: true,
        cwd: cache,
        env: {
          ...(process.platform === "win32"
            ? {
                SystemRoot: process.env.SystemRoot,
                TEMP: cache,
                USERPROFILE: cache,
              }
            : {}),
          ...(process.platform === "linux"
            ? { LD_LIBRARY_PATH: path.dirname(bin) }
            : {}),
          PATH:
            process.platform === "win32" ? path.dirname(bin) : "/usr/bin:/bin",
          HOME: cache,
          TMPDIR: cache + "/",
          XDG_CACHE_HOME: cache,
          HF_HOME: cache,
          HF_HUB_OFFLINE: "1",
          TRANSFORMERS_OFFLINE: "1",
          HF_HUB_DISABLE_TELEMETRY: "1",
          TOKENIZERS_PARALLELISM: "false",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child = p;
    for (const stream of [p.stdout, p.stderr])
      stream.on("data", (b) => {
        lastLog = (lastLog + b.toString()).slice(-8000);
      });
    p.on("error", (e) => {
      lastLog = e.message;
    });
    p.on("exit", () => {
      if (child === p) {
        child = null;
        active = null;
      }
    });
    for (let i = 0; i < (mlx ? 600 : 150); i++) {
      if (p.exitCode !== null || p.signalCode)
        throw new Error("Model failed to load: " + lastLog.slice(-1000));
      const healthy = await fetch(endpoint + "/health", {
        signal: AbortSignal.timeout(1200),
      })
        .then((r) => r.ok)
        .catch(() => false);
      if (healthy) {
        const props = await fetch(endpoint + "/props", {
          signal: AbortSignal.timeout(3000),
        })
          .then((r) => r.json())
          .catch(() => null);
        const actual = props?.default_generation_settings?.n_ctx;
        if (!Number.isSafeInteger(actual) || actual < 1024) {
          await stopModel();
          throw new Error(
            "The runtime did not report a usable context window. Reload the model.",
          );
        }
        if (actual < contextProfile.contextTokens) {
          contextProfile.contextTokens = actual;
          contextProfile.contextLimit = "runtime";
        }
        active = { ...m, ...contextProfile, endpoint, owned: true };
        state.contextModes ??= {};
        state.contextModes[id] = mode;
        state.selectedModel = id;
        persist();
        lastLog = "";
        return active;
      }
      await new Promise((r) => setTimeout(r, 700));
    }
    await stopModel();
    throw new Error("Model loading timed out");
  })();
  loading = { id, mode, promise };
  try {
    return await promise;
  } finally {
    loading = null;
  }
}
async function beginDownload(repo, f) {
  if (
    !validHubRepo(repo) ||
    typeof f.filename !== "string" ||
    f.filename.split(/[\\/]/).some((p) => !p || p === ".." || p === ".") ||
    path.isAbsolute(f.filename)
  )
    throw new Error("Invalid model path");
  const check = assessHardware(hardwareInfo(), f.size);
  if (!check.compatible) throw new Error(check.unavailable);
  const key = repo + "/" + f.filename;
  if (downloadControllers.has(key)) return downloads.get(key);
  if (downloadControllers.size >= 2)
    throw new Error("Pause a download before starting another");
  const controller = new AbortController();
  downloadControllers.set(key, controller);
  const item = {
    key,
    repo,
    filename: f.filename,
    size: f.size,
    received: 0,
    status: "downloading",
    error: null,
  };
  downloads.set(key, item);
  const target = path.join(modelsDir, repo.replace("/", "--"), f.filename);
  (async () => {
    try {
      await verifiedDownload(
        {
          size: f.size,
          sha256: f.sha256,
          url: `https://huggingface.co/${repo}/resolve/${f.revision}/${f.filename.split("/").map(encodeURIComponent).join("/")}`,
        },
        target,
        {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(2 * 60 * 60 * 1000),
          ]),
          onProgress: (received, status) => {
            item.received = received;
            item.status = status;
          },
        },
      );
      await fs.writeFile(
        target + ".source.json",
        JSON.stringify({ repo, ...f }, null, 2),
      );
      await discoverModels();
    } catch (e) {
      item.status = controller.signal.aborted ? "paused" : "error";
      item.error = controller.signal.aborted ? null : e.message;
    } finally {
      downloadControllers.delete(key);
    }
  })();
  return item;
}
