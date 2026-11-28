import fs from "node:fs/promises";
export async function loadQualificationState(file, { root, app, resume }) {
  if (!resume)
    return { root, app, steps: {}, startedAt: new Date().toISOString() };
  const prior = JSON.parse(await fs.readFile(file, "utf8"));
  if (prior.app !== app || prior.root !== root)
    throw Error("Cannot resume a different qualification candidate");
  return prior;
}
