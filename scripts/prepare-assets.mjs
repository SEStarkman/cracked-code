import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { execFileSync } from "node:child_process";
export async function prepareAssets(destination) {
  const assets = JSON.parse(await fs.readFile("workbench/assets.json", "utf8"));
  const cache = path.resolve(".tmp/distribution-cache");
  await fs.mkdir(cache, { recursive: true });
  for (const [name, asset] of Object.entries(assets)) {
    const archive = path.join(cache, asset.filename);
    try {
      await fs.access(archive);
    } catch {
      const r = await fetch(asset.url, { signal: AbortSignal.timeout(300000) });
      if (!r.ok) throw new Error("Asset download failed");
      const h = await fs.open(archive + ".partial", "w");
      try {
        for await (const b of r.body) await h.write(b);
      } finally {
        await h.close();
      }
      await fs.rename(archive + ".partial", archive);
    }
    const hash = crypto.createHash("sha256");
    for await (const b of createReadStream(archive)) hash.update(b);
    if (hash.digest("hex") !== asset.sha256)
      throw new Error(name + " archive checksum mismatch");
    const output = path.join(destination, name);
    await fs.mkdir(output, { recursive: true });
    if (name === "runtime") {
      execFileSync("tar", ["-xzf", archive, "-C", output]);
      // Keep the server, its libraries, Metal resources and all license files.
      for (const entry of await fs.readdir(path.join(output, "llama-b12603"))) {
        const p = path.join(output, "llama-b12603", entry);
        const stat = await fs.lstat(p);
        if (
          stat.isFile() &&
          stat.mode & 0o111 &&
          !entry.endsWith(".dylib") &&
          entry !== "llama-server"
        )
          await fs.rm(p);
      }
    } else if (name === "tor") {
      await unpackTor(archive, output);
    } else {
      execFileSync("ditto", ["-x", "-k", archive, output]);
      if (name === "diffusion") {
        for (const unused of [
          "sd-server",
          "start-server.sh",
          "start-server.bat",
        ])
          await fs.rm(path.join(output, unused), { force: true });
      }
    }
  }
  await fs.copyFile(
    "workbench/assets.json",
    path.join(destination, "provenance.json"),
  );
}

// Keep tor, its libraries, GeoIP data and licenses; pluggable transports are unused.
export async function unpackTor(archive, output) {
  execFileSync("tar", ["-xzf", archive, "-C", output]);
  await fs.rm(path.join(output, "tor", "pluggable_transports"), {
    recursive: true,
    force: true,
  });
  const executable = process.platform === "win32" ? "tor.exe" : "tor";
  for (const required of [
    ["tor", executable],
    ["data", "geoip"],
    ["data", "geoip6"],
  ])
    await fs.access(path.join(output, ...required)).catch(() => {
      throw new Error("Tor bundle is missing " + required.join("/"));
    });
}
