// Local protocol fixtures; actual SDXL/SVD inference is verified separately in native acceptance.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
process.env.CRACKEDCODE_MEDIA_DIR = await fs.mkdtemp(
  path.resolve(".tmp/media-test-"),
);
process.env.CRACKEDCODE_DATA_DIR = process.env.CRACKEDCODE_MEDIA_DIR;
const m = await import("../server/media.mjs");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
let phase = "pending",
  promptId,
  actions = [],
  fail = false;
const nodes = Object.fromEntries(
  [
    "CheckpointLoaderSimple",
    "CLIPTextEncode",
    "EmptyLatentImage",
    "KSampler",
    "VAEDecode",
    "SaveImage",
    "ImageOnlyCheckpointLoader",
    "SVD_img2vid_Conditioning",
    "VideoLinearCFGGuidance",
    "LoadImage",
    "CreateVideo",
    "SaveVideo",
  ].map((k) => [
    k,
    { input: { required: { ckpt_name: [["local.safetensors"]] } } },
  ]),
);
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const b of req) raw += b;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader("Content-Type", "application/json");
  const u = new URL(req.url, "http://localhost");
  if (u.pathname === "/system_stats")
    return res.end(
      JSON.stringify({
        system: { comfyui_version: "0.20.1" },
        devices: [{ vram_total: 32 * 1024 ** 3, vram_free: 32 * 1024 ** 3 }],
      }),
    );
  if (u.pathname === "/object_info") return res.end(JSON.stringify(nodes));
  if (u.pathname === "/prompt") {
    if (fail) {
      res.writeHead(400);
      return res.end(
        JSON.stringify({ error: { message: "Invalid checkpoint" } }),
      );
    }
    promptId = body.prompt_id || "runtime-" + Date.now();
    return res.end(JSON.stringify({ prompt_id: promptId }));
  }
  if (u.pathname.startsWith("/history/"))
    return res.end(
      JSON.stringify(
        phase === "done"
          ? {
              [promptId]: {
                status: { completed: true },
                outputs: {
                  7: {
                    images: [
                      {
                        filename: "out.png",
                        subfolder: "crackedcode",
                        type: "output",
                      },
                    ],
                  },
                },
              },
            }
          : phase === "cancelled"
            ? {
                [promptId]: {
                  status: {
                    completed: false,
                    messages: [["execution_interrupted", {}]],
                  },
                },
              }
            : {},
      ),
    );
  if (u.pathname === "/queue") {
    if (req.method === "POST") {
      actions.push({ route: "queue", body });
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        queue_running: phase === "running" ? [[0, promptId]] : [],
        queue_pending:
          phase === "pending"
            ? [
                [0, promptId],
                [1, "unrelated-prompt"],
              ]
            : [[1, "unrelated-prompt"]],
      }),
    );
  }
  if (u.pathname === "/interrupt") {
    actions.push({ route: "interrupt", body });
    phase = "cancelled";
    return res.end();
  }
  if (u.pathname === "/view") {
    res.setHeader("Content-Type", "image/png");
    return res.end(png);
  }
  res.writeHead(404);
  res.end("{}");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const endpoint = "http://127.0.0.1:" + server.address().port;
test.after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await fs.rm(process.env.CRACKEDCODE_MEDIA_DIR, {
    recursive: true,
    force: true,
  });
});
const input = {
  kind: "image",
  model: "local.safetensors",
  prompt: "a lighthouse",
  negative: "",
  width: 512,
  height: 512,
  seed: 42,
  steps: 8,
};
test("local endpoint validation rejects remote servers, credentials, paths and redirect-style endpoints", () => {
  assert.equal(m.localMediaEndpoint(endpoint), endpoint);
  for (const u of [
    "https://example.com",
    "http://127.0.0.1.evil.test:8000",
    "http://user:password@localhost:8000",
    "http://127.0.0.1:8000/redirect",
    "http://127.0.0.1:8000/?next=https://example.com",
  ])
    assert.throws(() => m.localMediaEndpoint(u));
});
test("fixed generation graphs bound memory dimensions and never accept arbitrary executable nodes", () => {
  const g = m.mediaGraph(input, "job");
  assert.equal(g["7"].class_type, "SaveImage");
  assert.equal(g["5"].inputs.seed, 42);
  for (const v of [
    { ...input, width: 4000 },
    { ...input, seed: -1 },
    { ...input, steps: 99 },
    { ...input, prompt: "" },
  ])
    assert.throws(() => m.mediaGraph(v, "job"));
  const video = m.mediaGraph(
    { ...input, kind: "video", runtimeImage: "source.png", frames: 14, fps: 6 },
    "job",
  );
  assert.equal(video["8"].class_type, "SaveVideo");
  assert.equal(video["3"].inputs.video_frames, 14);
  assert.throws(() =>
    m.mediaGraph({ ...input, kind: "video", frames: 500 }, "job"),
  );
});
test("queue, completion, durable output and restart work without the runtime", async () => {
  await m.mediaSettings(endpoint);
  const s = await m.mediaStatus(true);
  assert.ok(s.image && s.video);
  const j = await m.mediaGenerate(input);
  assert.equal(j.status, "queued");
  phase = "running";
  assert.equal((await m.mediaList()).jobs[0].status, "running");
  phase = "done";
  const done = (await m.mediaList()).jobs.find((x) => x.id === j.id);
  assert.equal(done.status, "complete");
  assert.equal(done.outputs.length, 1);
  assert.match(
    (await m.mediaPreview(done.outputs[0].id)).dataUrl,
    /^data:image\/png;base64,/,
  );
  const restored = await import("../server/media.mjs?restart");
  assert.equal(
    (await restored.mediaList()).jobs.find((x) => x.id === j.id).outputs[0].id,
    done.outputs[0].id,
  );
  await assert.rejects(m.mediaAsset("../private"), /Invalid media ID/);
});
test("runtime validation errors fail visibly and do not masquerade as a queued generation", async () => {
  fail = true;
  await assert.rejects(m.mediaGenerate(input), /Invalid checkpoint/);
  fail = false;
  assert.ok(
    (await m.mediaList()).jobs.some(
      (j) => j.status === "failed" && j.error === "Invalid checkpoint",
    ),
  );
});
test("cancellation targets only this prompt and never sends a global interrupt", async () => {
  phase = "pending";
  const j = await m.mediaGenerate(input);
  phase = "running";
  await m.mediaCancel(j.id);
  const action = actions.find((a) => a.route === "interrupt");
  assert.equal(action.body.prompt_id, j.promptId);
  assert.ok(!actions.some((a) => a.body.clear));
  assert.equal(
    (await m.mediaList()).jobs.find((x) => x.id === j.id).status,
    "cancelled",
  );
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
