import path from "node:path";
export const safeModelFile = (n) =>
  typeof n === "string" &&
  n.length <= 512 &&
  !path.isAbsolute(n) &&
  !n.includes("\\") &&
  n.split("/").every((p) => p && p !== "." && p !== "..");
// Speculative-decoding helpers ship beside the real weights; they are not the model.
export const draftArchitectures = new Set(["dflash", "eagle3"]);
// A model with MTP inside its name is a full model; an mtp- file is a helper.
export const draftWeight = (n) =>
  /(^|[-_./])(draft|dflash|dspark|eagle3?)([-_.]|$)|(^|\/)mtp[-_/]/i.test(n);
// The first file of each complete GGUF weight set, excluding helpers.
export const ggufWeight = (n) =>
  /\.gguf$/i.test(n) &&
  !/mmproj|lora|imatrix/i.test(n) &&
  !draftWeight(n) &&
  !/-\d{5}-of-/.test(n.replace("-00001-of-", "-first-of-"));

export function ggufFiles(files, filename, projector) {
  if (
    !safeModelFile(filename) ||
    !filename.endsWith(".gguf") ||
    /mmproj|lora|imatrix/i.test(filename)
  )
    throw Error("Choose model weights");
  const shard = filename.match(/-(\d{5})-of-(\d{5})\.gguf$/i);
  let names = [filename];
  if (shard) {
    if (Number(shard[2]) > 1000) throw Error("Too many model shards");
    names = Array.from({ length: Number(shard[2]) }, (_, i) =>
      filename.replace(
        /-\d{5}-of-/,
        "-" + String(i + 1).padStart(5, "0") + "-of-",
      ),
    );
  }
  if (projector) {
    if (!safeModelFile(projector) || !/mmproj.*\.gguf$/i.test(projector))
      throw Error("Invalid vision projector");
    names.push(projector);
  }
  return names.map((n) => {
    const f = files.find((f) => f.rfilename === n);
    if (!f?.lfs?.sha256 || !Number.isSafeInteger(f.lfs.size) || f.lfs.size < 1)
      throw Error("Model files are incomplete or lack verified hashes");
    return { filename: n, size: f.lfs.size, sha256: f.lfs.sha256 };
  });
}
export function mlxFiles(siblings) {
  const weights = siblings.filter(
    (f) => !f.rfilename.includes("/") && f.rfilename.endsWith(".safetensors"),
  );
  if (!weights.length) throw Error("No root MLX weights found");
  for (const f of weights) {
    const shard = f.rfilename.match(/-(\d{5})-of-(\d{5})\.safetensors$/);
    if (shard) {
      if (Number(shard[2]) > 1000) throw Error("Too many model shards");
      for (let i = 1; i <= Number(shard[2]); i++)
        if (
          !weights.some(
            (w) =>
              w.rfilename ===
              f.rfilename.replace(
                /-\d{5}-of-/,
                "-" + String(i).padStart(5, "0") + "-of-",
              ),
          )
        )
          throw Error("Model weight shards are missing");
    }
  }
  return weights.map((f) => {
    if (
      !/^[a-f0-9]{64}$/.test(f.lfs?.sha256 || "") ||
      !Number.isSafeInteger(f.lfs?.size) ||
      f.lfs.size < 1
    )
      throw Error("Model weights lack verified hashes");
    return { filename: f.rfilename, size: f.lfs.size, sha256: f.lfs.sha256 };
  });
}
