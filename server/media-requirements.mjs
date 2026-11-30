// Interpret metadata only. Never execute repository code or infer runtime support from a name alone.
const text = (v) => (typeof v === "string" ? v.slice(0, 100) : "");
export function mediaEngineRequirement(full, { config = {}, index = {} } = {}) {
  config = config && typeof config === "object" ? config : {};
  index = index && typeof index === "object" ? index : {};
  const files = (full.siblings || []).map((f) => f.rfilename),
    tags = full.tags || [],
    kind = text(full.library_name),
    type = text(config.model_type),
    klass = text(index._class_name || config._class_name);
  if (
    files.includes("adapter_config.json") ||
    tags.some((t) => ["lora", "peft"].includes(t))
  )
    return {
      code: "adapter",
      family: "Adapter",
      engine: "Matching base model + adapter loader",
      label: "Base model required",
      reason:
        "These are adapter weights, not a standalone generator. crackedcode has no verified base-model pairing and loader for this adapter.",
    };
  if (files.includes("prime_infer_runtime.py") || tags.includes("prime-quant"))
    return {
      code: "gpu-backend",
      family: "Wan / PRIME-Quant",
      engine: "PRIME-Quant CUDA/ROCm",
      label: "GPU backend unavailable",
      reason:
        "This conversion uses custom PRIME-Quant kernels. crackedcode’s Apple Metal engines cannot load that format; installing Python packages will not add CUDA or ROCm hardware.",
    };
  if (/minimax[-_]?h3/i.test(type) || tags.includes("minimax-h3"))
    return {
      code: "integration",
      family: "MiniMax H3",
      engine: "MiniMax H3",
      label: "MiniMax H3 engine unavailable",
      reason:
        "This checkpoint needs a MiniMax H3 model loader, sampler and matching companion models. That engine is not integrated in crackedcode yet.",
    };
  if (files.includes("Wan2.1_VAE.pth"))
    return {
      code: "integration",
      family: "Wan 2.1",
      engine: "Wan 2.1 original checkpoint loader",
      label: "Wan 2.1 engine unavailable",
      reason:
        "This repository uses original Wan checkpoints, including .pth VAE/text-encoder files. It is not a supported LTX-2.3 MLX pack; a Wan 2.1 loader and verified companions are needed.",
    };
  if (klass)
    return {
      code: "integration",
      family: klass,
      engine: kind || klass,
      label: klass + " engine unavailable",
      reason: `The ${klass} pipeline and this checkpoint layout are not integrated in crackedcode. A package download alone does not provide the required loader and generation adapter.`,
    };
  return {
    code: "unknown-layout",
    family: type || kind || "Unrecognized architecture",
    engine: kind || "Unknown",
    label: "Engine requirements unknown",
    reason:
      "No supported engine matches this repository’s metadata and weight layout. Working memory and installable dependencies have not been verified.",
  };
}
const row = (id, label, status, detail) => ({ id, label, status, detail });
export function mediaRequirements(
  compat,
  env,
  { engineReady, engineAvailable, installed, files, size, setupError } = {},
) {
  const h = env.hardware,
    platform = h.platform === "darwin" && h.arch === "arm64" && h.osMajor >= 25;
  const requirements = [
    row(
      "platform",
      "Computer",
      platform ? "met" : "blocked",
      platform
        ? "Apple silicon · macOS 26 or later"
        : "Requires Apple silicon and macOS 26 or later",
    ),
  ];
  if (compat.status === "access")
    return [
      ...requirements,
      row("access", "Publisher access", "blocked", compat.reason),
      row(
        "memory",
        "Memory",
        "unknown",
        "Connect a Hugging Face read token with access to this model, then retry setup.",
      ),
    ];
  if (compat.pipeline) {
    requirements.push(
      row(
        "memory",
        "Memory",
        compat.memoryGB > compat.budgetGB ? "blocked" : "met",
        `≈ ${compat.memoryGB} GB required; ${compat.budgetGB} GB budget after macOS and the active coding model`,
      ),
    );
    requirements.push(
      row(
        "disk",
        "Storage",
        (compat.downloadBytes ?? size) + (compat.setupBytes || 0) + 1024 ** 3 >
          env.diskBytes
          ? "blocked"
          : "met",
        `≈ ${(((compat.downloadBytes ?? size) + (compat.setupBytes || 0)) / 1024 ** 3 + 1).toFixed(1)} GB additional space including downloads, media tools and 1 GB working space; ${(env.diskBytes / 1024 ** 3).toFixed(1)} GB free`,
      ),
    );
    const engine = row(
      "engine",
      "Generation engine",
      engineAvailable === false
        ? "blocked"
        : engineReady === undefined
          ? "unknown"
          : engineReady
            ? "met"
            : "missing",
      setupError ||
        (compat.pipeline === "qwen-image-21"
          ? "Qwen-Image-2.1 · bundled Metal engine"
          : compat.pipeline === "ltx"
            ? "Managed Python, MLX video libraries and decoder"
            : "Bundled native Metal image engine"),
    );
    if (platform && engineAvailable === false) engine.repairApp = true;
    requirements.push(engine);
    requirements.push(
      row(
        "models",
        "Model files",
        installed ? "met" : "missing",
        compat.pipeline === "qwen-image-21"
          ? "Diffusion weights, Qwen3-VL text encoder and Qwen-Image-2.1 decoder"
          : files === 1
            ? "Complete checkpoint with the text encoder and decoder"
            : `${files} verified files including required companion weights`,
      ),
    );
  } else if (compat.alternativeId) {
    requirements.push(row("edition", "Model format", "missing", compat.reason));
  } else {
    requirements.push(
      row("engine", "Generation engine", "blocked", compat.reason),
    );
    requirements.push(
      row(
        "memory",
        "Memory",
        "unknown",
        "Working memory cannot be verified until a supported engine and complete model recipe are available",
      ),
    );
    requirements.push(
      row(
        "dependencies",
        "Installable requirements",
        "blocked",
        "Download the repository files and open the publisher’s instructions to use its engine.",
      ),
    );
  }
  return requirements;
}
