import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { dataDir, state } from "./state.mjs";
import { verifiedDownload } from "./downloads.mjs";
export const mlxManifest = JSON.parse(
  await fs.readFile(new URL("./mlx-runtime.json", import.meta.url), "utf8"),
);
export const mlxRoot = path.join(
  process.env.CRACKEDCODE_CODING_RUNTIME_DIR ||
    path.join(dataDir, "coding-runtime"),
  mlxManifest.version,
);
export const mlxPython = path.join(mlxRoot, "python/bin/python3.13");
let setup = null,
  stage = null,
  setupController = null;
export function pauseMLXSetup() {
  setupController?.abort();
}
export const mlxSetupStatus = () => stage;
const processRun = (exe, args) =>
  new Promise((resolve, reject) => {
    const p = spawn(exe, args, {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: mlxRoot,
        PYTHONPATH: "",
        PYTHONHOME: "",
        HF_HUB_OFFLINE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    for (const s of [p.stdout, p.stderr])
      s.on("data", (b) => (log = (log + b).slice(-1800)));
    p.on("error", reject);
    p.on("close", (c) =>
      c === 0 ? resolve() : reject(Error("MLX setup failed: " + log)),
    );
  });
export async function ensureMLX() {
  if (
    (await fs
      .readFile(path.join(mlxRoot, "ready.json"), "utf8")
      .catch(() => null)) === mlxManifest.version &&
    (await fs.access(mlxPython, fs.constants.X_OK).then(
      () => true,
      () => false,
    ))
  )
    return mlxPython;
  if (setup) return setup;
  if (state.offline)
    throw Error(
      "Connect once to install MLX tools, then local models work offline.",
    );
  stage = {
    status: "downloading",
    stage: "Downloading MLX tools",
    received: 0,
    size:
      mlxManifest.python.size +
      mlxManifest.packages.reduce((s, p) => s + p.size, 0),
  };
  const controller = new AbortController();
  setupController = controller;
  setup = (async () => {
    try {
      await fs.mkdir(mlxRoot, { recursive: true });
      const lock = path.join(mlxRoot, "install.lock");
      let handle;
      try {
        handle = await fs.open(lock, "wx");
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        let owner;
        try {
          owner = JSON.parse(await fs.readFile(lock, "utf8"));
        } catch {}
        let alive =
          !owner && Date.now() - (await fs.stat(lock)).mtimeMs < 60000;
        if (Number.isInteger(owner?.pid)) {
          try {
            process.kill(owner.pid, 0);
            alive = true;
          } catch {}
        }
        if (alive)
          throw Error(
            "MLX setup is running in another crackedcode window. Wait for it to finish and retry.",
          );
        await fs.rm(lock, { force: true });
        handle = await fs.open(lock, "wx");
      }
      await handle.writeFile(JSON.stringify({ pid: process.pid }));
      try {
        let received = 0;
        for (const a of [mlxManifest.python, ...mlxManifest.packages]) {
          if (state.offline) controller.abort();
          controller.signal.throwIfAborted();
          const file = path.join(mlxRoot, "downloads", a.filename);
          await verifiedDownload(a, file, {
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(30 * 60 * 1000),
            ]),
            onProgress: (n) => {
              if (state.offline) controller.abort();
              stage.received = received + n;
            },
          });
          received += a.size;
        }
        stage.stage = "Installing MLX tools";
        stage.status = "installing";
        await processRun("/usr/bin/tar", [
          "-xzf",
          path.join(mlxRoot, "downloads", mlxManifest.python.filename),
          "-C",
          mlxRoot,
        ]);
        const req = path.join(mlxRoot, "requirements.txt");
        await fs.writeFile(
          req,
          mlxManifest.packages
            .map((a) => `${a.name}==${a.version} --hash=sha256:${a.sha256}`)
            .join("\n"),
        );
        await processRun(mlxPython, [
          "-I",
          "-m",
          "pip",
          "--isolated",
          "install",
          "--no-index",
          "--no-deps",
          "--require-hashes",
          "--find-links",
          path.join(mlxRoot, "downloads"),
          "-r",
          req,
        ]);
        await processRun(mlxPython, [
          "-I",
          "-c",
          "import mlx.core, mlx_lm.server, mlx_vlm; from PIL import Image",
        ]);
        await fs.writeFile(
          path.join(mlxRoot, "ready.json"),
          mlxManifest.version,
        );
        stage = { status: "ready", stage: "MLX ready" };
        return mlxPython;
      } finally {
        await handle.close();
        await fs.rm(lock, { force: true });
      }
    } catch (e) {
      stage = { status: "error", error: e.message };
      throw e;
    } finally {
      setup = null;
      setupController = null;
    }
  })();
  return setup;
}
