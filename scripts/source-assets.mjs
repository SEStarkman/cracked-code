import path from "node:path";
import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { prepareAssets, unpackTor } from "./prepare-assets.mjs";

export async function installSourceAssets(dest, config, work) {
  if (process.platform === "darwin" && process.arch === "arm64")
    return prepareAssets(dest);
  const [suffix, expected] =
    config.runtimes[process.platform + "-" + process.arch];
  const name = "llama-" + config.llama + "-bin-" + suffix;
  const file = path.join(work, name);
  const url =
    "https://github.com/ggml-org/llama.cpp/releases/download/" +
    config.llama +
    "/" +
    name;
  const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
  if (!response.ok)
    throw Error("Runtime download failed: HTTP " + response.status);
  await pipeline(response.body, createWriteStream(file, { flags: "wx" }));
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== expected)
    throw Error("Incorrect runtime checksum");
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
  const provenance = { runtime: { url, sha256: expected } };
  const bundle = config.tor?.bundles?.[process.platform + "-" + process.arch];
  if (bundle) {
    const [target, sha256] = bundle;
    const torName = `tor-expert-bundle-${target}-${config.tor.version}.tar.gz`;
    const torURL = `https://dist.torproject.org/torbrowser/${config.tor.version}/${torName}`;
    await verifiedDownload(torURL, path.join(work, torName), sha256);
    await fs.mkdir(path.join(dest, "tor"), { recursive: true });
    await unpackTor(path.join(work, torName), path.join(dest, "tor"));
    provenance.tor = { url: torURL, sha256 };
  }
  await fs.writeFile(
    path.join(dest, "provenance.json"),
    JSON.stringify(provenance),
  );
}

async function verifiedDownload(url, file, expected) {
  const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
  if (!response.ok) throw Error("Download failed: HTTP " + response.status);
  await pipeline(response.body, createWriteStream(file, { flags: "wx" }));
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== expected) throw Error("Incorrect Tor checksum");
}
