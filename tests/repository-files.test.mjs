import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { snapshotManifest } from "../server/repository-files.mjs";
import { hubFetch, setHubToken } from "../server/hub-access.mjs";
const rev = "a".repeat(40);
const contents = new Map([
  ["nested/a.partial", "bytes"],
  ["nested/a", ""],
  [".source.json", "{}"],
  ["checkpoint.bin", "weights"],
]);
const files = [...contents].map(([name, value]) => ({
  rfilename: name,
  size: value.length,
  ...(name.endsWith(".bin")
    ? {
        lfs: {
          size: value.length,
          sha256: createHash("sha256").update(value).digest("hex"),
        },
      }
    : {
        blobId: createHash("sha1")
          .update("blob " + value.length + "\0" + value)
          .digest("hex"),
      }),
}));
test("snapshots preserve files, reject ambiguous Mac paths and pin the selection", () => {
  const manifest = (siblings) =>
    snapshotManifest("org/model", { sha: rev, siblings });
  assert.equal(manifest(files).id, manifest(files.toReversed()).id);
  for (const name of [
    "../outside",
    ".git/config",
    "nested/A",
    "nested",
    "a\0b",
  ])
    assert.throws(
      () => manifest([...files, { ...files[0], rfilename: name }]),
      /path|store/i,
    );
  assert.throws(
    () =>
      snapshotManifest("org/model", { sha: rev, siblings: files }, ["absent"]),
    /missing/,
  );
});
test("authorized files-only transfer verifies Git and LFS bytes on unsupported hardware without exposing credentials", async (t) => {
  const root = await fs.mkdtemp(path.resolve(".tmp", "cc-snapshot-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.module("../server/models.mjs", {
    namedExports: {
      modelsDir: root,
      discoverModels: () => assert.fail("files-only invoked a runtime"),
    },
  });
  t.mock.module("../server/hardware.mjs", {
    namedExports: {
      supportsCodingRuntime: () =>
        assert.fail("files-only invoked platform gate"),
      assessHardware: () => assert.fail("files-only invoked RAM gate"),
      hardwareInfo: () => ({}),
      diskInfo: async () => ({ availableBytes: 1024 ** 4 }),
    },
  });
  t.mock.module("../server/state.mjs", {
    namedExports: { state: { offline: false } },
  });
  const { downloadRepositoryFiles, downloadedFolder, libraryJobs } =
    await import("../server/model-library.mjs");
  const token = "fixture-read-token";
  let granted = false;
  t.after(() => setHubToken(""));
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url);
    if (u.origin !== "https://huggingface.co") {
      assert.equal(opts.headers.get("authorization"), null);
      return new Response("");
    }
    const auth = opts.headers.get("authorization");
    if (u.pathname.endsWith("/auth-check"))
      return new Response(null, {
        status: auth === "Bearer " + token && granted ? 200 : 403,
      });
    if (u.pathname.startsWith("/api/"))
      return Response.json({
        sha: rev,
        private: true,
        gated: "manual",
        siblings: files,
      });
    assert.equal(auth, "Bearer " + token);
    return new Response(contents.get(u.pathname.split(rev + "/")[1]));
  });
  const input = { repo: "org/model", revision: rev };
  await assert.rejects(downloadRepositoryFiles(input), /Connect Hugging Face/);
  setHubToken(token);
  await hubFetch("https://example.com/weights");
  await assert.rejects(downloadRepositoryFiles(input), /Access denied/);
  granted = true;
  const { id } = await downloadRepositoryFiles(input);
  let j;
  for (let i = 0; i < 200; i++) {
    [j] = await libraryJobs();
    if (["complete", "error"].includes(j.status)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(j.status, "complete", j.error);
  const dir = await downloadedFolder(id);
  for (const [name, value] of contents)
    assert.equal(await fs.readFile(path.join(dir, name), "utf8"), value);
  assert.equal((await fs.readdir(dir)).length, 3);
  assert.equal(j.modelId, undefined);
  assert.ok(
    !(
      await fs.readFile(path.join(root, ".library/jobs", id + ".json"), "utf8")
    ).includes(token),
  );
  assert.equal((await downloadRepositoryFiles(input)).id, id);
});
