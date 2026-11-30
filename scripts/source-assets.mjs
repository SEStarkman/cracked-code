import path from "node:path";
import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { prepareAssets } from "./prepare-assets.mjs";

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
  await fs.writeFile(
    path.join(dest, "provenance.json"),
    JSON.stringify({ runtime: { url, sha256: expected } }),
  );
}
