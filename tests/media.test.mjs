// Local protocol fixtures for media history and assets.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
process.env.CRACKEDCODE_MEDIA_DIR = await fs.mkdtemp(
  path.resolve(".tmp/media-test-"),
);
process.env.CRACKEDCODE_DATA_DIR = process.env.CRACKEDCODE_MEDIA_DIR;
const m = await import("../server/media.mjs");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
test.after(() =>
  fs.rm(process.env.CRACKEDCODE_MEDIA_DIR, { recursive: true, force: true }),
);
async function legacyJob(status, extra = {}) {
  const job = {
    id: crypto.randomUUID(),
    kind: "image",
    prompt: "a lighthouse",
    createdAt: Date.now(),
    status,
    outputs: [],
    ...extra,
  };
  const dir = path.join(process.env.CRACKEDCODE_MEDIA_DIR, "jobs");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, job.id + ".json"), JSON.stringify(job));
  return job;
}
test("older ComfyUI jobs stay listed; unfinished ones show as interrupted", async () => {
  const output = await m.mediaUpload(png.toString("base64"), "out.png");
  const done = await legacyJob("complete", { outputs: [{ id: output.id }] });
  const running = await legacyJob("running");
  const { jobs } = await m.mediaList();
  assert.equal(jobs.find((j) => j.id === running.id).status, "interrupted");
  const kept = jobs.find((j) => j.id === done.id);
  assert.equal(kept.status, "complete");
  assert.match(
    (await m.mediaPreview(kept.outputs[0].id)).dataUrl,
    /^data:image\/png;base64,/,
  );
  await assert.rejects(m.mediaAsset("../private"), /Invalid media ID/);
});
test("uploads reject active content and preserve a valid image independently of generation", async () => {
  await assert.rejects(
    m.mediaUpload(Buffer.from('<svg onload="alert(1)">').toString("base64")),
    /PNG, JPEG or WebP/,
  );
  const a = await m.mediaUpload(png.toString("base64"), "source.png");
  assert.equal(a.label, "source.png");
  assert.ok((await m.mediaList()).inputs.some((i) => i.id === a.id));
});
