import fs from "node:fs/promises";
import { assessHardware, supportsCodingRuntime } from "./hardware.mjs";
import { mlxArchitectureSupport } from "./mlx-models.mjs";
import {
  draftArchitectures,
  ggufFiles,
  ggufWeight,
  mlxFiles,
} from "./model-files.mjs";
const engine = JSON.parse(
  await fs.readFile(
    new URL("./gguf-architectures.json", import.meta.url),
    "utf8",
  ),
);
const ggufArchitectures = new Set(engine.architectures);
// Bits per weight from a GGUF filename, such as Q4_K_M, IQ3_XS, MXFP4 or BF16.
export function weightBits(filename) {
  const m = filename.match(
    /(?:^|[-_./])(?:I?Q(\d)(?=[-_.])|(?:MX)?FP(\d{1,2})(?=[-_.])|B?F(16|32)(?=[-_.]))/i,
  );
  return m ? Number(m[1] || m[2] || m[3]) : null;
}
// Four to eight bits keeps most of the quality at a fraction of the size.
// Small models stay fast at eight bits; larger ones default to Q4_K_M.
function recommended(fits) {
  const usual = fits.filter((c) => c.bits >= 4 && c.bits <= 8);
  const small = usual.find((c) => c.size <= 4 * 1024 ** 3 && c.bits === 8);
  const lowest = Math.min(...usual.map((c) => c.bits));
  return (
    small ||
    usual.find((c) => /q4_k_m\b/i.test(c.filename)) ||
    usual.find((c) => c.bits === lowest) ||
    fits.find((c) => !c.bits || c.bits < 4) ||
    fits.at(-1)
  );
}
export function discoveryCompatibility(
  meta,
  { format, config, hardware, diskBytes = Infinity },
) {
  const unknown = (reason) => ({
    status: "unknown",
    label: "Can’t tell if it will run",
    reason,
    estimated: true,
  });
  if (meta.gated)
    return { status: "access", label: "Access required", estimated: true };
  if (
    meta.pipeline_tag &&
    !["text-generation", "image-text-to-text", "conversational"].includes(
      meta.pipeline_tag,
    )
  )
    return {
      status: "unsupported",
      label: "Not a coding model",
      reason: "Made for " + meta.pipeline_tag.replaceAll("-", " "),
      estimated: true,
    };
  const files = meta.siblings || [];
  let candidates = [],
    incomplete = false,
    architecture;
  try {
    if (format === "MLX") {
      if (!config) return unknown("Configuration metadata is unavailable");
      const support = mlxArchitectureSupport(config);
      architecture = support.architecture;
      if (support.unavailable)
        return {
          status: "unsupported",
          label: "Not supported yet",
          architecture,
          reason: support.unavailable,
          estimated: true,
        };
      if (
        !(config.quantization || config.quantization_config) ||
        config.quantization_config?.quant_method
      )
        return {
          status: "unsupported",
          label: "Not supported",
          reason: "Look for a version with 4-bit or 8-bit in its name",
          estimated: true,
        };
      candidates = [
        {
          filename: "MLX",
          size: mlxFiles(files).reduce((s, f) => s + f.size, 0),
        },
      ];
    } else {
      architecture = meta.gguf?.architecture;
      if (!architecture) return unknown("Architecture metadata is unavailable");
      if (draftArchitectures.has(architecture))
        return {
          status: "unsupported",
          label: "Helper model only",
          architecture,
          reason: "This only speeds up another model; it can’t run on its own",
          estimated: true,
        };
      if (!ggufArchitectures.has(architecture))
        return {
          status: "unsupported",
          label: "Not supported yet",
          architecture,
          reason: `crackedcode can’t run ${architecture} models yet`,
          estimated: true,
        };
      const projectors = files.filter((f) =>
        /mmproj.*\.gguf$/i.test(f.rfilename),
      );
      const projectorBytes = projectors.length
        ? Math.min(...projectors.map((f) => f.lfs?.size || f.size || NaN))
        : 0;
      if (!Number.isFinite(projectorBytes))
        return unknown("Vision projector size is unavailable");
      for (const file of files) {
        if (!ggufWeight(file.rfilename)) continue;
        try {
          const group = ggufFiles(files, file.rfilename);
          candidates.push({
            filename: file.rfilename,
            size: group.reduce((s, f) => s + f.size, 0) + projectorBytes,
          });
        } catch {
          // A shard set missing files is still uploading or broken.
          const total = Number(
            file.rfilename.match(/-of-(\d{5})\.gguf$/i)?.[1],
          );
          incomplete ||=
            total > 0 &&
            files.filter((f) =>
              f.rfilename.startsWith(file.rfilename.split(/-\d{5}-of-/)[0]),
            ).length < total;
        }
      }
    }
  } catch (e) {
    return unknown(e.message);
  }
  if (!candidates.length)
    return incomplete
      ? {
          status: "incomplete",
          label: "Upload incomplete",
          architecture,
          reason: "Some model files are missing or still uploading",
          estimated: true,
        }
      : unknown("Complete model file sizes and hashes are unavailable");
  const choices = candidates
    .map((c) => ({
      ...c,
      bits: weightBits(c.filename),
      ...assessHardware(hardware, c.size, format),
    }))
    .sort((a, b) => b.size - a.size);
  const enoughDisk = (c) => c.size + 1024 ** 3 < diskBytes;
  const fits = choices.filter((c) => c.compatible && enoughDisk(c));
  const chosen = recommended(fits) || choices.at(-1);
  const unavailablePlatform = !supportsCodingRuntime(hardware, format);
  const status = fits.length
    ? "fits"
    : unavailablePlatform
      ? "unsupported"
      : chosen.compatible
        ? "disk"
        : "too-large";
  return {
    status,
    label:
      status === "fits"
        ? "Should run on this computer"
        : status === "disk"
          ? "Not enough disk space"
          : status === "unsupported"
            ? "Not supported on this computer"
            : "Not enough memory",
    reason:
      status === "disk"
        ? "Free disk space before downloading"
        : chosen.unavailable,
    architecture,
    filename: chosen.filename,
    size: chosen.size,
    memoryGB: chosen.memoryGB,
    budgetGB: chosen.budgetGB,
    estimated: true,
    choices: choices
      .map((c) => ({
        filename: c.filename,
        size: c.size,
        bits: c.bits,
        memoryGB: c.memoryGB,
        unavailable:
          c.unavailable ||
          (enoughDisk(c) ? null : "Not enough disk space for this size"),
      }))
      .reverse(),
  };
}
