import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "crackedcode-delete-"));
const home = path.join(root, "home"),
  models = path.join(root, "models");
process.env.HOME = process.env.USERPROFILE = home;
process.env.CRACKEDCODE_DATA_DIR = path.join(root, "data");
process.env.CRACKEDCODE_MODELS_DIR = models;
delete process.env.CRACKEDCODE_ISOLATED;
const { discoverModels, deleteModel } = await import("../server/models.mjs");
test.after(() => fs.rm(root, { recursive: true, force: true }));

test("only models crackedcode downloaded can be deleted, and nothing around them", async () => {
  const add = async (file, receipt) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, Buffer.alloc(1024 * 1024));
    if (receipt) await fs.writeFile(receipt, "{}");
    return file;
  };
  const downloaded = path.join(models, "org/one");
  const first = await add(
    path.join(downloaded, "one-00001-of-00002.gguf"),
    path.join(downloaded, ".source.json"),
  );
  await add(path.join(downloaded, "one-00002-of-00002.gguf"));
  const neighbor = await add(
    path.join(models, "org/two/two.gguf"),
    path.join(models, "org/two/.source.json"),
  );
  const copied = await add(path.join(models, "copied/mine.gguf"));
  const other = await add(
    path.join(home, ".lmstudio/models/org/theirs/theirs.gguf"),
    path.join(home, ".lmstudio/models/org/theirs/.source.json"),
  );
  const found = await discoverModels();
  const at = (file) => found.find((m) => m.path === file);
  assert.equal(at(first).size, 2 * 1024 * 1024);
  assert.deepEqual(
    [first, neighbor, copied, other].map((f) => at(f).deletable),
    [true, true, false, false],
  );
  for (const file of [copied, other])
    await assert.rejects(deleteModel(at(file).id), /did not download/);
  await deleteModel(at(first).id);
  await assert.rejects(fs.stat(downloaded), { code: "ENOENT" });
  for (const file of [neighbor, copied, other]) await fs.stat(file);
  await assert.rejects(deleteModel(at(first).id), /already deleted/);
  await deleteModel(at(neighbor).id);
  await assert.rejects(fs.stat(path.join(models, "org")), { code: "ENOENT" });
  await fs.stat(models);
});
