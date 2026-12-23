import { hub, small, urlFor } from "./hub.mjs";
import {
  repositoryMetadata,
  repositoryAccess,
  snapshotManifest,
} from "./repository-files.mjs";
import {
  validHubRepo as validRepo,
  hubConnected,
  hubSession,
} from "./hub-access.mjs";
import { ggufArchitecture } from "./hub-file-header.mjs";
import { discoveryCompatibility } from "./model-compatibility.mjs";
import { hubModels, trustedPublisher } from "./trusted-publishers.mjs";
import {
  draftWeight,
  ggufFiles,
  ggufWeight,
  mlxFiles,
  safeModelFile as safeFile,
} from "./model-files.mjs";
export { ggufFiles, mlxFiles } from "./model-files.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { modelsDir, discoverModels } from "./models.mjs";
import { hardwareInfo, assessHardware, diskInfo } from "./hardware.mjs";
import { verifiedDownload } from "./downloads.mjs";
import { inspectMLX, mlxArchitectureSupport } from "./mlx-models.mjs";
import { readCache as read, writeJSON as write } from "./json-file.mjs";
const root = path.join(modelsDir, ".library"),
  jobs = new Map(),
  running = new Map(),
  plans = new Map(),
  cache = new Map();
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");

const metadataPending = new Map();
async function discoveryMetadata(entry) {
  const key = hash(
      hubSession() +
        ":" +
        entry.repo +
        "@" +
        entry.revision +
        ":" +
        entry.format +
        ":2",
    ),
    file = path.join(root, "metadata", key + ".json");
  const stored = hubConnected() ? null : await read(file, null);
  if (stored && !stored.meta.gated) return stored;
  if (!/^[a-f0-9]{40}$/.test(entry.revision || ""))
    throw Error("Revision metadata is unavailable");
  if (metadataPending.has(key)) return metadataPending.get(key);
  const task = (async () => {
    const full = await (
      await hub(
        `https://huggingface.co/api/models/${entry.repo}/revision/${entry.revision}?blobs=true`,
      )
    ).json();
    if (full.sha !== entry.revision)
      throw Error("Revision metadata does not match");
    const meta = {
      sha: full.sha,
      gated: Boolean(await repositoryAccess(entry.repo, full)),
      pipeline_tag: full.pipeline_tag,
      gguf: full.gguf ? { architecture: full.gguf.architecture } : null,
      siblings: (full.siblings || []).filter((f) => safeFile(f.rfilename)),
    };
    if (entry.format === "GGUF" && !meta.gguf?.architecture && !meta.gated) {
      const primary = meta.siblings.find((f) => ggufWeight(f.rfilename));
      if (primary)
        meta.gguf = {
          architecture: await ggufArchitecture(
            entry.repo,
            entry.revision,
            primary.rfilename,
          ),
        };
    }
    let config = null;
    if (entry.format === "MLX" && !meta.gated) {
      const raw = JSON.parse(
        (await small(entry.repo, entry.revision, "config.json")).bytes.toString(
          "utf8",
        ),
      );
      config = {
        model_type: raw.model_type,
        vision_config: raw.vision_config ? {} : undefined,
        quantization: raw.quantization
          ? { bits: raw.quantization.bits }
          : undefined,
        quantization_config: raw.quantization_config
          ? {
              bits: raw.quantization_config.bits,
              quant_method: raw.quantization_config.quant_method,
            }
          : undefined,
      };
    }
    const value = { meta, config };
    if (!hubConnected() && !full.gated && !full.private)
      await write(file, value);
    return value;
  })();
  metadataPending.set(key, task);
  try {
    return await task;
  } finally {
    metadataPending.delete(key);
  }
}
export async function librarySearch({
  task = "coding",
  query = "",
  format = "all",
  sort = "popular",
  fresh = false,
  fit = "all",
  limit = 24,
  source = "trusted",
} = {}) {
  if (task !== "coding" && task !== "all") {
    const { mediaLibrarySearch } = await import("./media-model-library.mjs");
    return mediaLibrarySearch({ query, task, sort, fresh, fit, limit, source });
  }
  if (
    typeof query !== "string" ||
    query.length > 120 ||
    !["all", "GGUF", "MLX"].includes(format) ||
    !["latest", "updated", "popular"].includes(sort) ||
    !["all", "fits"].includes(fit) ||
    !["trusted", "all"].includes(source) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 120
  )
    throw Error("Invalid model search");
  const key = JSON.stringify({
      query,
      format,
      sort,
      limit,
      task,
      source,
      session: hubConnected() ? hubSession() : 0,
    }),
    file = path.join(root, "search", hash(key) + ".json");
  let record,
    cached = false;
  if (!fresh && cache.get(key)?.expires > Date.now())
    record = cache.get(key).value;
  if (!record) {
    const formats =
      task === "all"
        ? ["Repository"]
        : format === "all"
          ? ["GGUF", "MLX"]
          : [format];
    const responses = await Promise.allSettled(
      formats.map(async (format) => {
        const params = new URLSearchParams({
          ...(task === "all" ? {} : { filter: format.toLowerCase() }),
          sort:
            sort === "latest"
              ? "createdAt"
              : sort === "updated"
                ? "lastModified"
                : "downloads",
          direction: "-1",
          limit: String(limit),
          full: "true",
        });
        if (query.trim()) params.set("search", query.trim());
        const { models, hasMore } = await hubModels(params, {
          kind: "coding",
          trusted: source === "trusted",
        });
        return {
          hasMore,
          entries: models
            .filter(
              (m) =>
                validRepo(m.id) &&
                !draftWeight(m.id) &&
                (task === "all" ||
                  !m.pipeline_tag ||
                  [
                    "text-generation",
                    "image-text-to-text",
                    "conversational",
                  ].includes(m.pipeline_tag)),
            )
            .map((m) => ({
              repo: m.id,
              trusted: trustedPublisher(m),
              format,
              createdAt: m.createdAt,
              updatedAt: m.lastModified,
              downloads: m.downloads || 0,
              likes: m.likes || 0,
              task: m.pipeline_tag || "",
              gated: !!m.gated,
              license:
                m.tags?.find((t) => t.startsWith("license:"))?.slice(8) || "",
              revision: m.sha,
            })),
        };
      }),
    );
    const candidates = responses.flatMap((r) =>
        r.status === "fulfilled" ? r.value.entries : [],
      ),
      errors = responses
        .filter((r) => r.status === "rejected")
        .map((r) => r.reason.message);
    if (!candidates.length && errors.length) {
      // Without a connection, show the last results for this search.
      record = hubConnected() ? null : await read(file, null);
      if (!record) throw Error(errors[0]);
      cached = true;
    }
    if (!cached) {
      candidates.sort((a, b) =>
        sort === "popular"
          ? b.downloads - a.downloads
          : Date.parse((sort === "updated" ? b.updatedAt : b.createdAt) || 0) -
            Date.parse((sort === "updated" ? a.updatedAt : a.createdAt) || 0),
      );
      record = {
        candidates,
        errors,
        fetchedAt: Date.now(),
        hasMore:
          limit < 120 &&
          responses.some((r) => r.status === "fulfilled" && r.value.hasMore),
      };
      if (!hubConnected()) await write(file, record);
      cache.set(key, { value: record, expires: Date.now() + 60000 });
    }
  }
  await fs.mkdir(modelsDir, { recursive: true });
  const hardware = hardwareInfo(),
    disk = await diskInfo(modelsDir),
    entries = new Array(record.candidates.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (cursor < record.candidates.length) {
        const i = cursor++,
          entry = record.candidates[i];
        let compatibility;
        try {
          if (task === "all") {
            entries[i] = entry;
            continue;
          }
          const { meta, config } = await discoveryMetadata(entry);
          compatibility = discoveryCompatibility(meta, {
            format: entry.format,
            config,
            hardware,
            diskBytes: disk.availableBytes,
          });
        } catch (e) {
          compatibility = {
            status: "unknown",
            label: "Can’t tell if it will run",
            reason: e.message,
            estimated: true,
          };
        }
        entries[i] = { ...entry, compatibility };
      }
    }),
  );
  return {
    entries:
      task !== "all" && fit === "fits"
        ? entries.filter((e) => e.compatibility.status === "fits")
        : entries,
    errors: record.errors,
    fetchedAt: record.fetchedAt,
    source: "Hugging Face",
    cached,
    scanned: entries.length,
    hasMore: record.hasMore,
    limit,
    hardware: { cpu: hardware.cpu, memoryGB: hardware.memoryGB },
    unknown: entries.filter((e) => e.compatibility?.status === "unknown")
      .length,
  };
}
export async function libraryRepository(repo) {
  const meta = await repositoryMetadata(repo);
  const access = await repositoryAccess(repo, meta);
  const files = (meta.siblings || []).filter((f) => safeFile(f.rfilename));
  return {
    repo,
    revision: meta.sha,
    gated: !!access,
    access,
    license: meta.cardData?.license || "",
    variants: files
      .filter((f) => ggufWeight(f.rfilename))
      .map((f) => ({ filename: f.rfilename, size: f.lfs?.size || f.size })),
    projectors: files
      .filter((f) => /mmproj.*\.gguf$/i.test(f.rfilename))
      .map((f) => f.rfilename),
    mlx:
      files.some((f) => f.rfilename === "config.json") &&
      files.some((f) => f.rfilename.endsWith(".safetensors")),
  };
}
export async function libraryPlan(input) {
  const { repo, revision, format, filename, projector } = input;
  if (
    !validRepo(repo) ||
    !["GGUF", "MLX"].includes(format) ||
    !/^([a-f0-9]{40})$/.test(revision)
  )
    throw Error("Invalid model selection");
  const meta = await (
    await hub(
      `https://huggingface.co/api/models/${repo}/revision/${revision}?blobs=true`,
    )
  ).json();
  if (meta.sha !== revision)
    throw Error("Repository revision changed. Refresh the model.");
  const access = await repositoryAccess(repo, meta);
  if (access) throw Error(access);
  meta.gated = false;
  const siblings = (meta.siblings || []).filter((f) => safeFile(f.rfilename));
  let files,
    architecture = null,
    vision = false,
    reason = null;
  if (
    meta.pipeline_tag &&
    !["text-generation", "image-text-to-text", "conversational"].includes(
      meta.pipeline_tag,
    )
  )
    reason = `The ${meta.pipeline_tag} task is not supported by the coding runtime`;
  if (format === "GGUF") {
    files = ggufFiles(siblings, filename, projector);
    if (!reason)
      meta.gguf = {
        architecture: await ggufArchitecture(repo, revision, filename),
      };
    const supported = discoveryCompatibility(meta, {
      format,
      hardware: hardwareInfo(),
    });
    architecture = supported.architecture;
    if (["unknown", "unsupported"].includes(supported.status))
      reason ||= supported.reason;
  } else {
    const cfg = await small(repo, revision, "config.json"),
      config = JSON.parse(cfg.bytes.toString("utf8"));
    const support = mlxArchitectureSupport(config);
    architecture = support.architecture;
    vision = support.vision;
    reason ||= support.unavailable;
    if (
      !(config.quantization || config.quantization_config) ||
      config.quantization_config?.quant_method
    )
      reason = "Choose MLX quantized weights";
    const weights = siblings.filter(
      (f) => !f.rfilename.includes("/") && f.rfilename.endsWith(".safetensors"),
    );
    if (!weights.length) throw Error("No root MLX weights found");
    files = mlxFiles(siblings);
    const required = ["config.json", "tokenizer_config.json"];
    if (siblings.some((f) => f.rfilename === "tokenizer.json"))
      required.push("tokenizer.json");
    else if (siblings.some((f) => f.rfilename === "tokenizer.model"))
      required.push("tokenizer.model");
    else throw Error("Tokenizer files are missing");
    const optional = [
      "model.safetensors.index.json",
      "generation_config.json",
      "preprocessor_config.json",
      "processor_config.json",
      "video_preprocessor_config.json",
      "chat_template.jinja",
      "special_tokens_map.json",
      "added_tokens.json",
      "merges.txt",
      "vocab.json",
    ];
    for (const name of [
      ...required,
      ...optional.filter((n) => siblings.some((f) => f.rfilename === n)),
    ]) {
      const item =
        name === "config.json" ? cfg : await small(repo, revision, name);
      files.push(item.artifact);
      if (name === "model.safetensors.index.json") {
        const index = JSON.parse(item.bytes.toString("utf8"));
        if (
          Object.values(index.weight_map || {}).some(
            (n) => !weights.some((f) => f.rfilename === n),
          )
        )
          throw Error("Model weight shards are missing");
      }
    }
  }
  files = files.map((f) => ({ ...f, url: urlFor(repo, revision, f.filename) }));
  const size = files.reduce((s, f) => s + f.size, 0),
    assessment = assessHardware(hardwareInfo(), size, format);
  await fs.mkdir(modelsDir, { recursive: true });
  const disk = await diskInfo(modelsDir);
  const id = hash(
    JSON.stringify({ repo, revision, format, filename, projector }),
  ).slice(0, 24);
  const plan = {
    id,
    repo,
    revision,
    format,
    filename: filename || "MLX",
    projector,
    architecture,
    vision,
    size,
    files,
    ...assessment,
    compatible:
      !reason &&
      assessment.compatible &&
      disk.availableBytes > size + 1024 ** 3,
    unavailable:
      reason ||
      assessment.unavailable ||
      (disk.availableBytes <= size + 1024 ** 3
        ? "Not enough disk space. Free " +
          Math.ceil((size + 1024 ** 3 - disk.availableBytes) / 1024 ** 2) +
          " MB or choose smaller weights."
        : null),
    license: meta.cardData?.license || "",
    createdAt: Date.now(),
  };
  plans.set(id, plan);
  return plan;
}
export async function downloadRepositoryFiles({ repo, revision, filenames }) {
  const meta = await repositoryMetadata(repo, revision);
  const access = await repositoryAccess(repo, meta);
  if (access) throw Error(access);
  const plan = snapshotManifest(repo, meta, filenames);
  plans.set(plan.id, plan);
  return libraryInstall(plan.id);
}
const snapshotPath = (id) => path.join(root, "snapshots", id);
export async function downloadedFolder(id) {
  if (!/^[a-f0-9]{24}$/.test(id || "")) throw Error("Invalid download");
  await restore();
  const job = jobs.get(id);
  if (job?.format !== "Files" || job.status !== "complete")
    throw Error("Wait for the download to finish.");
  const folder = snapshotPath(id);
  if (!(await fs.stat(folder).catch(() => null))?.isDirectory())
    throw Error("Downloaded folder was moved. Download the files again.");
  return folder;
}
const alive = (pid) => {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function restore() {
  await fs.mkdir(path.join(root, "jobs"), { recursive: true });
  for (const name of await fs.readdir(path.join(root, "jobs"))) {
    if (!/^[a-f0-9]{24}\.json$/.test(name) || running.has(name.slice(0, -5)))
      continue;
    const j = await read(path.join(root, "jobs", name), null);
    if (j?.id === name.slice(0, -5)) {
      j.external =
        j.ownerPID !== process.pid &&
        alive(j.ownerPID) &&
        ["downloading", "verifying", "installing"].includes(j.status);
      if (
        ["downloading", "verifying", "installing"].includes(j.status) &&
        !j.external
      )
        j.status = "paused";
      jobs.set(j.id, j);
    }
  }
}
const saveJob = (j) => write(path.join(root, "jobs", j.id + ".json"), j);
export async function libraryJobs() {
  await restore();
  return [...jobs.values()]
    .map(({ plan, ...j }) => j)
    .sort((a, b) => b.createdAt - a.createdAt);
}
export function libraryPause(id) {
  if (!running.has(id) && jobs.get(id)?.external)
    throw Error("Pause this download in its original window");
  running.get(id)?.abort();
}
// Removes saved repository files, or a paused or failed download.
export async function libraryDelete(id) {
  if (!/^[a-f0-9]{24}$/.test(id || "")) throw Error("Invalid download");
  await restore();
  const job = jobs.get(id);
  if (!job) return;
  if (running.has(id) || job.external)
    throw Error("Pause this download before deleting it.");
  if (job.format === "Files")
    await fs.rm(snapshotPath(id), { recursive: true, force: true });
  await fs.rm(path.join(root, "downloads", id), {
    recursive: true,
    force: true,
  });
  await fs.rm(path.join(root, "jobs", id + ".json"), { force: true });
  jobs.delete(id);
}
export function libraryPauseAll() {
  for (const c of running.values()) c.abort();
}
export async function libraryInstall(id) {
  await restore();
  const plan = plans.get(id) || jobs.get(id)?.plan;
  const raw = plan?.format === "Files";
  if (!plan) throw Error("Check the model files before downloading");
  if (
    !validRepo(plan.repo) ||
    !/^([a-f0-9]{40})$/.test(plan.revision) ||
    !Array.isArray(plan.files) ||
    !plan.files.length ||
    plan.files.some(
      (a) =>
        !safeFile(a.filename) ||
        a.url !== urlFor(plan.repo, plan.revision, a.filename) ||
        !Number.isSafeInteger(a.size) ||
        a.size < (raw ? 0 : 1) ||
        (!/^[a-f0-9]{64}$/.test(a.sha256) &&
          !(raw && /^[a-f0-9]{40}$/.test(a.gitBlob))),
    )
  )
    throw Error("Invalid saved download plan. Check the model files again.");
  if (!plan.compatible)
    throw Error(plan.unavailable || "Model is incompatible");
  if (running.has(id)) return jobs.get(id);
  if (running.size >= 2)
    throw Error("Pause a download before starting another");
  if (!raw) {
    const assessment = assessHardware(hardwareInfo(), plan.size, plan.format);
    if (!assessment.compatible) throw Error(assessment.unavailable);
  }
  const target = raw
      ? snapshotPath(id)
      : path.join(
          modelsDir,
          plan.repo.replace("/", "--"),
          plan.revision.slice(0, 12) + "-" + id.slice(0, 8),
        ),
    stage = path.join(root, "downloads", id, "model");
  if (
    jobs.get(id)?.status === "complete" &&
    (await fs.stat(target).catch(() => false))
  )
    return jobs.get(id);
  if (raw && !jobs.has(id)) {
    const free = (await diskInfo(root)).availableBytes;
    if (free < plan.size + 512 * 1024 ** 2)
      throw Error(
        "Free " +
          ((plan.size + 512 * 1024 ** 2 - free) / 1024 ** 3).toFixed(2) +
          " GB of disk space or select fewer files.",
      );
  }
  const lockFile = path.join(root, "jobs", id + ".lock");
  let lock;
  try {
    lock = await fs.open(lockFile, "wx");
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const owner = await read(lockFile, null).catch(() => null),
      stat = await fs.stat(lockFile);
    if (alive(owner?.pid) || (!owner && Date.now() - stat.mtimeMs < 60000))
      throw Error("This download is running in another window");
    await fs.rm(lockFile, { force: true });
    lock = await fs.open(lockFile, "wx");
  }
  await lock.writeFile(JSON.stringify({ pid: process.pid }));
  const controller = new AbortController(),
    job = {
      id,
      repo: plan.repo,
      format: plan.format,
      filename: plan.filename,
      ownerPID: process.pid,
      size: plan.size,
      received: 0,
      status: "downloading",
      createdAt: jobs.get(id)?.createdAt || Date.now(),
      plan,
    };
  jobs.set(id, job);
  running.set(id, controller);
  await saveJob(job);
  (async () => {
    try {
      if (raw && (await fs.stat(target).catch(() => null))?.isDirectory()) {
        job.received = plan.size;
        job.status = "complete";
        job.completedAt = Date.now();
        return;
      }
      let done = 0;
      for (const a of plan.files) {
        controller.signal.throwIfAborted();
        const dest = path.join(stage, a.filename);
        const temporary = raw
          ? path.join(root, "downloads", id, "transfer", hash(a.filename))
          : dest;
        const receipt = await read(temporary + ".verified.json", null),
          stat = await fs.stat(dest).catch(() => null);
        if (!(
          stat?.size === a.size &&
          receipt &&
          receipt.sha256 === a.sha256 &&
          receipt.gitBlob === a.gitBlob &&
          receipt?.mtime === stat.mtimeMs
        )) {
          await verifiedDownload(a, dest, {
            temporary,
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(4 * 60 * 60 * 1000),
            ]),
            onProgress: (n, status) => {
              job.received = done + n;
              job.status = status === "verifying" ? "verifying" : "downloading";
            },
          });
          await write(temporary + ".verified.json", {
            gitBlob: a.gitBlob,
            sha256: a.sha256,
            mtime: (await fs.stat(dest)).mtimeMs,
          });
        }
        done += a.size;
        job.received = done;
      }
      controller.signal.throwIfAborted();
      if (plan.format === "MLX") {
        const check = await inspectMLX(stage);
        if (!check?.compatible)
          throw Error(
            check?.unavailable || "Downloaded MLX model is incomplete",
          );
      } else if (!raw)
        for (const a of plan.files) {
          const handle = await fs.open(path.join(stage, a.filename), "r");
          try {
            const header = Buffer.alloc(8);
            await handle.read(header, 0, 8, 0);
            if (
              header.subarray(0, 4).toString() !== "GGUF" ||
              ![2, 3].includes(header.readUInt32LE(4))
            )
              throw Error("Downloaded GGUF header is invalid");
          } finally {
            await handle.close();
          }
        }
      job.status = "installing";
      await saveJob(job);
      if (plan.format === "MLX") {
        const { ensureMLX } = await import("./mlx-runtime.mjs");
        await ensureMLX();
        controller.signal.throwIfAborted();
      }
      if (!raw)
        await write(path.join(stage, ".source.json"), {
          repo: plan.repo,
          revision: plan.revision,
          format: plan.format,
          libraryId: id,
        });
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(stage, target);
      if (!raw) {
        const installed = await discoverModels();
        const match = installed.find(
          (m) => m.path === target || m.path.startsWith(target + path.sep),
        );
        if (!match) throw Error("Downloaded model was not recognized");
        job.modelId = match.id;
      }
      job.status = "complete";
      job.completedAt = Date.now();
    } catch (e) {
      job.status = controller.signal.aborted ? "paused" : "error";
      job.error = controller.signal.aborted ? undefined : e.message;
    } finally {
      await saveJob(job);
      running.delete(id);
      await lock.close();
      await fs.rm(lockFile, { force: true });
    }
  })();
  return { ...job, plan: undefined };
}
