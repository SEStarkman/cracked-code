import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { get, put, request, sha256 } from "./cloud.mjs";
import { bucket } from "./native-release.mjs";
const releaseConfig = JSON.parse(
  await fs.readFile("ci/release-config.json", "utf8"),
);
if (!releaseConfig.updates.enabled) {
  console.log(
    "Update service disabled pending authorized infrastructure bootstrap and native upgrade qualification",
  );
  process.exit(0);
}
const sha = process.env.SOURCE_COMMIT;
if (!/^[a-f0-9]{40}$/.test(sha || "") || !process.env.GCE_METADATA_HOST)
  throw Error("Concourse source and identity required");
const imageObject = "update-service/images/" + sha + ".json";
if (await get(bucket, imageObject, { optional: true })) {
  console.log("Reusing verified update-service image", sha);
  process.exit(0);
}
await fs.mkdir(".tmp/update-service", { recursive: true });
const tar = ".tmp/update-service/source.tar.gz";
execFileSync("tar", [
  "--sort=name",
  "--mtime=@0",
  "--owner=0",
  "--group=0",
  "--numeric-owner",
  "-czf",
  tar,
  "updates/Dockerfile",
  "updates/main.mjs",
  "updates/protocol.mjs",
]);
const bytes = await fs.readFile(tar),
  object = "update-service/source/" + sha + ".tar.gz";
await put(bucket, object, bytes);
const project = "starklabs-crackedcode",
  api = "https://cloudbuild.googleapis.com/v1/projects/" + project + "/builds",
  tag = "us-central1-docker.pkg.dev/" + project + "/crackedcode/updates:" + sha;
const checkpoint = "update-service/builds/" + sha + ".json";
let chosen = await get(bucket, checkpoint, { optional: true });
if (!chosen) {
  const operation = await (
    await request(api, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: { storageSource: { bucket, object } },
        serviceAccount:
          "projects/" +
          project +
          "/serviceAccounts/crackedcode-update-build@" +
          project +
          ".iam.gserviceaccount.com",
        options: { logging: "CLOUD_LOGGING_ONLY" },
        tags: ["crackedcode-updates", sha],
        steps: [
          {
            name: "gcr.io/cloud-builders/docker",
            args: ["build", "-f", "updates/Dockerfile", "-t", tag, "."],
          },
          {
            name: "gcr.io/cloud-builders/docker",
            args: [
              "run",
              "--rm",
              "--entrypoint",
              "node",
              tag,
              "--input-type=module",
              "-e",
              "import{compare}from'./updates/protocol.mjs';if(compare('0.13.10','0.13.9')!==1)throw Error('Container protocol check failed');",
            ],
          },
        ],
        images: [tag],
        timeout: "1200s",
      }),
    })
  ).json();
  chosen = Buffer.from(
    JSON.stringify({
      sourceCommit: sha,
      sourceSha256: sha256(bytes),
      id: operation.metadata.build.id,
    }),
  );
  await put(bucket, checkpoint, chosen);
}
const selected = JSON.parse(chosen);
if (selected.sourceCommit !== sha || selected.sourceSha256 !== sha256(bytes))
  throw Error("Build checkpoint source mismatch");
for (let i = 0; i < 240; i++) {
  const build = await (await request(api + "/" + selected.id)).json();
  if (build.status === "SUCCESS") {
    const built = build.results.images.find((x) => x.name === tag);
    if (!/^sha256:[a-f0-9]{64}$/.test(built?.digest || ""))
      throw Error("Build produced no immutable image");
    const record = {
      sourceCommit: sha,
      buildId: build.id,
      image: tag.split(":")[0] + "@" + built.digest,
    };
    await put(bucket, imageObject, Buffer.from(JSON.stringify(record)));
    console.log("Verified update image", record.image);
    process.exit(0);
  }
  if (!["QUEUED", "WORKING", "PENDING"].includes(build.status))
    throw Error(
      "Update image build " + build.status + "; inspect build " + build.id,
    );
  if (i % 12 === 0) console.log("Cloud Build", build.id, build.status);
  await new Promise((r) => setTimeout(r, 5000));
}
throw Error("Cloud Build still pending; retry resumes the recorded build");
