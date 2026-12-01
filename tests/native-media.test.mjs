// Protocol/process fixtures. Real model inference is verified separately.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
await fs.mkdir(path.resolve(".tmp"), { recursive: true });
const root = await fs.mkdtemp(path.resolve(".tmp/native-media-test-"));
process.env.CRACKEDCODE_MEDIA_DIR = root;
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "state");
process.env.CRACKEDCODE_DIFFUSION_PATH = path.join(root, "fixture-runtime");
const m = await import("../server/native-media.mjs");
const plan = (input) => m.nativeMediaPlan(input, { memoryGB: 256 });
const media = await import("../server/media.mjs");
const { state } = await import("../server/state.mjs");
const reference = crypto.randomUUID();
test("the library can read media status before the first download", async () => {
  await assert.rejects(fs.access(m.nativeRoot), { code: "ENOENT" });
  const status = await m.nativeMediaStatus();
  assert.ok(status.packs.length > 0);
  assert.ok(status.packs.every((pack) => !pack.filesInstalled));
});
test("native routing chooses complete packs and automatic bounded defaults", () => {
  const image = plan({
    kind: "image",
    prompt: "The same person, in a vertical portrait",
    references: [reference],
  });
  assert.equal(image.model, "klein");
  assert.equal(image.steps, 4);
  assert.ok(image.height > image.width);
  assert.deepEqual(image.references, [reference]);
  const video = plan({
    kind: "video",
    prompt: "A wide landscape video, 5 seconds long",
  });
  assert.equal(video.model, "ltx");
  assert.equal(video.frames, 121);
  assert.ok(video.width > video.height);
  assert.throws(
    () =>
      plan({
        kind: "video",
        prompt: "walk",
        advanced: { frames: 10 },
      }),
    /8n/,
  );
  assert.throws(
    () =>
      plan({
        kind: "image",
        prompt: "walk",
        advanced: { width: 767 },
      }),
    /multiples/,
  );
  assert.throws(
    () =>
      plan({
        kind: "image",
        prompt: "walk",
        references: ["../../outside"],
      }),
    /Invalid media ID/,
  );
  assert.throws(
    () =>
      plan({
        kind: "image",
        prompt: "walk",
        references: Array(5).fill(reference),
      }),
    /four/,
  );
});
test("references are real native inputs and prompts remain one process argument", () => {
  const prompt = "Keep this face; $(touch unsafe) --model other";
  const p = plan({
    kind: "image",
    prompt,
    references: [reference],
  });
  const args = m.nativeMediaArgs(
    p,
    { id: "klein" },
    { diffusion: "managed-model", vae: "managed-vae", llm: "managed-encoder" },
    ["ref1.png", "ref2.png"],
    "output.png",
  );
  assert.equal(args[args.indexOf("-p") + 1], prompt);
  assert.equal(args.filter((a) => a === "-r").length, 2);
  assert.equal(args[args.indexOf("--llm") + 1], "managed-encoder");
  assert.equal(args.filter((a) => a === "--model").length, 0);
  const v = m.nativeMediaArgs(
    { ...p, kind: "video", frames: 33, fps: 16 },
    { id: "wan" },
    {
      diffusion: "managed-video",
      vae: "managed-vae",
      t5xxl: "managed-encoder",
    },
    ["composed-first-frame.png"],
    "output.webm",
  );
  assert.equal(v[v.indexOf("-i") + 1], "composed-first-frame.png");
  assert.equal(v[v.indexOf("-M") + 1], "vid_gen");
});
test("offline downloads fail before touching the network", async () => {
  state.offline = true;
  await assert.rejects(m.nativeMediaInstall("klein"), /offline/);
  state.offline = false;
  await assert.rejects(m.nativeMediaInstall("unknown"), /Unknown/);
});
test("characters keep validated local image references and survive reads", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const a = await media.mediaUpload(png.toString("base64"), "reference.png");
  const c = await m.nativeMediaCharacter({
    name: "Test character",
    references: [a.id],
  });
  assert.deepEqual(
    (await m.nativeMediaList()).characters.find((x) => x.id === c.id)
      .references,
    [a.id],
  );
  await assert.rejects(
    m.nativeMediaCharacter({ name: "Broken", references: ["../outside"] }),
    /Invalid media ID/,
  );
  await assert.rejects(
    m.nativeMediaCharacter({ name: "Empty", references: [] }),
    /references/,
  );
});
test(
  "native process completion, exclusive generation and targeted cancellation",
  {
    skip:
      process.platform !== "darwin" ||
      process.arch !== "arm64" ||
      Number(os.release().split(".")[0]) < 25,
  },
  async () => {
    const oldMemory = os.totalmem;
    os.totalmem = () => 128 * 1024 ** 3;
    const p = m.nativeCatalog[0],
      oldFiles = p.files;
    try {
      p.files = ["diffusion", "vae", "llm"].map((role) => ({
        role,
        filename: role + ".bin",
        size: 16,
        sha256: "a".repeat(64),
      }));
      for (const a of p.files) {
        const f = path.join(root, "native/models/klein", a.filename);
        await fs.mkdir(path.dirname(f), { recursive: true });
        await fs.writeFile(f, Buffer.alloc(16));
        const s = await fs.stat(f);
        await fs.writeFile(
          f + ".verified.json",
          JSON.stringify({ sha256: a.sha256, mtime: s.mtimeMs }),
        );
      }
      await fs.writeFile(
        process.env.CRACKEDCODE_DIFFUSION_PATH,
        `#!${process.execPath}\nimport fs from 'node:fs';const args=process.argv.slice(2);const out=args[args.indexOf('-o')+1];const prompt=args[args.indexOf('-p')+1];setTimeout(()=>{fs.writeFileSync(out,Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'),Buffer.alloc(160)]))},prompt==='slow'?1500:10);\n`,
        { mode: 0o755 },
      );
      const job = await m.nativeMediaGenerate({
        kind: "image",
        prompt: "slow",
      });
      await assert.rejects(
        m.nativeMediaGenerate({ kind: "image", prompt: "second" }),
        /Another crackedcode window/,
      );
      await m.nativeMediaCancel(job.id);
      async function wait(id) {
        for (let i = 0; i < 100; i++) {
          const j = (await m.nativeMediaList()).jobs.find((j) => j.id === id);
          if (!["queued", "running"].includes(j.status)) return j;
          await new Promise((r) => setTimeout(r, 30));
        }
        throw Error("Fixture timed out");
      }
      assert.equal((await wait(job.id)).status, "cancelled");
      await new Promise((r) => setTimeout(r, 50));
      const next = await m.nativeMediaGenerate({
        kind: "image",
        prompt: "complete",
      });
      const done = await wait(next.id);
      assert.equal(done.status, "complete");
      assert.equal(done.outputs[0].mime, "image/png");
      assert.ok(
        (await media.mediaPreview(done.outputs[0].id)).dataUrl.startsWith(
          "data:image/png",
        ),
      );
    } finally {
      p.files = oldFiles;
      os.totalmem = oldMemory;
      m.stopNativeMedia();
    }
  },
);

test("native progress uses sampler timing, not tensor-loading counts", () => {
  assert.equal(m.nativeMediaProgress("|####| 20/825 - 2.4GB/s", 20), null);
  assert.deepEqual(
    m.nativeMediaProgress("\r|=> | 1/30 - 2.84s/it - ETA 01:22\u001b[K", 30),
    { step: 1, total: 30, eta: "01:22" },
  );
  assert.equal(
    m.nativeMediaProgress("|=> | 1/30 - 2.84s/it - ETA 01:22", 4),
    null,
  );
});

test("native completion without an ETA advances from denoising into decoding", () => {
  // Captured native CLI completion format; the earlier reader stayed at 29/30.
  assert.deepEqual(
    m.nativeMediaProgress(
      "\r  |==================================================| 30/30 -   2.40s/it\u001b[K",
      30,
    ),
    { step: 30, total: 30, eta: "00:00" },
  );
  assert.equal(
    m.nativeMediaProgress("|################| 30/149 - 2.9GB/s", 30),
    null,
  );
  assert.equal(
    m.nativeMediaProgress("|================| 12/30 - 2.4s/it", 30),
    null,
  );
});

test("Qwen uses its own image preset for generation and video first frames", () => {
  for (const kind of ["image", "video"]) {
    const p = plan({
      kind,
      imageModel: "qwen-image-21",
      prompt: "A red balloon",
    });
    const args = m.nativeMediaArgs(
      p,
      { id: p.imageModel },
      {
        diffusion: "qwen-model",
        llm: "qwen-encoder",
        vae: "qwen-vae",
      },
      ["reference.png"],
      "output.png",
    );
    assert.equal(p.model, kind === "image" ? "qwen-image-21" : "ltx");
    assert.equal(args[args.indexOf("--llm") + 1], "qwen-encoder");
    assert.equal(args[args.indexOf("--backend") + 1], "te=cpu");
    assert.equal(args[args.indexOf("--steps") + 1], "30");
    assert.equal(args[args.indexOf("--cfg-scale") + 1], "6.0");
    assert.equal(args[args.indexOf("-r") + 1], "reference.png");
    assert.ok(!args.includes("vid_gen"));
  }
});
