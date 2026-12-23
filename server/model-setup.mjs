import fs from "node:fs/promises";
import { repositoryMetadata, repositoryAccess } from "./repository-files.mjs";
import {
  mediaTaskMatches,
  mediaRecipes,
  compareMediaVariants,
} from "./media-pipelines.mjs";
import {
  mediaLibraryRepository,
  mediaLibraryInstall,
} from "./media-model-library.mjs";
import { nativeMediaInstall } from "./native-media.mjs";
import { libraryPlan, libraryInstall } from "./model-library.mjs";
import { modelsDir } from "./models.mjs";
import { discoveryCompatibility } from "./model-compatibility.mjs";
import { diskInfo, hardwareInfo } from "./hardware.mjs";
import { assetStatus } from "./assets.mjs";
import { ggufArchitecture } from "./hub-file-header.mjs";
import { validHubRepo } from "./hub-access.mjs";
import { hub, small } from "./hub.mjs";

async function prepare(repo, meta, format, task, filename) {
  const revision = meta.sha;
  const siblings = meta.siblings || [];
  let kind =
    ["image", "video"].find(
      (kind) =>
        mediaTaskMatches(meta, kind) ||
        mediaRecipes.some(
          (p) => p.kind === kind && [p.repo, p.upstreamRepo].includes(repo),
        ),
    ) || (["image", "video"].includes(task) ? task : null);
  let detail;
  if (
    !kind &&
    !meta.pipeline_tag &&
    !meta.gguf?.architecture &&
    !siblings.some((f) => f.rfilename === "tokenizer_config.json") &&
    siblings.some((f) => /\.(gguf|safetensors)$/i.test(f.rfilename))
  ) {
    detail = await mediaLibraryRepository({ repo, revision, task: "image" });
    if (detail.variants.length) kind = "image";
  }
  if (kind) {
    detail ??= await mediaLibraryRepository({ repo, revision, task: kind });
    const variant = detail.variants
      .filter((v) => v.installable)
      .sort(compareMediaVariants)[0];
    if (!variant && detail.compatibility.alternativeId) {
      // Only the exact upstream model may use its pinned native edition automatically.
      const edition = mediaRecipes.find(
        (p) =>
          p.id === detail.compatibility.alternativeId &&
          p.upstreamRepo === repo,
      );
      const weights = edition?.files.find((f) => f.role === "diffusion");
      if (weights) {
        const native = await mediaLibraryRepository({
          repo: weights.repo,
          revision: weights.revision,
          task: kind,
        });
        const compatible = native.variants.find(
          (v) => v.catalog && v.id === edition.id && v.installable,
        );
        if (compatible)
          return {
            kind,
            id: edition.id,
            catalog: true,
            installed: compatible.installed,
            source: weights.repo,
          };
      }
    }
    if (!variant) {
      const first = detail.variants[0];
      const blocker = first?.requirements?.find((r) => r.status === "blocked");
      throw Error(
        blocker?.detail ||
          first?.reason ||
          detail.compatibility.reason ||
          "No generation engine matches these weights. Open the publisher instructions.",
      );
    }
    return {
      kind,
      id: variant.id,
      installed: variant.installed,
      catalog: variant.catalog,
    };
  }
  if (
    meta.pipeline_tag &&
    !["text-generation", "image-text-to-text", "conversational"].includes(
      meta.pipeline_tag,
    )
  )
    throw Error(
      "crackedcode has no local engine for the " +
        meta.pipeline_tag +
        " task. Download the repository files and open the publisher’s instructions.",
    );
  if (
    meta.tags?.some((t) => ["lora", "peft"].includes(t)) ||
    siblings.some((f) => f.rfilename === "adapter_config.json")
  )
    throw Error(
      "These adapter weights require their matching base model. Download the files and use the adapter loader in the publisher’s instructions.",
    );
  const gguf = siblings.some((f) => /\.gguf$/i.test(f.rfilename));
  const mlx =
    siblings.some((f) => f.rfilename === "config.json") &&
    siblings.some(
      (f) => !f.rfilename.includes("/") && f.rfilename.endsWith(".safetensors"),
    );
  const selected =
    format === "MLX" && mlx ? "MLX" : gguf ? "GGUF" : mlx ? "MLX" : null;
  if (!selected)
    throw Error(
      "No crackedcode engine loads this " +
        (meta.pipeline_tag || meta.library_name || "model") +
        " repository layout. Download the files or open the publisher’s setup instructions.",
    );
  const config =
    selected === "MLX"
      ? JSON.parse(
          (await small(repo, revision, "config.json")).bytes.toString("utf8"),
        )
      : undefined;
  if (selected === "GGUF" && !meta.gguf?.architecture) {
    const weight = siblings.find(
      (f) =>
        /\.gguf$/i.test(f.rfilename) &&
        !/lora|mmproj|imatrix/i.test(f.rfilename),
    );
    if (weight)
      meta.gguf = {
        architecture: await ggufArchitecture(repo, revision, weight.rfilename),
      };
  }
  await fs.mkdir(modelsDir, { recursive: true });
  const fit = discoveryCompatibility(
    { ...meta, gated: false },
    {
      format: selected,
      config,
      hardware: hardwareInfo(),
      diskBytes: (await diskInfo(modelsDir)).availableBytes,
    },
  );
  const choice = filename && fit.choices?.find((c) => c.filename === filename);
  if (filename && !choice) throw Error("Choose one of the listed sizes.");
  if (choice?.unavailable) throw Error(choice.unavailable);
  if (fit.status !== "fits")
    throw Error(
      (fit.reason || fit.label).replace(/\.?$/, ". ") +
        (fit.status === "too-large"
          ? "Choose a smaller size or a smaller model."
          : fit.status === "disk"
            ? "Free some disk space or choose a smaller size."
            : "Look for a GGUF or MLX version of this model."),
    );
  if (selected === "GGUF" && !(await assetStatus()).runtime)
    throw Error(
      "The bundled llama.cpp engine is missing. Reinstall crackedcode and retry.",
    );
  const projectors = siblings
    .filter((f) => /mmproj.*\.gguf$/i.test(f.rfilename))
    .sort((a, b) => (a.size ?? a.lfs?.size) - (b.size ?? b.lfs?.size));
  if (
    selected === "GGUF" &&
    meta.pipeline_tag === "image-text-to-text" &&
    !projectors.length
  )
    throw Error(
      "Vision setup needs a matching GGUF projector. Choose a conversion that includes mmproj weights.",
    );
  if (selected === "GGUF" && projectors.length > 1) {
    const families = new Set(
      projectors.map((f) =>
        f.rfilename.replace(/(?:f16|f32|bf16|q\d+(?:_[a-z0-9]+)*)/gi, ""),
      ),
    );
    if (families.size > 1)
      throw Error(
        "Multiple vision projectors are available. Use More options to select the matching projector.",
      );
  }
  const plan = await libraryPlan({
    repo,
    revision,
    format: selected,
    ...(selected === "GGUF"
      ? {
          filename: filename || fit.filename,
          projector: projectors[0]?.rfilename,
        }
      : {}),
  });
  if (!plan.compatible) throw Error(plan.unavailable);
  return { kind: "coding", id: plan.id };
}

export function matchingConversion(meta, source, task) {
  const bases = [meta.cardData?.base_model ?? []].flat();
  return (
    bases.length === 1 &&
    bases[0] === source &&
    meta.tags?.includes("base_model:quantized:" + source) &&
    !meta.tags.some((t) => ["peft", "lora", "merge"].includes(t)) &&
    (!meta.pipeline_tag || meta.pipeline_tag === task)
  );
}

export async function setupRepository({
  repo,
  revision,
  format,
  task,
  filename,
}) {
  const original = await repositoryMetadata(repo, revision);
  const access = await repositoryAccess(repo, original);
  if (access) throw Error(access);
  let resolved = repo,
    plan;
  try {
    plan = await prepare(repo, original, format, task, filename);
  } catch (directError) {
    if (filename) throw directError;
    const canonical = original.id || repo;
    if (
      !validHubRepo(canonical) ||
      ![
        "text-generation",
        "conversational",
        "image-text-to-text",
        "text-to-image",
        "image-to-image",
        "text-to-video",
        "image-to-video",
      ].includes(original.pipeline_tag) ||
      original.tags?.some((t) => t === "peft" || t === "lora")
    )
      throw directError;
    const lineage = "base_model:quantized:" + canonical;
    const params = new URLSearchParams({
      filter: lineage,
      sort: "downloads",
      direction: "-1",
      limit: "12",
      full: "true",
    });
    const matches = await (
      await hub("https://huggingface.co/api/models?" + params)
    ).json();
    const publisher = canonical.split("/")[0];
    const candidates = matches
      .filter(
        (m) =>
          validHubRepo(m.id) &&
          m.id !== canonical &&
          m.tags?.includes(lineage) &&
          /^[a-f0-9]{40}$/.test(m.sha),
      )
      .sort(
        (a, b) =>
          Number(b.id.startsWith(publisher + "/")) -
          Number(a.id.startsWith(publisher + "/")),
      );
    const reasons = [];
    for (const candidate of candidates) {
      try {
        const meta = await repositoryMetadata(candidate.id, candidate.sha);
        if (!matchingConversion(meta, canonical, original.pipeline_tag))
          continue;
        const access = await repositoryAccess(candidate.id, meta);
        if (access) throw Error(access);
        plan = await prepare(candidate.id, meta, undefined, task);
        resolved = candidate.id;
        break;
      } catch (e) {
        reasons.push(candidate.id + " — " + e.message);
      }
    }
    if (!plan)
      throw Error(
        directError.message +
          (reasons.length ? " Checked conversion " + reasons[0] : ""),
      );
  }
  if (plan.kind === "coding") {
    const job = await libraryInstall(plan.id);
    plan.installed = job.status === "complete";
  } else if (!plan.installed)
    await (plan.catalog ? nativeMediaInstall : mediaLibraryInstall)(plan.id);
  return {
    kind: plan.kind,
    id: plan.id,
    installed: plan.installed,
    source: plan.source || resolved,
  };
}
