// Validation, pixel and request-plumbing fixtures for video controls and region fixes.
// No model inference runs here; real Klein inpainting and LTX retake acceptance are separate.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
await fs.mkdir(path.resolve(".tmp"), { recursive: true });
const root = await fs.mkdtemp(path.resolve(".tmp/region-edit-test-"));
process.env.CRACKEDCODE_MEDIA_DIR = root;
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "state");
process.env.CRACKEDCODE_DIFFUSION_PATH = path.join(root, "missing-engine");
const n = await import("../server/native-media.mjs");
const media = await import("../server/media.mjs");
const { videoOptions, videoChoice } =
  await import("../server/video-profiles.mjs");
const png = await import("../server/png.mjs");
const r = await import("../server/region-edit.mjs");
const plan = (input, hardware = { memoryGB: 256 }) =>
  n.nativeMediaPlan(input, hardware);
const sizes = (o) => o.resolutions.map((s) => `${s.width}x${s.height}`);

test("video options list only resolutions that fit memory beside the coding model", () => {
  const large = videoOptions({ memoryGB: 256 });
  assert.deepEqual(sizes(large), [
    "512x320",
    "768x512",
    "1024x576",
    "1280x704",
    "320x512",
    "512x768",
    "576x1024",
    "704x1280",
  ]);
  assert.deepEqual(large.defaultResolution, { width: 1024, height: 576 });
  assert.equal(large.defaultLength, 8);
  assert.ok(
    large.lengths.every((s) => Number.isInteger(s) && s >= 1 && s <= 60),
  );
  assert.deepEqual(sizes(videoOptions({ memoryGB: 64 })), [
    "512x320",
    "768x512",
    "320x512",
    "512x768",
  ]);
  assert.deepEqual(sizes(videoOptions({ memoryGB: 64, codingMemoryGB: 20 })), [
    "512x320",
    "320x512",
  ]);
  assert.equal(videoOptions({ memoryGB: 64, codingMemoryGB: 32 }), null);
  assert.equal(videoOptions({ memoryGB: 32 }), null);
});

test("chosen video length and resolution override prompt parsing and stay validated", () => {
  const chosen = plan({
    kind: "video",
    prompt: "A 12 second walk in the park",
    video: { seconds: 4, width: 512, height: 768 },
  });
  assert.equal(chosen.duration, 4);
  assert.equal(chosen.frames, 97);
  assert.equal((chosen.frames - 1) % 8, 0);
  assert.deepEqual([chosen.width, chosen.height], [512, 768]);
  // A prompt length beyond the limit is irrelevant once a length is chosen.
  assert.equal(
    plan({
      kind: "video",
      prompt: "a two minute video",
      video: { seconds: 60 },
    }).frames,
    1441,
  );
  assert.equal(
    plan({ kind: "video", prompt: "walk for 6 seconds" }).duration,
    6,
  );
  for (const seconds of [0, 61, 2.5, "8"])
    assert.throws(() => videoChoice({ seconds }), /1 to 60 whole seconds/);
  assert.throws(
    () => videoChoice({ width: 1920, height: 1080 }),
    /supported video resolution/,
  );
  assert.throws(
    () => videoChoice({ width: 512 }),
    /supported video resolution/,
  );
  assert.throws(() => videoChoice([]), /Invalid video settings/);
  assert.throws(
    () =>
      plan(
        { kind: "video", prompt: "walk", video: { width: 1280, height: 704 } },
        { memoryGB: 64 },
      ),
    /requires approximately/,
  );
  assert.throws(
    () => plan({ kind: "image", prompt: "walk", video: { seconds: 4 } }),
    /apply to video/,
  );
});

test("region fix requests validate prompt, mask, media kind and the video time range", () => {
  const image = { mime: "image/png" },
    video = { mime: "video/mp4" },
    mask = "iVBORw0KGgo=";
  assert.deepEqual(
    r.nativeEditRequest({ prompt: " Remove the text ", mask }, image),
    { kind: "image", prompt: "Remove the text", seed: undefined },
  );
  assert.throws(
    () => r.nativeEditRequest({ prompt: "", mask }, image),
    /Describe the fix/,
  );
  assert.throws(
    () => r.nativeEditRequest({ prompt: "x".repeat(1001), mask }, image),
    /Describe the fix/,
  );
  assert.throws(
    () => r.nativeEditRequest({ prompt: "fix", mask: "" }, image),
    /Mark the part/,
  );
  assert.throws(
    () => r.nativeEditRequest({ prompt: "fix", mask: "not base64!" }, image),
    /Mark the part/,
  );
  assert.throws(
    () =>
      r.nativeEditRequest({ prompt: "fix", mask }, { mime: "application/pdf" }),
    /image or video/,
  );
  assert.throws(
    () => r.nativeEditRequest({ prompt: "fix", mask, startSeconds: 1 }, image),
    /no time range/,
  );
  assert.throws(
    () => r.nativeEditRequest({ prompt: "fix", mask, seed: -1 }, image),
    /seed/,
  );
  const v = r.nativeEditRequest(
    { prompt: "fix", mask, startSeconds: 1.23456, endSeconds: 3 },
    video,
  );
  assert.deepEqual([v.kind, v.startSeconds, v.endSeconds], ["video", 1.235, 3]);
  assert.throws(
    () => r.nativeEditRequest({ prompt: "fix", mask }, video),
    /starts and ends/,
  );
  assert.throws(
    () =>
      r.nativeEditRequest(
        { prompt: "fix", mask, startSeconds: 2, endSeconds: 2 },
        video,
      ),
    /starts and ends/,
  );
  assert.throws(
    () =>
      r.nativeEditRequest(
        { prompt: "fix", mask, startSeconds: -1, endSeconds: 2 },
        video,
      ),
    /starts and ends/,
  );
  assert.throws(
    () =>
      r.nativeEditRequest(
        { prompt: "fix", mask, startSeconds: 0, endSeconds: 5.5 },
        video,
      ),
    /up to 5 seconds/,
  );
});

function filteredPng(width, height, rgba) {
  // Encode with every PNG filter type so the decoder's unfiltering is exercised.
  const stride = width * 4,
    rows = [];
  for (let y = 0; y < height; y++) {
    const filter = y % 5,
      line = rgba.subarray(y * stride, (y + 1) * stride),
      prev = y
        ? rgba.subarray((y - 1) * stride, y * stride)
        : new Uint8Array(stride);
    const out = Buffer.alloc(stride + 1);
    out[0] = filter;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? line[x - 4] : 0,
        b = prev[x],
        c = x >= 4 ? prev[x - 4] : 0;
      const p = a + b - c,
        pa = Math.abs(p - a),
        pb = Math.abs(p - b),
        pc = Math.abs(p - c);
      const predictor = [
        0,
        a,
        b,
        (a + b) >> 1,
        pa <= pb && pa <= pc ? a : pb <= pc ? b : c,
      ][filter];
      out[x + 1] = (line[x] - predictor) & 255;
    }
    rows.push(out);
  }
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(type, 4);
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("the PNG codec round-trips pixels and reads every row filter", () => {
  const rgb = Uint8Array.from({ length: 7 * 5 * 3 }, (_, i) => (i * 37) % 256);
  const back = png.decodePng(png.encodePng(7, 5, rgb));
  assert.deepEqual([back.width, back.height], [7, 5]);
  assert.deepEqual(r.rgbaToRgb(back.data), rgb);
  const grey = png.decodePng(
    png.encodePng(3, 2, Uint8Array.from([0, 255, 9, 10, 11, 12]), 1),
  );
  assert.deepEqual([...grey.data.subarray(4, 8)], [255, 255, 255, 255]);
  const rgba = Uint8Array.from(
    { length: 9 * 10 * 4 },
    (_, i) => (i * 101 + (i >> 3)) % 256,
  );
  assert.deepEqual(png.decodePng(filteredPng(9, 10, rgba)).data, rgba);
  assert.deepEqual(png.pngSize(png.encodePng(7, 5, rgb)), {
    width: 7,
    height: 5,
  });
  assert.throws(() => png.decodePng(Buffer.from("not a png")), /Invalid PNG/);
});

test("marks, crops and composites keep every unmarked pixel from the source", () => {
  const width = 640,
    height = 480,
    rgba = new Uint8Array(width * height * 4);
  for (let y = 300; y < 340; y++)
    for (let x = 100; x < 160; x++)
      rgba.set([255, 255, 255, 255], (y * width + x) * 4);
  const marked = r.maskFromRgba({ width, height, data: rgba });
  assert.deepEqual(marked.bounds, { x0: 100, y0: 300, x1: 160, y1: 340 });
  assert.equal(marked.count, 60 * 40);
  assert.throws(
    () => r.maskFromRgba({ width: 2, height: 1, data: new Uint8Array(8) }),
    /Mark the part/,
  );
  const crop = r.regionCrop(marked.bounds, width, height);
  assert.ok(
    crop.x <= 100 &&
      crop.y <= 300 &&
      crop.x + crop.width >= 160 &&
      crop.y + crop.height >= 340,
  );
  assert.ok(
    crop.x >= 0 &&
      crop.y >= 0 &&
      crop.x + crop.width <= width &&
      crop.y + crop.height <= height,
  );
  assert.ok(
    crop.workWidth % 64 === 0 &&
      crop.workHeight % 64 === 0 &&
      Math.max(crop.workWidth, crop.workHeight) <= 1024,
  );
  assert.ok(
    crop.workWidth > crop.width,
    "small regions are regenerated at a higher working resolution",
  );
  assert.deepEqual(
    r.regionCrop({ x0: 0, y0: 0, x1: 600, y1: 450 }, width, height),
    { x: 0, y: 0, width, height, workWidth: 1024, workHeight: 768 },
  );
  const alpha = r.featherMask(marked.mask, width, height, 4);
  assert.equal(alpha[320 * width + 130], 1);
  assert.equal(alpha[0], 0);
  assert.ok(alpha[320 * width + 162] > 0 && alpha[320 * width + 162] < 1);
  const original = Uint8Array.from(
      { length: width * height * 3 },
      (_, i) => i % 251,
    ),
    generated = new Uint8Array(original.length).fill(7);
  const out = r.compositePixels(original, generated, alpha);
  for (let i = 0; i < alpha.length; i++)
    if (!alpha[i]) assert.equal(out[i * 3], original[i * 3]);
  assert.equal(out[(320 * width + 130) * 3], 7);
  const cropped = r.cropPixels(original, width, 3, {
    x: 2,
    y: 1,
    width: 3,
    height: 2,
  });
  assert.deepEqual(
    [...cropped.subarray(0, 3)],
    [...original.subarray((width + 2) * 3, (width + 2) * 3 + 3)],
  );
  assert.deepEqual(
    r.resizePixels(Uint8Array.from([10, 20, 30, 40]), 2, 2, 1, 2, 2),
    Uint8Array.from([10, 20, 30, 40]),
  );
  assert.equal(
    r
      .resizePixels(new Uint8Array(4).fill(9), 2, 2, 1, 5, 3)
      .every((v) => v === 9),
    true,
  );
});

test("masked image regeneration passes the source, mask and reference as separate engine arguments", () => {
  const p = plan({ kind: "image", prompt: "Remove the text; $(touch x)" });
  const paths = { diffusion: "model", vae: "vae", llm: "encoder" };
  const fix = n.nativeMediaArgs(
    { ...p, editImage: "crop.png", editMask: "crop-mask.png" },
    { id: "klein" },
    paths,
    ["crop.png"],
    "fixed.png",
  );
  assert.equal(fix[fix.indexOf("-i") + 1], "crop.png");
  assert.equal(fix[fix.indexOf("--mask") + 1], "crop-mask.png");
  assert.equal(fix[fix.indexOf("-r") + 1], "crop.png");
  assert.equal(fix[fix.indexOf("-p") + 1], "Remove the text; $(touch x)");
  const plain = n.nativeMediaArgs(p, { id: "klein" }, paths, [], "out.png");
  assert.equal(plain.includes("--mask"), false);
  assert.equal(plain.includes("-i"), false);
});

test("opening media accepts images and MP4/WebM clips and rejects other files", async () => {
  const mp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypisom"),
    Buffer.alloc(16),
  ]);
  assert.equal(
    (await media.mediaOpen(mp4.toString("base64"), "clip.mp4")).mime,
    "video/mp4",
  );
  const webm = Buffer.concat([
    Buffer.from([26, 69, 223, 163]),
    Buffer.alloc(16),
  ]);
  assert.equal(
    (await media.mediaOpen(webm.toString("base64"))).mime,
    "video/webm",
  );
  const image = await media.mediaOpen(
    png.encodePng(2, 2, new Uint8Array(12)).toString("base64"),
    "a\u0001b.png",
  );
  assert.deepEqual(
    [image.mime, image.origin, image.label],
    ["image/png", "opened", "ab.png"],
  );
  await assert.rejects(
    media.mediaOpen(Buffer.from("plain text file").toString("base64")),
    /PNG, JPEG or WebP/,
  );
  await assert.rejects(media.mediaOpen("%%%"), /under 64 MB/);
});

test("region fix requests are checked against the source before any model work", async () => {
  const source = await media.saveAsset(
    png.encodePng(8, 8, new Uint8Array(192)),
    "png",
    "image/png",
    "generated",
  );
  const mask = (w, h, on) =>
    png
      .encodePng(w, h, new Uint8Array(w * h).fill(on ? 255 : 0), 1)
      .toString("base64");
  await assert.rejects(
    n.nativeMediaEdit({
      source: "../x",
      mask: mask(8, 8, true),
      prompt: "fix",
    }),
    /Invalid media ID/,
  );
  await assert.rejects(
    n.nativeMediaEdit({
      source: source.id,
      mask: mask(8, 8, false),
      prompt: "fix",
    }),
    /Mark the part/,
  );
  await assert.rejects(
    n.nativeMediaEdit({
      source: source.id,
      mask: mask(4, 4, true),
      prompt: "fix",
    }),
    /does not match the image size/,
  );
  await assert.rejects(
    n.nativeMediaEdit({ source: source.id, mask: "aGVsbG8=", prompt: "fix" }),
    /not a valid image/,
  );
  // No bundled engine in this fixture: a valid request stops before queuing a job.
  await assert.rejects(
    n.nativeMediaEdit({
      source: source.id,
      mask: mask(8, 8, true),
      prompt: "fix",
    }),
    /media engine|Apple silicon/,
  );
  assert.equal((await n.nativeMediaList()).jobs.length, 0);
});

test("a finished fix can be kept in history or discarded with its output", async () => {
  const jobs = path.join(n.nativeRoot, "jobs");
  await fs.mkdir(jobs, { recursive: true });
  async function fixture(status = "complete") {
    const output = await media.saveAsset(
      Buffer.alloc(200),
      "png",
      "image/png",
      "generated",
    );
    const mask = await media.saveAsset(
      Buffer.alloc(200),
      "png",
      "image/png",
      "edit-mask",
    );
    const job = {
      id: crypto.randomUUID(),
      engine: "native",
      kind: "image",
      status,
      createdAt: Date.now(),
      outputs: [output],
      edit: { source: crypto.randomUUID(), mask: mask.id },
    };
    await fs.writeFile(path.join(jobs, job.id + ".json"), JSON.stringify(job));
    return { job, output, mask };
  }
  const kept = await fixture();
  assert.equal(
    (await n.nativeMediaEditDecision({ id: kept.job.id, keep: true })).edit
      .decision,
    "kept",
  );
  assert.equal((await media.mediaAsset(kept.output.id)).id, kept.output.id);
  const dropped = await fixture();
  assert.deepEqual(
    await n.nativeMediaEditDecision({ id: dropped.job.id, keep: false }),
    { id: dropped.job.id, discarded: true },
  );
  await assert.rejects(media.mediaAsset(dropped.output.id));
  await assert.rejects(media.mediaAsset(dropped.mask.id));
  assert.equal(
    (await n.nativeMediaList()).jobs.some((j) => j.id === dropped.job.id),
    false,
  );
  const running = await fixture("running");
  await assert.rejects(
    n.nativeMediaEditDecision({ id: running.job.id, keep: false }),
    /Wait for the fix/,
  );
  await assert.rejects(
    n.nativeMediaEditDecision({ id: running.job.id, keep: "yes" }),
    /keep or discard/,
  );
  await assert.rejects(
    n.nativeMediaEditDecision({ id: crypto.randomUUID(), keep: true }),
    /Fix not found/,
  );
});

test(
  "video fix windows cover the marked frames, stay inside the clip and end on a pinned frame",
  { skip: !python() && "python3 is unavailable" },
  () => {
    const script = `
import sys, json
sys.path.insert(0, "server/media-worker")
from video_region import plan_window, plan_clip, latent_index, latent_frames, working_size
cases = [(144, 24, 84), (144, 24, 144), (144, 0, 30), (40, 10, 30), (1441, 700, 821), (9, 0, 9)]
out = [plan_window(*c) for c in cases]
errors = []
for args in [(144, 30, 30), (144, 0, 122), (8, 0, 4), (144, 100, 150)]:
    try: plan_window(*args); errors.append(None)
    except ValueError as e: errors.append(str(e))
try: plan_clip(96, 0, 97); errors.append(None)
except ValueError as e: errors.append(str(e))
print(json.dumps({"windows": out, "errors": errors, "clips": [plan_clip(*c) for c in [(96, 0, 96), (48, 3, 48), (97, 0, 97), (144, 24, 84)]], "latent": [latent_index(f) for f in (0, 1, 8, 9, 16, 17)], "frames": [latent_frames(i) for i in (0, 1, 2)], "size": [working_size(1280, 720), working_size(2048, 1152), working_size(512, 320)]}))
`;
    const v = JSON.parse(
      execFileSync(python(), ["-I", "-c", script], {
        cwd: path.resolve("."),
      }).toString(),
    );
    const cases = [
      [144, 24, 84],
      [144, 24, 144],
      [144, 0, 30],
      [40, 10, 30],
      [1441, 700, 821],
      [9, 0, 9],
    ];
    v.windows.forEach(([first, frames, tail], i) => {
      const [total, start, end] = cases[i];
      assert.equal((frames - 1) % 8, 0);
      assert.ok(
        first >= 0 &&
          first <= start &&
          first + frames <= total &&
          first + frames >= end,
        JSON.stringify(cases[i]),
      );
      // With a pinned tail frame, the marked range ends before the window's last latent frame.
      if (tail)
        assert.ok(latentIndex(end - first - 1) < latentIndex(frames - 1));
    });
    assert.deepEqual(v.windows[1].slice(2), [false]);
    assert.ok(v.errors.every(Boolean));
    // A generated 8k-frame clip marked from its start to its end borrows one repeated frame.
    assert.deepEqual(v.clips, [
      [0, 97, false, 1],
      [0, 49, false, 1],
      [0, 97, false, 0],
      [0, 97, true, 0],
    ]);
    assert.deepEqual(v.latent, [0, 1, 1, 2, 2, 3]);
    assert.deepEqual(v.frames, [
      [0, 1],
      [1, 9],
      [9, 17],
    ]);
    assert.deepEqual(v.size, [
      [1024, 576],
      [1024, 576],
      [512, 320],
    ]);
  },
);
function latentIndex(frame) {
  return frame <= 0 ? 0 : Math.floor((frame - 1) / 8) + 1;
}
function python() {
  for (const candidate of ["/usr/bin/python3", "python3"]) {
    try {
      execFileSync(candidate, ["-c", "pass"], { stdio: "ignore" });
      return candidate;
    } catch {}
  }
  return null;
}
