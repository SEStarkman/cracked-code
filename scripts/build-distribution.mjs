import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
const { version } = JSON.parse(await fs.readFile("package.json", "utf8"));
const r = spawnSync("npm", ["run", "workbench:build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    CRACKEDCODE_DISTRIBUTION: "1",
    CRACKEDCODE_WORKBENCH_OUTPUT: ".tmp/candidate-" + version,
  },
});
process.exit(r.status ?? 1);
