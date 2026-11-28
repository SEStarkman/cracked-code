import fs from "node:fs/promises";
import path from "node:path";
const { version } = JSON.parse(
  await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
);
export const candidateApp = path.resolve(
  `.tmp/candidate-${version}/crackedcode.app`,
);
export function requireQaInput(value, label) {
  if (!value || value.startsWith("--"))
    throw Error(
      `Missing ${label}. Pass an explicit isolated QA fixture/cache path; personal directories are never selected automatically.`,
    );
  return path.resolve(value);
}
