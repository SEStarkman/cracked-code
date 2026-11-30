import fs from "node:fs/promises";
import path from "node:path";
import { assessHardware, hardwareInfo } from "./hardware.mjs";
// Architecture support of the checksum-pinned MLX-LM runtime, not filename guesses.
const supported = new Set([
  "llama",
  "mistral",
  "mixtral",
  "qwen2",
  "qwen2_moe",
  "qwen3",
  "qwen3_moe",
  "qwen3_next",
  "qwen3_5",
  "qwen3_5_moe",
  "qwen4_exp",
  "qwen2_vl",
  "qwen3_vl",
  "qwen3_vl_moe",
  "gemma",
  "gemma2",
  "gemma3",
  "phi3",
  "phi",
  "deepseek_v2",
  "deepseek_v3",
  "gpt_oss",
  "granite",
  "starcoder2",
]);
const vision = new Set([
  "qwen2_vl",
  "qwen3_vl",
  "qwen3_vl_moe",
  "qwen3_5",
  "qwen3_5_moe",
  "qwen4_exp",
]);
export function mlxArchitectureSupport(config) {
  const architecture = config.model_type;
  return {
    architecture,
    vision: !!config.vision_config && vision.has(architecture),
    unavailable: supported.has(architecture)
      ? null
      : `MLX architecture ${architecture || "unknown"} is not supported by this runtime`,
  };
}
export async function inspectMLX(dir) {
  const names = await fs.readdir(dir),
    files = names.filter((n) => n.endsWith(".safetensors"));
  if (!files.length) return null;
  let config;
  try {
    config = JSON.parse(
      await fs.readFile(path.join(dir, "config.json"), "utf8"),
    );
  } catch {
    return null;
  }
  const type = config.model_type,
    quant = config.quantization || config.quantization_config;
  let reason = null,
    size = 0;
  for (const n of files) {
    const s = await fs.lstat(path.join(dir, n));
    if (s.isSymbolicLink() || !s.isFile() || s.size < 8)
      reason = "Incomplete or linked model weights";
    size += s.size;
  }
  // Validate the shard index before a model can be selected, including path traversal.
  if (names.includes("model.safetensors.index.json")) {
    try {
      const index = JSON.parse(
        await fs.readFile(
          path.join(dir, "model.safetensors.index.json"),
          "utf8",
        ),
      );
      const shards = [...new Set(Object.values(index.weight_map || {}))];
      if (
        !shards.length ||
        shards.some(
          (n) =>
            typeof n !== "string" ||
            path.basename(n) !== n ||
            !files.includes(n),
        )
      )
        reason = "Model download is missing weight shards";
    } catch {
      reason = "Invalid model shard index";
    }
  }
  for (const n of files) {
    const shard = n.match(/-(\d{5})-of-(\d{5})\.safetensors$/);
    if (shard) {
      for (let i = 1; i <= Number(shard[2]); i++)
        if (
          !files.includes(
            n.replace(/-\d{5}-of-/, "-" + String(i).padStart(5, "0") + "-of-"),
          )
        )
          reason = "Model download is missing weight shards";
    }
  }
  if (!names.includes("tokenizer.json") && !names.includes("tokenizer.model"))
    reason = "Model download is missing its tokenizer";
  if (!names.includes("tokenizer_config.json"))
    reason = "Model download is missing tokenizer configuration";
  const mlx = !!quant && !quant.quant_method;
  if (!mlx) reason = "Safetensors weights are not an MLX quantized model";
  if (!supported.has(type))
    reason = `MLX architecture ${type || "unknown"} is not supported by this runtime`;
  const assessment = assessHardware(hardwareInfo(), size, "MLX");
  return {
    format: mlx ? "MLX" : "Safetensors",
    size,
    ...assessment,
    architecture: type,
    vision: !!config.vision_config && vision.has(type),
    compatible: !reason && assessment.compatible,
    unavailable: reason || assessment.unavailable,
  };
}
