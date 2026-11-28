import fs from "node:fs/promises";
import { assessHardware } from "./hardware.mjs";
import { mlxArchitectureSupport } from "./mlx-models.mjs";
import { ggufFiles, mlxFiles } from "./model-files.mjs";
const engine = JSON.parse(
  await fs.readFile(
    new URL("./gguf-architectures.json", import.meta.url),
    "utf8",
  ),
);
const ggufArchitectures = new Set(engine.architectures);
export function discoveryCompatibility(
  meta,
  { format, config, hardware, diskBytes = Infinity },
) {
  const unknown = (reason) => ({
    status: "unknown",
    label: "Requirements unknown",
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
      label: "Unsupported task",
      reason: meta.pipeline_tag,
      estimated: true,
    };
  const files = meta.siblings || [];
  let candidates = [],
    architecture;
  try {
    if (format === "MLX") {
      if (!config) return unknown("Configuration metadata is unavailable");
      const support = mlxArchitectureSupport(config);
      architecture = support.architecture;
      if (support.unavailable)
        return {
          status: "unsupported",
          label: "Runtime update needed",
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
          label: "Unsupported conversion",
          reason: "Requires MLX quantized weights",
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
      if (!ggufArchitectures.has(architecture))
        return {
          status: "unsupported",
          label: "Runtime update needed",
          architecture,
          reason: `${architecture} is not supported by ${engine.runtime}`,
          estimated: true,
        };
      const projectors = files.filter((f) =>
        /mmproj.*\.gguf$/i.test(f.rfilename),
      );
      const projectorBytes = projectors.length
        ? Math.max(...projectors.map((f) => f.lfs?.size || f.size || NaN))
        : 0;
      if (!Number.isFinite(projectorBytes))
        return unknown("Vision projector size is unavailable");
      for (const file of files) {
        if (
          !/\.gguf$/i.test(file.rfilename) ||
          /mmproj|lora|imatrix/i.test(file.rfilename) ||
          /-\d{5}-of-/.test(file.rfilename.replace("-00001-of-", "-first-of-"))
        )
          continue;
        try {
          const group = ggufFiles(files, file.rfilename);
          candidates.push({
            filename: file.rfilename,
            size: group.reduce((s, f) => s + f.size, 0) + projectorBytes,
          });
        } catch {}
      }
    }
  } catch (e) {
    return unknown(e.message);
  }
  if (!candidates.length)
    return unknown("Complete model file sizes and hashes are unavailable");
  const choices = candidates.map((c) => ({
    ...c,
    ...assessHardware(hardware, c.size),
  }));
  const fits = choices
    .filter((c) => c.compatible && c.size + 1024 ** 3 < diskBytes)
    .sort((a, b) => b.size - a.size);
  const chosen = fits[0] || choices.sort((a, b) => a.size - b.size)[0];
  const unavailablePlatform =
    hardware.platform !== "darwin" ||
    hardware.arch !== "arm64" ||
    hardware.osMajor < 23;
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
        ? "Estimated fit"
        : status === "disk"
          ? "Not enough disk space"
          : status === "unsupported"
            ? "Runtime unavailable"
            : "Does not fit",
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
    variants: choices.length,
  };
}
