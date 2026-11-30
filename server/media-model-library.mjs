import { repositoryAccess } from "./repository-files.mjs";
import { boundedHeader } from "./hub-file-header.mjs";
import { hubSession, hubConnected } from "./hub-access.mjs";
import {
  mediaEngineRequirement,
  mediaRequirements,
} from "./media-requirements.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { mediaDir } from "./media.mjs";
import { state } from "./state.mjs";
import { hardwareInfo, diskInfo } from "./hardware.mjs";
import { modelStatus, getModel } from "./models.mjs";
import { hub, small } from "./hub.mjs";
import {
  mediaRepo,
  catalogMediaVariant,
  mediaRecipes,
  mediaTaskMatches,
  mediaArtifact,
  mediaPack,
  mediaCompatibility,
  compareMediaVariants,
  ggufTensorLayout,
  imageGGUFFamily,
  checkpointFamily,
  ltxConfigSupported,
  validMediaPack,
} from "./media-pipelines.mjs";
const root = path.join(mediaDir, "native/library"),
  pending = new Map(),
  recent = new Map();
const hash = (v) => crypto.createHash("sha256").update(v).digest("hex");
const read = (p, d) =>
  fs
    .readFile(p, "utf8")
    .then(JSON.parse)
    .catch(() => d);
async function write(p, v) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  const t = p + "." + crypto.randomUUID() + ".tmp";
  await fs.writeFile(t, JSON.stringify(v), { mode: 0o600 });
  await fs.rename(t, p);
}
async function environment() {
  await fs.mkdir(root, { recursive: true });
  const active = modelStatus().active?.id,
    codingMemoryGB =
      modelStatus().active?.memoryGB ||
      (active ? (await getModel(active).catch(() => null))?.memoryGB || 0 : 0);
  return {
    hardware: hardwareInfo(),
    diskBytes: (await diskInfo(root)).availableBytes,
    codingMemoryGB,
  };
}

const unknown = (reason) => ({
  status: "unknown",
  label: "Requirements unknown",
  reason,
  estimated: true,
});
const unsupported = (reason) => ({
  status: "unsupported",
  label: "Pipeline not supported",
  reason,
  estimated: true,
});
async function metadata(repo, revision, task, inspectAll = false) {
  if (
    !mediaRepo(repo) ||
    !/^[a-f0-9]{40}$/.test(revision || "") ||
    !["image", "video"].includes(task)
  )
    throw Error("Invalid media repository");
  const edition = mediaRecipes.find(
    (p) =>
      p.kind === task &&
      p.repo &&
      (p.repo === repo ||
        p.upstreamRepo === repo ||
        p.files.some((f) => f.repo === repo)),
  );
  const key = hash(
      JSON.stringify({
        repo,
        revision,
        task,
        adapter: 5,
        inspectAll,
        edition,
        session: hubSession(),
      }),
    ),
    file = path.join(root, "metadata", key + ".json");
  if (recent.get(key)?.until > Date.now()) return recent.get(key).value;
  const saved = hubConnected() ? null : await read(file, null);
  if (saved) return saved;
  if (state.offline) throw Error("No saved media metadata");
  if (pending.has(key)) return pending.get(key);
  const operation = (async () => {
    const full = await (
      await hub(
        `https://huggingface.co/api/models/${repo}/revision/${revision}?blobs=true`,
      )
    ).json();
    if (full.sha !== revision) throw Error("Repository revision mismatch");
    const files = full.siblings || [],
      license =
        full.cardData?.license ||
        full.tags?.find((t) => t.startsWith("license:"))?.slice(8) ||
        "";
    const meta = {};
    for (const [key, name] of [
      ["config", "config.json"],
      ["index", "model_index.json"],
    ])
      if (files.some((f) => f.rfilename === name))
        try {
          meta[key] = JSON.parse(
            (await small(repo, revision, name)).bytes.toString("utf8"),
          );
        } catch {}
    const engine = mediaEngineRequirement(full, meta);
    let variants = [],
      compatibility = { ...unsupported(engine.reason), ...engine };
    const catalog = catalogMediaVariant(edition, repo, files);
    const access = await repositoryAccess(repo, full);
    if (access)
      compatibility = {
        status: "access",
        label: "Access required",
        estimated: true,
        reason: access,
      };
    else if (
      files.some((f) => f.rfilename === "adapter_config.json") ||
      full.tags?.some((t) => ["lora", "peft"].includes(t))
    )
      compatibility = { ...unsupported(engine.reason), ...engine };
    else if (catalog) variants.push(catalog);
    else if (edition)
      compatibility = {
        ...unsupported(
          `Install the compatible edition from ${edition.repo} to run ${edition.name} locally.`,
        ),
        label: "Compatible edition available",
        alternativeId: edition.id,
      };
    else if (task === "image") {
      const base = [repo, full.cardData?.base_model || [], full.tags || []]
        .flat(2)
        .join(" ");
      const potential = files
        .filter(
          (f) =>
            /\.(gguf|safetensors)$/i.test(f.rfilename) &&
            !/lora|imatrix|mmproj|base[-_.]?4b|turbo|lightning|inpaint|(?:^|[-_./])lcm(?:[-_./]|$)/i.test(
              f.rfilename,
            ) &&
            !/^(vae|text_encoder|transformer|unet)(_\d+)?\//.test(f.rfilename),
        )
        .sort((a, b) => (a.lfs?.size || Infinity) - (b.lfs?.size || Infinity));
      // Inspect headers before selecting a bundled generation pipeline.
      for (const f of inspectAll ? potential : potential.slice(0, 8)) {
        try {
          const weights = mediaArtifact(repo, revision, f);
          const bytes = await boundedHeader(repo, revision, f.rfilename);
          const pipeline = /\.gguf$/i.test(f.rfilename)
            ? imageGGUFFamily(ggufTensorLayout(bytes))
            : checkpointFamily(bytes, weights.size);
          if (!pipeline || /turbo|lightning|inpaint|hyper-sd/i.test(base))
            continue;
          if (
            pipeline === "klein" &&
            /klein[-_. ]base/i.test(base + " " + f.rfilename)
          )
            continue;
          const pack = mediaPack({
            repo,
            revision,
            pipeline,
            weights,
            license,
          });
          pack.name =
            repo.split("/").at(-1) + " · " + path.basename(f.rfilename);
          pack.id =
            "media-" +
            hash(repo + "@" + revision + ":" + f.rfilename).slice(0, 24);
          variants.push({ filename: f.rfilename, pack });
        } catch (e) {
          compatibility = unknown(e.message);
        }
      }
    } else if (
      files.some((f) => f.rfilename === "split_model.json") &&
      files.some((f) => f.rfilename === "transformer-distilled.safetensors")
    ) {
      try {
        const json = async (n) =>
          JSON.parse((await small(repo, revision, n)).bytes.toString("utf8"));
        const [config, split, quant] = await Promise.all(
          ["config.json", "split_model.json", "quantize_config.json"].map(json),
        );
        if (ltxConfigSupported(config, split, quant.quantization)) {
          const weights = mediaArtifact(
            repo,
            revision,
            files.find(
              (f) => f.rfilename === "transformer-distilled.safetensors",
            ),
          );
          const pack = mediaPack({
            repo,
            revision,
            pipeline: "ltx",
            weights,
            license,
          });
          pack.id =
            "media-" +
            hash(repo + "@" + revision + ":" + weights.filename).slice(0, 24);
          variants.push({ filename: weights.filename, pack });
        } else
          compatibility = {
            ...unsupported(
              "The LTX checkpoint does not match the supported 2.3 distilled, split, 4-bit/group-64 layout. Choose a compatible MLX conversion.",
            ),
            label: "LTX layout not supported",
            family: "LTX",
            engine: "LTX-2.3 MLX",
          };
      } catch (e) {
        compatibility = unknown(e.message);
      }
    }
    const value = { repo, revision, task, license, variants, compatibility };
    if (!hubConnected() && !full.gated && !full.private)
      await write(file, value);
    else {
      if (recent.size >= 40) recent.delete(recent.keys().next().value);
      recent.set(key, { value, until: Date.now() + 60000 });
    }
    return value;
  })();
  pending.set(key, operation);
  try {
    return await operation;
  } finally {
    pending.delete(key);
  }
}
function evaluated(data, env) {
  const variants = data.variants.map((v) => ({
    ...v,
    compatibility: mediaCompatibility(v.pack, env),
  }));
  const chosen =
    variants
      .filter((v) => v.compatibility.status === "fits")
      .sort((a, b) =>
        compareMediaVariants(
          { filename: a.filename, size: a.pack.size },
          { filename: b.filename, size: b.pack.size },
        ),
      )[0] || variants.slice().sort((a, b) => a.pack.size - b.pack.size)[0];
  return {
    variants,
    compatibility: chosen
      ? {
          ...chosen.compatibility,
          filename: chosen.filename,
          variants: variants.length,
        }
      : {
          ...data.compatibility,
          requirements: mediaRequirements(data.compatibility, env),
        },
  };
}
export async function mediaLibrarySearch({
  query = "",
  task,
  sort = "latest",
  fit = "all",
  limit = 24,
  fresh = false,
}) {
  if (
    !["image", "video"].includes(task) ||
    typeof query !== "string" ||
    query.length > 120 ||
    !["latest", "popular", "updated"].includes(sort) ||
    !["all", "fits"].includes(fit) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 120
  )
    throw Error("Invalid media search");
  const key = hash(
      JSON.stringify({
        query,
        task,
        sort,
        limit,
        kindPolicy: 3,
        session: hubSession(),
      }),
    ),
    file = path.join(root, "search", key + ".json");
  let record = hubConnected() ? null : await read(file, null);
  if (state.offline) {
    if (!record)
      throw Error(
        "No saved results. Installed models remain available offline.",
      );
  } else if (fresh || !record || Date.now() - record.fetchedAt > 60000) {
    const tags =
      task === "image"
        ? ["text-to-image", "image-to-image"]
        : ["text-to-video", "image-to-video", "AudioVideo"];
    const responses = await Promise.allSettled(
      tags.map(async (tag) => {
        const params = new URLSearchParams({
          [tag === "AudioVideo" ? "filter" : "pipeline_tag"]: tag,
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
        const list = await (
          await hub("https://huggingface.co/api/models?" + params)
        ).json();
        if (!Array.isArray(list)) throw Error("Invalid media results");
        return list;
      }),
    );
    if (query.includes("/") && mediaRepo(query.trim()))
      responses.push(
        await hub("https://huggingface.co/api/models/" + query.trim())
          .then((r) => r.json())
          .then(async (m) => {
            const matches =
              mediaTaskMatches(m, task) ||
              (!m.pipeline_tag &&
                mediaRepo(m.id) &&
                (await metadata(m.id, m.sha, task, true)).variants.length > 0);
            return { status: "fulfilled", value: matches ? [m] : [] };
          })
          .catch((reason) => ({ status: "rejected", reason })),
      );
    const unique = new Map();
    for (const r of responses)
      if (r.status === "fulfilled")
        for (const m of r.value)
          if (mediaRepo(m.id))
            unique.set(m.id, {
              repo: m.id,
              revision: m.sha,
              createdAt: m.createdAt,
              updatedAt: m.lastModified,
              downloads: m.downloads || 0,
              task,
              format: task === "image" ? "Image" : "Video",
            });
    const errors = responses
      .filter((r) => r.status === "rejected")
      .map((r) => r.reason.message);
    if (!unique.size && errors.length) throw Error(errors[0]);
    const candidates = [...unique.values()].sort((a, b) =>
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
        responses.some(
          (r) => r.status === "fulfilled" && r.value.length === limit,
        ),
    };
    if (!hubConnected()) await write(file, record);
  }
  const env = await environment(),
    entries = new Array(record.candidates.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (cursor < record.candidates.length) {
        const i = cursor++,
          entry = record.candidates[i];
        try {
          const data = await metadata(entry.repo, entry.revision, task);
          entries[i] = {
            ...entry,
            compatibility: evaluated(data, env).compatibility,
          };
        } catch (e) {
          entries[i] = { ...entry, compatibility: unknown(e.message) };
        }
      }
    }),
  );
  return {
    entries:
      fit === "fits"
        ? entries.filter((e) => e.compatibility.status === "fits")
        : entries,
    errors: record.errors,
    fetchedAt: record.fetchedAt,
    source: "Hugging Face",
    cached: !!state.offline,
    offline: !!state.offline,
    scanned: entries.length,
    hasMore: record.hasMore,
    limit,
    hardware: {
      cpu: env.hardware.cpu,
      memoryGB: env.hardware.memoryGB,
      codingMemoryGB: env.codingMemoryGB,
    },
    unknown: entries.filter((e) => e.compatibility.status === "unknown").length,
  };
}
export async function mediaLibraryRepository({ repo, revision, task }) {
  const data = await metadata(repo, revision, task, true),
    env = await environment(),
    result = evaluated(data, env);
  for (const v of result.variants)
    if (!v.catalog)
      await write(path.join(root, "plans", v.pack.id + ".json"), v.pack);
  const { nativeMediaStatus } = await import("./native-media.mjs");
  const native = await nativeMediaStatus();
  const { characterRuntimeStatus } = await import("./character-training.mjs");
  const videoRuntime = await characterRuntimeStatus();
  for (const v of result.variants) {
    const existing = native.packs.find((p) => p.id === v.pack.id);
    if (existing?.compatibility)
      v.compatibility = { ...v.compatibility, ...existing.compatibility };
    const installed =
      native.packs.find((p) => p.id === v.pack.id)?.installed || false;
    const filesInstalled =
      native.packs.find((p) => p.id === v.pack.id)?.filesInstalled || false;
    const engineReady =
      native.available && (v.pack.pipeline !== "ltx" || videoRuntime.ready);
    v.compatibility.requirements = mediaRequirements(v.compatibility, env, {
      engineReady,
      engineAvailable: native.available,
      installed: filesInstalled,
      files: v.pack.files.length,
      size: v.pack.size,
      setupError: !native.available
        ? "The bundled media engine is missing or unsupported. Install the complete Apple-silicon crackedcode app on macOS 26 or later."
        : v.pack.pipeline === "ltx"
          ? videoRuntime.reason || videoRuntime.setup?.error
          : null,
    });
    v.compatibility.installed = installed;
    v.compatibility.filesInstalled = filesInstalled;
    v.compatibility.engineReady = engineReady;
    v.compatibility.installable =
      native.available && v.compatibility.status === "fits";
    v.compatibility.engine =
      v.pack.engine ||
      (v.pack.pipeline === "ltx" ? "LTX-2.3 · MLX" : "FLUX.2 Klein · Metal");
  }
  return {
    repo,
    revision,
    task,
    license: data.license,
    variants: result.variants.map((v) => ({
      id: v.pack.id,
      catalog: !!v.catalog,
      filename: v.filename,
      size: v.pack.size,
      files: v.pack.files.length,
      ...v.compatibility,
      compatible: v.compatibility.status === "fits",
    })),
    compatibility: result.compatibility,
  };
}
export async function mediaLibraryInstall(id) {
  if (!/^media-[a-f0-9]{24}$/.test(id || ""))
    throw Error("Invalid media selection");
  const pack = await read(path.join(root, "plans", id + ".json"), null);
  if (!validMediaPack(pack))
    throw Error("Check the model files before downloading");
  const { registerMediaPack, nativeMediaInstall, nativeMediaStatus } =
    await import("./native-media.mjs");
  const prior = (await nativeMediaStatus()).packs.find((p) => p.id === id);
  const fit =
    prior?.compatibility || mediaCompatibility(pack, await environment());
  if (fit.status !== "fits") throw Error(fit.reason || fit.label);
  await registerMediaPack(pack);
  return nativeMediaInstall(id);
}
