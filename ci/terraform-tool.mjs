import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { sha256 } from "./cloud.mjs";
export async function terraform() {
  const { terraform: t } = JSON.parse(
    await fs.readFile("ci/tools.json", "utf8"),
  );
  const dir = path.resolve(".tmp/tools/terraform-" + t.version);
  await fs.mkdir(dir, { recursive: true });
  const zip = dir + "/terraform.zip";
  const r = await fetch(t.url);
  if (!r.ok) throw Error("Terraform download failed");
  const b = Buffer.from(await r.arrayBuffer());
  if (sha256(b) !== t.sha256) throw Error("Terraform checksum mismatch");
  await fs.writeFile(zip, b);
  execFileSync("unzip", ["-o", "-q", zip, "-d", dir]);
  return dir + "/terraform";
}
