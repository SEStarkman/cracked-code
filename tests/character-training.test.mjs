// State/metadata/protocol checks. Real optimizer, adapter and video acceptance runs are separate.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
await fs.mkdir(path.resolve(".tmp"), { recursive: true });
const root = await fs.mkdtemp(path.resolve(".tmp/character-test-"));
process.env.CRACKEDCODE_MEDIA_DIR = root;
process.env.CRACKEDCODE_DATA_DIR = root + "/state";
const n = await import("../server/native-media.mjs"),
  t = await import("../server/character-training.mjs");
const plan = (input) => n.nativeMediaPlan(input, { memoryGB: 256 });
test("long videos retain one continuous timeline with bounded carry windows, including no-cut requests", () => {
  for (const seconds of [6, 7, 10, 12, 15, 20, 30, 60]) {
    const p = plan({
      kind: "video",
      prompt: `The person walks continuously in a garden for ${seconds} seconds`,
    });
    assert.equal(p.duration, seconds);
    assert.equal(p.frames, seconds * 24 + 1);
    assert.deepEqual(p.shots, []);
    assert.equal(p.continuity.mode, "latent-carry");
    assert.equal(p.continuity.carryFrames, 25);
    assert.equal(p.continuity.windows, Math.ceil(seconds / 4));
  }
  assert.equal(
    plan({ kind: "video", prompt: "a twelve second video" }).duration,
    12,
  );
  assert.equal(
    plan({ kind: "video", prompt: "one minute with no cuts" }).duration,
    60,
  );
  assert.throws(
    () => plan({ kind: "video", prompt: "a 61 second video" }),
    /60 whole seconds/,
  );
  assert.throws(
    () => plan({ kind: "video", prompt: "a -5 second video" }),
    /60 whole seconds/,
  );
  assert.throws(
    () => plan({ kind: "video", prompt: "a two minute video" }),
    /60 whole seconds/,
  );
  assert.throws(
    () => plan({ kind: "image", prompt: "<lora:../../unknown:1>" }),
    /saved character/,
  );
});
test("video quality respects hardware and resident coding-model budgets without changing the coding model", async () => {
  const { videoProfile } = await import("../server/video-profiles.mjs");
  assert.equal(
    videoProfile({}, { memoryGB: 64, codingMemoryGB: 8 }).id,
    "balanced",
  );
  assert.equal(
    videoProfile({}, { memoryGB: 96, codingMemoryGB: 40 }).id,
    "balanced",
  );
  assert.equal(
    videoProfile({}, { memoryGB: 128, codingMemoryGB: 8 }).id,
    "detailed",
  );
  assert.equal(
    videoProfile({ quality: "high" }, { memoryGB: 128, codingMemoryGB: 8 }).id,
    "hd",
  );
  assert.equal(
    videoProfile({ quality: "preview", portrait: true }, { memoryGB: 64 })
      .height,
    512,
  );
  assert.throws(
    () => videoProfile({ width: 1280, height: 704 }, { memoryGB: 64 }),
    /requires approximately/,
  );
  assert.throws(
    () => videoProfile({}, { memoryGB: 64, codingMemoryGB: 32 }),
    /loaded coding model/,
  );
  assert.throws(
    () => videoProfile({ quality: "invalid" }, { memoryGB: 256 }),
    /Choose/,
  );
  assert.throws(
    () => videoProfile({ width: 1920, height: 1088 }, { memoryGB: 256 }),
    /supported video resolution/,
  );
});
test("saved reference characters are not misrepresented as learned weights; trained weights must match their recorded digest", async () => {
  assert.equal(
    await t.trainedCharacterAdapter({ name: "Reference only", references: [] }),
    null,
  );
  await assert.rejects(
    t.trainedCharacterAdapter({
      training: { status: "trained", adapterName: "../../outside" },
    }),
    /Invalid/,
  );
  const name = crypto.randomUUID() + "_" + crypto.randomUUID(),
    dir = path.join(root, "native/training/adapters");
  await fs.mkdir(dir, { recursive: true });
  const bytes = Buffer.from("isolated checksum fixture");
  await fs.writeFile(path.join(dir, name + ".safetensors"), bytes);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const character = {
    training: {
      status: "trained",
      adapterName: name,
      sha256,
      tensors: 40,
      trigger: "cctest",
    },
  };
  await assert.rejects(
    t.trainedCharacterAdapter(character),
    /matching character base model/,
  );
  await fs.appendFile(path.join(dir, name + ".safetensors"), "tampered");
  await assert.rejects(t.trainedCharacterAdapter(character), /verification/);
});
test("incomplete model/runtime setup cannot train; unknown job and character paths cannot escape managed state", async () => {
  assert.equal((await t.characterTrainingStatus()).ready, false);
  await assert.rejects(
    t.characterTrainingStart({ name: "Missing tools", face: [], body: [] }),
    /tools first/,
  );
  await assert.rejects(t.characterTrainingPause("../../elsewhere"), /Invalid/);
  await assert.rejects(
    t.characterTrainingResume("../../elsewhere"),
    /tools first|Invalid|memory/,
  );
});
test("every managed runtime/model artifact has a pinned immutable checksum and safe relative filename", () => {
  const all = [
    t.trainingRuntime.python,
    ...t.trainingRuntime.packages,
    ...t.trainingModels.flatMap((p) => p.files),
  ];
  for (const a of all) {
    assert.match(a.url, /^https:\/\//);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isSafeInteger(a.size) && a.size > 0);
    assert.ok(
      !path.isAbsolute(a.filename) && !a.filename.split("/").includes(".."),
    );
  }
  for (const p of t.trainingModels) {
    assert.match(p.revision, /^[a-f0-9]{40}$/);
    assert.ok(p.files.every((a) => a.url.includes(p.revision)));
  }
});

test("training progress survives interleaved stderr bars and fragmented stdout JSON", async () => {
  const { trainingEventReader } = await import("../server/training-events.mjs"),
    seen = [],
    feed = trainingEventReader((e) => seen.push(e));
  feed("stderr", "\r 10%|bar| 50/500");
  feed("stdout", "CRACKEDCODE_EV");
  feed("stderr", " console status without newline");
  feed("stdout", 'ENT {"stage":"Training","step":50');
  feed("stderr", "\r 51/500");
  feed("stdout", '}\nCRACKEDCODE_EVENT {"paused":true,"step":51}\n');
  assert.deepEqual(seen, [
    { stage: "Training", step: 50 },
    { paused: true, step: 51 },
  ]);
  feed("stdout", "CRACKEDCODE_EVENT broken\nCRACKEDCODE_EVENT null\n");
  assert.equal(seen.length, 2);
});

test("the bundled MLX video source matches its inspected upstream manifest", async () => {
  const { verifyVideoVendor } = await import("../scripts/verify-vendor.mjs");
  const p = await verifyVideoVendor();
  assert.equal(p.revision, "5f3447d663a2ce2a0c033e322f019ce4bd1b83a1");
  assert.ok(p.files > 100);
});

test("pausing owned media setup cannot kill a separate generation process", async () => {
  const controller = new AbortController(),
    setupOwner = { child: null },
    generationOwner = { child: null };
  const setup = t.runMediaProcess(
    process.execPath,
    ["-e", "setInterval(()=>{},1000)"],
    { signal: controller.signal, onChild: (c) => (setupOwner.child = c) },
  );
  const result = setup.then(
    () => ({ finished: true }),
    () => ({ cancelled: true }),
  );
  const generation = t.runMediaProcess(
    process.execPath,
    [
      "-e",
      "setTimeout(()=>process.stdout.write('CRACKEDCODE_EVENT {\"generated\":true}\\n'),150)",
    ],
    { onChild: (c) => (generationOwner.child = c) },
  );
  assert.notEqual(setupOwner.child.pid, generationOwner.child.pid);
  controller.abort();
  assert.equal((await result).cancelled, true);
  assert.equal((await generation).generated, true);
  const aborted = new AbortController();
  aborted.abort();
  let spawned = false;
  await assert.rejects(
    t.runMediaProcess(process.execPath, ["-e", "process.exit(0)"], {
      signal: aborted.signal,
      onChild: () => (spawned = true),
    }),
  );
  assert.equal(spawned, false);
});
