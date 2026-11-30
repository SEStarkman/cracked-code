import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { binary } from "./source-paths.mjs";

export async function probe(dir, version, scratch) {
  const profile = await fs.mkdtemp(path.join(scratch, "smoke-"));
  const workspace = path.join(profile, "workspace");
  await fs.mkdir(workspace);
  const nonce = randomUUID();
  const marker = path.join(
    profile,
    "user/User/globalStorage/starklabs.crackedcode-local/source-probe.json",
  );
  const child = spawn(
    binary(dir),
    [
      "--user-data-dir",
      path.join(profile, "user"),
      "--shared-data-dir",
      path.join(profile, "shared"),
      "--extensions-dir",
      path.join(profile, "extensions"),
      "--use-inmemory-secretstorage",
      "--disable-workspace-trust",
      "--disable-gpu",
      "--skip-welcome",
      workspace,
    ],
    {
      env: {
        ...process.env,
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
  }
}
