import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const assetsRoot =
  process.env.CRACKEDCODE_ASSETS_DIR ||
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../native-assets",
  );
export const runtimePath = path.join(
  assetsRoot,
  "runtime/llama-b12992",
  process.platform === "win32" ? "llama-server.exe" : "llama-server",
);
export const browserPath = path.join(
  assetsRoot,
  "browser/chrome-headless-shell-mac-arm64/chrome-headless-shell",
);
export async function assetStatus() {
  const present = async (p) =>
    fs.access(p, fs.constants.X_OK).then(
      () => true,
      () => false,
    );
  return {
    runtime: await present(runtimePath),
    browser: await present(browserPath),
    diffusion: await present(path.join(assetsRoot, "diffusion/sd-cli")),
  };
}
