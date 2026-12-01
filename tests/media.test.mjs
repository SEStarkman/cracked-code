// Local protocol fixtures for media history and assets.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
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
let phase = "pending",
  promptId,
  actions = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const b of req) raw += b;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader("Content-Type", "application/json");
  const u = new URL(req.url, "http://localhost");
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
// New generations are native; these jobs come from older ComfyUI versions.
async function legacyJob() {
  const id = crypto.randomUUID();
  promptId = "runtime-" + id;
  const job = {
    id,
    kind: "image",
    model: "local.safetensors",
    prompt: "a lighthouse",
    endpoint,
    runtimeVersion: "0.20.1",
    createdAt: Date.now(),
    status: "queued",
    outputs: [],
    promptId,
  };
  const dir = path.join(process.env.CRACKEDCODE_MEDIA_DIR, "jobs");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, id + ".json"), JSON.stringify(job));
  return job;
}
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
test("legacy jobs complete, keep their output and survive a restart", async () => {
  const j = await legacyJob();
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
test("cancellation targets only this prompt and never sends a global interrupt", async () => {
  phase = "pending";
  const j = await legacyJob();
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
