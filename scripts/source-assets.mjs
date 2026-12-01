import path from "node:path";
import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));

// Downloads `url` to `file` unless it is already there, then checks its SHA-256.
async function fetchVerified(url, sha256, file) {
  try {
    await fs.access(file);
  } catch {
    const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
    if (!response.ok)
      throw Error(`Download failed: HTTP ${response.status} for ${url}`);
    await pipeline(response.body, createWriteStream(file + ".partial"));
    await fs.rename(file + ".partial", file);
  }
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== sha256)
    throw Error("Checksum mismatch for " + path.basename(file));
}

// Apple silicon gets the full set: llama.cpp, the agent browser and the
// diffusion engine, pinned in workbench/assets.json.
async function installMacAssets(dest) {
  const manifest = path.join(repo, "workbench/assets.json");
  const assets = JSON.parse(await fs.readFile(manifest, "utf8"));
  const cache = path.join(repo, ".tmp/asset-cache");
  await fs.mkdir(cache, { recursive: true });
  for (const [name, asset] of Object.entries(assets)) {
    const archive = path.join(cache, asset.filename);
    await fetchVerified(asset.url, asset.sha256, archive);
    const output = path.join(dest, name);
    await fs.mkdir(output, { recursive: true });
    if (name === "runtime") {
      execFileSync("tar", ["-xzf", archive, "-C", output]);
      // Keep the server, its libraries, Metal resources and all license files.
      const folder = path.join(output, "llama-" + asset.version);
      for (const entry of await fs.readdir(folder)) {
        const p = path.join(folder, entry);
        const stat = await fs.lstat(p);
        if (
          stat.isFile() &&
          stat.mode & 0o111 &&
          !entry.endsWith(".dylib") &&
          entry !== "llama-server"
        )
          await fs.rm(p);
      }
    } else {
      execFileSync("ditto", ["-x", "-k", archive, output]);
      if (name === "diffusion")
        for (const unused of [
          "sd-server",
          "start-server.sh",
          "start-server.bat",
        ])
          await fs.rm(path.join(output, unused), { force: true });
    }
  }
  await fs.copyFile(manifest, path.join(dest, "provenance.json"));
}

// Other platforms get llama.cpp only, pinned in workbench/source.json.
export async function installSourceAssets(dest, config, work) {
  if (process.platform === "darwin" && process.arch === "arm64")
    return installMacAssets(dest);
  const [suffix, expected] =
    config.runtimes[process.platform + "-" + process.arch];
  const name = "llama-" + config.llama + "-bin-" + suffix;
  const file = path.join(work, name);
  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${config.llama}/${name}`;
  await fetchVerified(url, expected, file);
  const unpack = path.join(work, "runtime");
  await fs.mkdir(unpack);
  execFileSync("tar", ["-xf", file, "-C", unpack], { stdio: "inherit" });
  const executable =
    process.platform === "win32" ? "llama-server.exe" : "llama-server";
  const entries = await fs.readdir(unpack, {
    recursive: true,
    withFileTypes: true,
  });
  const servers = entries.filter(
    (item) => item.isFile() && item.name === executable,
  );
  if (servers.length !== 1)
    throw Error("Expected one llama-server in the verified runtime");
  const target = path.join(dest, "runtime", "llama-" + config.llama);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(servers[0].parentPath, target, {
    recursive: true,
    verbatimSymlinks: true,
  });
  await fs.writeFile(
    path.join(dest, "provenance.json"),
    JSON.stringify({ runtime: { url, sha256: expected } }),
  );
}
