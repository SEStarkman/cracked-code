import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { binary } from "./source-paths.mjs";

export async function probe(dir, version, scratch) {
  const profile = await fs.mkdtemp(path.join(scratch, "smoke-"));
  // Code - OSS puts its main Unix socket below user-data-dir. A nested update
  // checkout can exceed the OS limit. Keep its test data in the build tree
  // and pass a short, private alias to the editor.
  let shortRoot;
  let editorProfile = profile;
  if (
    process.platform !== "win32" &&
    Buffer.byteLength(path.join(profile, "user/1.14-main.sock")) > 95
  ) {
    shortRoot = await fs.mkdtemp("/tmp/crack-");
    editorProfile = path.join(shortRoot, "p");
    try {
      await fs.symlink(profile, editorProfile);
    } catch (error) {
      await fs.rmdir(shortRoot);
      throw error;
    }
  }
  const workspace = path.join(profile, "workspace");
  await fs.mkdir(workspace);
  const nonce = randomUUID();
  const marker = path.join(
    profile,
    "user/User/globalStorage/starklabs.crackedcode-local/source-probe.json",
  );
  // Portable and development profiles take precedence over the editor CLI.
  // Strip inherited editor state before starting this throwaway instance.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("VSCODE_") &&
        !name.startsWith("CRACKEDCODE_") &&
        name !== "GITHUB_TOKEN" &&
        name !== "ELECTRON_RUN_AS_NODE",
    ),
  );
  const child = spawn(
    binary(dir),
    [
      "--user-data-dir",
      path.join(editorProfile, "user"),
      "--shared-data-dir",
      path.join(editorProfile, "shared"),
      "--extensions-dir",
      path.join(editorProfile, "extensions"),
      "--use-inmemory-secretstorage",
      "--disable-workspace-trust",
      "--disable-gpu",
      "--skip-welcome",
      workspace,
    ],
    {
      env: {
        ...env,
        CRACKEDCODE_QUALIFY_CODING:
          process.env.CRACKEDCODE_QUALIFY_CODING || "0",
        CRACKEDCODE_ISOLATED: "1",
        CRACKEDCODE_SOURCE_PROBE: nonce,
      },
      stdio: "inherit",
    },
  );
  const done = new Promise((resolve) => {
    child.once("close", resolve);
    child.once("error", resolve);
  });
  try {
    const end =
      Date.now() +
      (process.env.CRACKEDCODE_QUALIFY_CODING === "1" ? 1200000 : 180000);
    while (Date.now() < end) {
      const value = await fs
        .readFile(marker, "utf8")
        .then(JSON.parse)
        .catch(() => null);
      if (value?.nonce === nonce) {
        if (value.error || value.version !== version)
          throw Error(value.error || "Incorrect running version");
        console.log(
          "Verified editor, model library and local runtime" +
            (value.coding
              ? " with real GGUF inference"
              : value.hardwareRefusal
                ? " and the low-memory installation refusal"
                : "") +
            ".",
        );
        return;
      }
      if (child.exitCode !== null || child.signalCode || !child.pid)
        throw Error("The test editor exited before activating the agent.");
      await sleep(500);
    }
    throw Error("The fresh-profile editor did not complete its startup check.");
  } finally {
    child.kill();
    await Promise.race([done, sleep(10000, undefined, { ref: false })]);
    if (shortRoot) await fs.rm(shortRoot, { recursive: true, force: true });
  }
}
