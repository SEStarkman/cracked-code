import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { assessHardware, GiB } from "../server/hardware.mjs";
import { verifiedDownload } from "../server/downloads.mjs";
const machine = {
  platform: "darwin",
  arch: "arm64",
  osMajor: 23,
  memoryGB: 8,
  freeGB: 4,
};
test("hardware assessment reserves memory and blocks unsupported OS/architecture and oversized models", () => {
  assert.equal(assessHardware(machine, 2.5 * GiB).compatible, true);
  for (const patch of [
    { platform: "freebsd" },
    { arch: "ia32" },
    { osMajor: 22 },
    { memoryGB: 4 },
  ])
    assert.equal(
      assessHardware({ ...machine, ...patch }, GiB).compatible,
      false,
    );
  for (const platform of ["darwin", "linux", "win32"]) {
    for (const arch of ["x64", "arm64"]) {
      const target = { ...machine, platform, arch };
      assert.equal(assessHardware(target, GiB).compatible, true);
      assert.equal(
        assessHardware(target, GiB, "MLX").compatible,
        platform === "darwin" && arch === "arm64",
      );
    }
  }
  assert.equal(assessHardware(machine, 6 * GiB).compatible, false);
  assert.match(
    assessHardware({ ...machine, freeGB: 1 }, 2.5 * GiB).warning,
    /Close/,
  );
});
const root = await fs.mkdtemp(path.resolve(".tmp/install-tests-"));
test.after(() => fs.rm(root, { recursive: true, force: true }));
const payload = Buffer.from("GGUF-test-fixture-only-12345678");
const artifact = {
  url: "https://example.com/model",
  size: payload.length,
  sha256: crypto.createHash("sha256").update(payload).digest("hex"),
};
const space = async () => ({ availableBytes: 20 * GiB });
test("cancelled download resumes pinned bytes and only exposes a fully verified target", async () => {
  const target = path.join(root, "resume.gguf");
  const controller = new AbortController();
  await assert.rejects(
    verifiedDownload(artifact, target, {
      space,
      signal: controller.signal,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(payload.subarray(0, 8));
              c.enqueue(payload.subarray(8));
              c.close();
            },
          }),
        ),
      onProgress: (n) => {
        if (n === 8) controller.abort();
      },
    }),
    (e) => e.name === "AbortError",
  );
  await assert.rejects(fs.access(target), { code: "ENOENT" });
  assert.equal((await fs.stat(target + ".partial")).size, 8);
  await verifiedDownload(artifact, target, {
    space,
    fetchImpl: async (url, opts) => {
      assert.equal(opts.headers.Range, "bytes=8-");
      return new Response(payload.subarray(8), {
        status: 206,
        headers: {
          "Content-Range": `bytes 8-${payload.length - 1}/${payload.length}`,
        },
      });
    },
  });
  assert.deepEqual(await fs.readFile(target), payload);
});
test("checksum mismatch, incorrect resume range and insufficient disk cannot install a model", async () => {
  const target = path.join(root, "bad.gguf");
  await assert.rejects(
    verifiedDownload(artifact, target, {
      space,
      fetchImpl: async () => new Response(Buffer.alloc(payload.length)),
    }),
    /SHA-256/,
  );
  await assert.rejects(fs.access(target), { code: "ENOENT" });
  await assert.rejects(
    verifiedDownload(artifact, target, {
      space: async () => ({ availableBytes: 1 }),
      fetchImpl: () => {
        throw new Error("must not fetch");
      },
    }),
    /disk space/,
  );
  await fs.writeFile(target + ".partial", payload.subarray(0, 8));
  await fs.writeFile(
    target + ".partial.json",
    JSON.stringify({
      url: artifact.url,
      sha256: artifact.sha256,
      size: artifact.size,
    }),
  );
  await assert.rejects(
    verifiedDownload(artifact, target, {
      space,
      fetchImpl: async () =>
        new Response(payload, {
          status: 206,
          headers: {
            "Content-Range": `bytes 0-${payload.length - 1}/${payload.length}`,
          },
        }),
    }),
    /Invalid resume/,
  );
});
test("changed artifact discards stale partial bytes; servers ignoring Range restart cleanly", async () => {
  const target = path.join(root, "changed.gguf");
  await fs.writeFile(target + ".partial", "old");
  await fs.writeFile(target + ".partial.json", "old identity");
  await verifiedDownload(artifact, target, {
    space,
    fetchImpl: async (url, opts) => {
      assert.equal(opts.headers.Range, undefined);
      return new Response(payload);
    },
  });
  assert.deepEqual(await fs.readFile(target), payload);
  await fs.rename(target, target + ".partial");
  await fs.writeFile(target + ".partial", payload.subarray(0, 5));
  await fs.writeFile(
    target + ".partial.json",
    JSON.stringify({
      url: artifact.url,
      sha256: artifact.sha256,
      size: artifact.size,
    }),
  );
  await verifiedDownload(artifact, target, {
    space,
    fetchImpl: async () => new Response(payload),
  });
  assert.deepEqual(await fs.readFile(target), payload);
});
