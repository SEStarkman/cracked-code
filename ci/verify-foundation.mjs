import { request, get } from "./cloud.mjs";
const bucket = "starklabs-crackedcode-terraform-state";
const info = await (
  await request("https://storage.googleapis.com/storage/v1/b/" + bucket)
).json();
if (
  info.iamConfiguration?.publicAccessPrevention !== "enforced" ||
  !info.iamConfiguration?.uniformBucketLevelAccess?.enabled ||
  !info.versioning?.enabled
)
  throw Error("Terraform state bucket privacy/versioning does not match");
const state = JSON.parse(await get(bucket, "terraform/prod/default.tfstate"));
if (
  state.outputs?.hosting_site?.value !== "starklabs-crackedcode" ||
  state.outputs?.artifact_bucket?.value !==
    "starklabs-crackedcode-release-artifacts"
)
  throw Error("CI cannot read the expected foundation outputs");
console.log(
  "Federated CI identity verified: private versioned state and expected app foundation",
);
