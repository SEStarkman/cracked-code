// Moves the pinned llama.cpp runtime to its newest complete release and
// regenerates the architecture list the Model Library checks, so new model
// families become usable as soon as llama.cpp supports them. Every download
// stays pinned to the SHA-256 digest GitHub publishes for the release asset.
// --mlx regenerates the MLX list from the pinned mlx-lm wheel.
// With --new-architectures it only moves when the newer release adds model
// architectures. Prints `updated=<tag>` or `updated=` for the workflow.
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const repo = "ggml-org/llama.cpp";
const files = {
  source: "workbench/source.json",
  assets: "workbench/assets.json",
  architectures: "server/gguf-architectures.json",
  mlxRuntime: "server/mlx-runtime.json",
  mlxArchitectures: "server/mlx-architectures.json",
  code: ["server/assets.mjs"],
};

async function get(url, json = true) {
  const headers = { "user-agent": "crackedcode-runtime-update" };
  if (process.env.GITHUB_TOKEN && url.startsWith("https://api.github.com/"))
    headers.authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const res = await fetch(url, { headers });
  if (!res.ok) throw Error(`${url}: HTTP ${res.status}`);
  return json ? res.json() : res.text();
}

const readJSON = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const writeJSON = (file, data) =>
  fs.writeFile(file, JSON.stringify(data, null, 2) + "\n");

// Parses `{ LLM_ARCH_X, "name" },` entries from llama.cpp's architecture table.
export function parseArchitectures(text) {
  const table = text.match(/LLM_ARCH_NAMES\s*=\s*\{([\s\S]*?)\n\};/);
  if (!table) throw Error("llama-arch.cpp has no LLM_ARCH_NAMES table");
  const names = [...table[1].matchAll(/\{\s*LLM_ARCH_(\w+)\s*,\s*"([^"]+)"/g)]
    .filter(([, id]) => id !== "CLIP" && id !== "UNKNOWN")
    .map(([, , name]) => name);
  if (names.length < 50)
    throw Error("Unexpectedly few llama.cpp architectures");
  return names;
}

const build = (tag) => Number(tag.slice(1));

// Text MLX models load through mlx-lm, so its model modules are the list.
// Reads the checksum-pinned wheel from server/mlx-runtime.json.
export async function updateMLXArchitectures() {
  const lock = await readJSON(files.mlxRuntime);
  const wheel = lock.packages.find((p) => p.name === "mlx-lm");
  const res = await fetch(wheel.url);
  if (!res.ok) throw Error(`${wheel.url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== wheel.sha256)
    throw Error("mlx-lm wheel does not match its pinned SHA-256");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mlx-lm-"));
  try {
    const file = path.join(dir, wheel.filename);
    await fs.writeFile(file, bytes);
    const names = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" });
    const helpers = new Set(
      "activations base bitlinear_layers cache gated_delta mla pipeline rope_utils ssm switch_layers".split(
        " ",
      ),
    );
    const architectures = [
      ...new Set(
        [...names.matchAll(/^mlx_lm\/models\/([a-z0-9_]+)\.py$/gm)]
          .map((m) => m[1])
          .filter((n) => !n.startsWith("_") && !helpers.has(n)),
      ),
    ].sort();
    if (architectures.length < 20)
      throw Error("Unexpectedly few mlx-lm architectures");
    await writeJSON(files.mlxArchitectures, {
      runtime: "mlx-lm " + wheel.version,
      sourceSHA256: wheel.sha256,
      architectures,
    });
    return architectures;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function updateRuntimes({ newArchitecturesOnly = false } = {}) {
  const source = await readJSON(files.source);
  const assets = await readJSON(files.assets);
  const current = source.llama;
  const releases = await get(
    `https://api.github.com/repos/${repo}/releases?per_page=30`,
  );
  const wanted = (tag) => [
    "llama-" + tag + "-bin-macos-arm64.tar.gz",
    ...Object.values(source.runtimes).map(
      ([suffix]) => "llama-" + tag + "-bin-" + suffix,
    ),
  ];
  // Newest build release (llama.cpp marks them prerelease) whose assets are
  // all uploaded with digests. New architectures land in these first.
  const release = releases
    .filter((r) => /^b\d+$/.test(r.tag_name) && !r.draft)
    .sort((a, b) => build(b.tag_name) - build(a.tag_name))
    .find((r) =>
      wanted(r.tag_name).every((name) =>
        r.assets.some(
          (a) => a.name === name && /^sha256:[a-f0-9]{64}$/.test(a.digest),
        ),
      ),
    );
  if (!release || build(release.tag_name) <= build(current)) return null;
  const tag = release.tag_name;
  const digest = (name) =>
    release.assets.find((a) => a.name === name).digest.slice(7);

  for (const [key, [suffix]] of Object.entries(source.runtimes))
    source.runtimes[key][1] = digest("llama-" + tag + "-bin-" + suffix);
  source.llama = tag;
  const mac = "llama-" + tag + "-bin-macos-arm64.tar.gz";
  assets.runtime = {
    version: tag,
    url: `https://github.com/${repo}/releases/download/${tag}/${mac}`,
    sha256: digest(mac),
    filename: mac,
  };

  const url = `https://raw.githubusercontent.com/${repo}/${tag}/src/llama-arch.cpp`;
  const text = await get(url, false);
  const architectures = {
    runtime: "llama.cpp " + tag,
    source: `https://github.com/${repo}/blob/${tag}/src/llama-arch.cpp`,
    sourceSHA256: crypto.createHash("sha256").update(text).digest("hex"),
    architectures: parseArchitectures(text),
  };
  const known = new Set((await readJSON(files.architectures)).architectures);
  const added = architectures.architectures.filter((a) => !known.has(a));
  if (newArchitecturesOnly && !added.length) return null;

  await writeJSON(files.source, source);
  await writeJSON(files.assets, assets);
  await writeJSON(files.architectures, architectures);
  for (const file of files.code) {
    const code = await fs.readFile(file, "utf8");
    if (!code.includes("llama-" + current))
      throw Error(`${file} does not reference llama-${current}`);
    await fs.writeFile(
      file,
      code.replaceAll("llama-" + current, "llama-" + tag),
    );
  }
  return { from: current, to: tag, added };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes("--mlx")) await updateMLXArchitectures();
  const result = await updateRuntimes({
    newArchitecturesOnly: process.argv.includes("--new-architectures"),
  });
  console.log("updated=" + (result?.to || ""));
  if (result)
    console.error(
      `llama.cpp ${result.from} -> ${result.to}; new architectures: ${result.added.join(", ") || "none"}`,
    );
}
