import os from "node:os";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
export const GiB = 1024 ** 3;
export function supportsCodingRuntime(
  { platform, arch, osMajor },
  format = "GGUF",
) {
  if (format === "MLX")
    return platform === "darwin" && arch === "arm64" && osMajor >= 23;
  return (
    ["x64", "arm64"].includes(arch) &&
    (platform === "linux" ||
      (platform === "win32" && osMajor >= 10) ||
      (platform === "darwin" && osMajor >= 23))
  );
}
export function assessHardware(
  { platform, arch, osMajor, memoryGB, freeGB },
  bytes,
  format = "GGUF",
) {
  const requiredGB = Math.ceil(((bytes / GiB) * 1.15 + 1.5) * 10) / 10;
  const supported = supportsCodingRuntime({ platform, arch, osMajor }, format);
  const budgetGB = Math.max(0, memoryGB - Math.max(3, memoryGB * 0.2));
  let reason = !supported
    ? format === "MLX"
      ? "MLX requires Apple silicon and macOS 14 or later"
      : "No coding runtime for this operating system or CPU"
    : memoryGB < 8
      ? "Requires at least 8 GB RAM"
      : requiredGB > budgetGB
        ? `Needs about ${requiredGB} GB of memory. This computer can spare about ${Math.floor(budgetGB)} GB.`
        : null;
  return {
    compatible: !reason,
    unavailable: reason,
    memoryGB: requiredGB,
    budgetGB,
    warning:
      !reason && freeGB < requiredGB
        ? "Close other applications before loading this model"
        : null,
  };
}
export function hardwareInfo() {
  return {
    platform: os.platform(),
    arch: os.arch(),
    osMajor: Number(os.release().split(".")[0]),
    cpu: os.cpus()[0]?.model || "CPU",
    memoryGB: os.totalmem() / GiB,
    freeGB: os.freemem() / GiB,
  };
}
export async function diskInfo(directory) {
  const s = await fs.statfs(directory);
  return { availableBytes: Number(s.bavail) * Number(s.bsize) };
}
export function availableMemoryGB() {
  if (os.platform() === "linux") {
    try {
      const kb = readFileSync("/proc/meminfo", "utf8").match(
        /^MemAvailable:\s+(\d+) kB/m,
      )?.[1];
      if (kb) return (Number(kb) * 1024) / GiB;
    } catch {}
  }
  if (os.platform() !== "darwin") return os.freemem() / GiB;
  try {
    const v = execFileSync("/usr/bin/vm_stat", {
      encoding: "utf8",
      timeout: 2000,
    });
    const page = Number(v.match(/page size of (\d+) bytes/)?.[1] || 16384);
    const count = (name) =>
      Number(v.match(new RegExp("Pages " + name + ":\\s+(\\d+)"))?.[1] || 0);
    return (
      ((count("free") + count("inactive") + count("speculative")) * page) / GiB
    );
  } catch {
    return os.freemem() / GiB;
  }
}
