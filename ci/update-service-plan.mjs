import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { get, put, sha256 } from "./cloud.mjs";
import { bucket } from "./native-release.mjs";
import { terraform } from "./terraform-tool.mjs";
const releaseConfig = JSON.parse(
  await fs.readFile("ci/release-config.json", "utf8"),
);
if (!releaseConfig.updates.enabled) {
  console.log(
    "Update service disabled pending authorized infrastructure bootstrap and native upgrade qualification",
  );
  process.exit(0);
}
const action = process.argv[2],
  sha = process.env.SOURCE_COMMIT;
if (
  !["plan", "apply"].includes(action) ||
  !/^[a-f0-9]{40}$/.test(sha || "") ||
  !process.env.GCE_METADATA_HOST
)
  throw Error("Concourse action/source required");
if (!process.env.TF_VAR_project_id || !process.env.TF_VAR_ci_service_account)
  throw Error(
    "Supply explicit Terraform project and CI principal variables before enabling deployment",
  );
await fs.access("terraform/updates/backend.hcl").catch(() => {
  throw Error(
    "Provide ignored terraform/updates/backend.hcl for the intended state bucket",
  );
});
const tf = await terraform(),
  dir = path.resolve(".tmp/update-plan");
await fs.mkdir(dir, { recursive: true });
const env = {
    ...process.env,
    TF_DATA_DIR: path.resolve(".tmp/update-terraform"),
  },
  args = ["-chdir=terraform/updates"];
const configHash = sha256(
  Buffer.concat(
    await Promise.all(
      [
        "terraform/updates/main.tf",
        "terraform/updates/variables.tf",
        "terraform/updates/.terraform.lock.hcl",
      ].map((p) => fs.readFile(p)),
    ),
  ),
);
const image = JSON.parse(
  await get(bucket, "update-service/images/" + sha + ".json"),
);
if (image.sourceCommit !== sha) throw Error("Image source mismatch");
execFileSync(
  tf,
  [...args, "init", "-input=false", "-backend-config=backend.hcl"],
  { stdio: "inherit", env },
);
if (action === "plan") {
  const existing = await get(
    bucket,
    "update-service/plans/" + sha + "/receipt.json",
    { optional: true },
  );
  if (existing) {
    console.log(
      "Saved plan exists; publication must use it or choose a new source after state changes.",
    );
    process.exit(0);
  }
  const file = dir + "/tfplan";
  execFileSync(
    tf,
    [
      ...args,
      "plan",
      "-input=false",
      "-var=image=" + image.image,
      "-out=" + file,
    ],
    { stdio: "inherit", env },
  );
  const bytes = await fs.readFile(file);
  await put(bucket, "update-service/plans/" + sha + "/tfplan", bytes);
  await put(
    bucket,
    "update-service/plans/" + sha + "/receipt.json",
    Buffer.from(
      JSON.stringify({
        sourceCommit: sha,
        image: image.image,
        configHash,
        sha256: sha256(bytes),
      }),
    ),
  );
  console.log("Saved exact-source update service plan", sha);
} else {
  const receipt = JSON.parse(
    await get(bucket, "update-service/plans/" + sha + "/receipt.json"),
  );
  if (
    receipt.sourceCommit !== sha ||
    receipt.image !== image.image ||
    receipt.configHash !== configHash
  )
    throw Error("Saved plan source/configuration differs");
  const bytes = await get(bucket, "update-service/plans/" + sha + "/tfplan");
  if (sha256(bytes) !== receipt.sha256)
    throw Error("Saved plan digest differs");
  await fs.writeFile(dir + "/tfplan", bytes);
  execFileSync(tf, [...args, "apply", "-input=false", dir + "/tfplan"], {
    stdio: "inherit",
    env,
  });
  const url = execFileSync(tf, [...args, "output", "-raw", "update_url"], {
    encoding: "utf8",
    env,
  }).trim();
  const health = await fetch(url + "/healthz");
  if (!health.ok) throw Error("Deployed update service health failed");
  await put(
    bucket,
    "update-service/deployments/" + sha + ".json",
    Buffer.from(JSON.stringify({ sourceCommit: sha, image: image.image, url })),
  );
  console.log("Update service deployed:", url);
}
