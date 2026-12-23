import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  desktopEntry,
  placeMacApp,
  pruneBuilds,
} from "../scripts/app-launcher.mjs";
const root = await fs.realpath(
  await fs.mkdtemp(path.join(os.tmpdir(), "crackedcode apps ")),
);
test.after(() => fs.rm(root, { recursive: true, force: true }));

// A stand-in app: a shell script that stays open until it is stopped.
async function bundle(dir, id = "com.starklabs.crackedcode.workbench") {
  const contents = path.join(dir, "crackedcode.app/Contents");
  await fs.mkdir(path.join(contents, "MacOS"), { recursive: true });
  await fs.writeFile(
    path.join(contents, "Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`,
  );
  const program = path.join(contents, "MacOS/crackedcode");
  await fs.writeFile(program, "#!/bin/sh\necho ready\nread line\n", {
    mode: 0o755,
  });
  return program;
}
async function open(program) {
  const child = spawn(program, { stdio: ["pipe", "pipe", "ignore"] });
  await once(child.stdout, "data");
  return async () => {
    const closed = once(child, "exit");
    child.stdin.end();
    await closed;
  };
}

test(
  "the app is placed in Applications, replaced on update and left alone while open",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const install = path.join(root, "install"),
      apps = path.join(root, "Applications");
    await fs.mkdir(apps, { recursive: true });
    await fs.mkdir(install);
    const saved = { ...process.env };
    t.after(() => (process.env = saved));
    process.env.CRACKEDCODE_SOURCE_HOME = install;
    const [one, two, three] = ["one", "two", "three"].map((n) =>
      path.join(install, "builds", n),
    );
    for (const dir of [one, two, three]) {
      await bundle(dir);
      await fs.writeFile(path.join(dir, "crackedcode.app/build"), dir);
    }
    assert.equal(await placeMacApp(one, install), null);
    process.env.CRACKEDCODE_APPS_DIR = apps;
    const app = path.join(apps, "crackedcode.app");
    const placed = () => fs.readFile(path.join(app, "build"), "utf8");
    assert.equal(await placeMacApp(one, install), app);
    assert.equal(await placed(), one);
    assert.equal(await placeMacApp(two, install), app);
    assert.equal(await placed(), two);
    const quit = await open(path.join(app, "Contents/MacOS/crackedcode"));
    try {
      assert.equal(await placeMacApp(three, install), app);
      assert.equal(await placed(), two);
      // A restart must not reopen the old copy, even if it never closes.
      assert.equal(await placeMacApp(three, install, { wait: 300 }), null);
    } finally {
      await quit();
    }
    // The updater runs from inside the app it replaces.
    const tools = path.join(app, "Contents/source-tools");
    await fs.mkdir(tools);
    for (const name of ["app-launcher.mjs", "source-paths.mjs"])
      await fs.copyFile(path.join("scripts", name), path.join(tools, name));
    const updater = path.join(tools, "run.mjs");
    await fs.writeFile(
      updater,
      `import { placeMacApp } from "./app-launcher.mjs"; await placeMacApp(...process.argv.slice(2), { wait: 5000 });`,
    );
    execFileSync(process.execPath, [updater, three, install]);
    assert.equal(await placed(), three);
    assert.deepEqual(await fs.readdir(apps), ["crackedcode.app"]);
    // Someone else's app with the same name is never replaced.
    await bundle(apps, "com.example.other");
    await fs.rm(path.join(install, "app.json"));
    assert.equal(await placeMacApp(one, install), null);
    assert.equal(await placed(), three);
  },
);

test(
  "old builds are removed except the kept, running and unrelated ones",
  { skip: process.platform === "win32" },
  async () => {
    const builds = path.join(root, "prune/builds");
    const names = ["0.1.0", "0.2.0", "0.3.0", "0.4.0"].map(
      (v) => v + "-" + randomUUID(),
    );
    const [old, running, previous, current] = names;
    for (const name of [...names, ".old-" + old.replace("0.1", "0.0"), "notes"])
      await fs.mkdir(path.join(builds, name), { recursive: true });
    const quit = await open(await bundle(path.join(builds, running)));
    // Crash reporters can outlive the app they belonged to.
    const reporter = path.join(builds, old, "chrome_crashpad_handler");
    await fs.copyFile(await bundle(path.join(builds, old)), reporter);
    const quitReporter = await open(reporter);
    try {
      await pruneBuilds(path.dirname(builds), [
        path.join(builds, current),
        path.join(builds, previous),
        null,
      ]);
    } finally {
      await quit();
      await quitReporter();
    }
    assert.deepEqual(
      (await fs.readdir(builds)).sort(),
      [running, previous, current, "notes"].sort(),
    );
  },
);

test("the Linux app menu entry quotes unusual install paths", () => {
  const entry = desktopEntry('/home/a b/$x"%/crackedcode', "/i.svg");
  assert.match(
    entry,
    /^\[Desktop Entry\]\nType=Application\nName=crackedcode\n/,
  );
  assert.ok(
    entry.includes('Exec="/home/a b/\\\\$x\\\\"%%/crackedcode" %F'),
    entry,
  );
});
