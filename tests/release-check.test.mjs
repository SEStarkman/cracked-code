import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { binary, profileForStorage } from "../scripts/source-paths.mjs";
import { pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import {
  createReleaseChecker,
  qualifiedRelease,
  releaseFeed,
} from "../server/release-check.mjs";

test("the app, lockfile and manual install point to one stable release", async () => {
  const read = (name) =>
    fs.readFile(new URL("../" + name, import.meta.url), "utf8");
  const { version } = JSON.parse(await read("package.json"));
  const lock = JSON.parse(await read("package-lock.json"));
  const extension = JSON.parse(await read("workbench/package.json"));
  assert.equal(qualifiedRelease(release(version)).version, version);
  assert.equal(extension.version, version);
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
  assert.ok(
    (await read("README.md")).includes(`git clone --branch v${version} `),
  );
});

function release(version = "0.13.0") {
  const repo = "https://github.com/SEStarkman/cracked-code";

  return {
    tag_name: "v" + version,
    draft: false,
    prerelease: false,
    html_url: repo + "/releases/tag/v" + version,
    target_commitish: "a".repeat(40),
  };
}
function fixture(options = {}) {
  const saved = new Map(),
    events = [],
    calls = [];
  let now = 1e12;
  const checker = createReleaseChecker({
    currentVersion: "0.12.0",
    platform: "darwin",
    arch: "arm64",
    state: {
      get: (k) => saved.get(k),
      update: async (k, v) => saved.set(k, v),
    },
    now: () => now,
    notify: async (...args) => events.push(args),
    fetchImpl: async (...args) => {
      calls.push(args);
      return new Response(JSON.stringify(release()));
    },
    ...options,
  });
  return {
    checker,
    saved,
    events,
    calls,
    nextDay: () => (now += 86400001),
  };
}
test("a new qualified release is offered once a day until installed, and manual checks bypass throttling", async () => {
  const f = fixture();
  await f.checker.check();
  assert.equal(f.events[0][0], "available");
  assert.equal(f.events[0][1].version, "0.13.0");
  assert.equal(f.calls[0][0], releaseFeed);
  assert.equal(f.events[0][1].commit, release().target_commitish);
  assert.equal(f.events[0][1].releasePage, release().html_url);
  await f.checker.check();
  assert.equal(f.calls.length, 1);
  f.nextDay();
  await f.checker.check();
  assert.equal(f.events.length, 2);
  await f.checker.check();
  assert.equal(f.events.length, 2);
  await f.checker.check(true);
  assert.equal(f.events.length, 3);
});
test("disabled background checks make no external requests", async () => {
  const disabled = fixture({ enabled: () => false });
  await disabled.checker.check();
  assert.equal(disabled.calls.length, 0);
});
test("same and older published versions never offer downgrade or reinstall", async () => {
  for (const version of ["0.12.0", "0.11.99"]) {
    const f = fixture({
      fetchImpl: async () => new Response(JSON.stringify(release(version))),
    });
    await f.checker.check(true);
    assert.deepEqual(f.events, [["current"]]);
  }
});
test("malformed, prerelease, incomplete and redirected links cannot become update offers", async () => {
  for (const patch of [
    { tag_name: "v0.13.0-beta" },
    { tag_name: "v99999999999999999999.0.0" },
    { draft: true },
    { prerelease: true },
    { html_url: "https://example.com/latest" },
    { target_commitish: "main" },
    { target_commitish: null },
  ]) {
    assert.throws(() => qualifiedRelease({ ...release(), ...patch }));
    const f = fixture({
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...release(), ...patch })),
    });
    await f.checker.check(true);
    assert.deepEqual(f.events, [["unavailable"]]);
  }
});
test("network errors remain silent in background and attempts are throttled", async () => {
  let count = 0;
  const f = fixture({
    fetchImpl: async () => {
      count++;
      throw Error("offline");
    },
  });
  await f.checker.check();
  await f.checker.check();
  assert.equal(count, 1);
  assert.deepEqual(f.events, []);
  await f.checker.check(true);
  assert.deepEqual(f.events, [["unavailable"]]);
});
test("concurrent background checks share one request and one prompt", async () => {
  let finish,
    count = 0;
  const f = fixture({
    fetchImpl: () => {
      count++;
      return new Promise((resolve) => (finish = resolve));
    },
  });
  const first = f.checker.check();
  await new Promise((r) => setImmediate(r));
  const second = f.checker.check();
  finish(new Response(JSON.stringify(release())));
  await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.equal(f.events.length, 1);
});
test("disposal cancels an in-flight check without a notification", async () => {
  let signal;
  const f = fixture({
    fetchImpl: (_, options) => {
      signal = options.signal;
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(Error("aborted"))),
      );
    },
  });
  const pending = f.checker.check(true);
  await new Promise((r) => setImmediate(r));
  f.checker.dispose();
  await pending;
  assert.equal(signal.aborted, true);
  assert.deepEqual(f.events, []);
});

test("oversized metadata is rejected and unsupported platforms never contact the feed", async () => {
  const f = fixture({
    fetchImpl: async () => new Response("x".repeat(256 * 1024 + 1)),
  });
  await f.checker.check(true);
  assert.deepEqual(f.events, [["unavailable"]]);
  const unsupported = fixture({ platform: "freebsd" });
  await unsupported.checker.check(true);
  assert.equal(unsupported.calls.length, 0);
  assert.deepEqual(unsupported.events, [["unsupported"]]);
});

test("source updater builds only the selected tag, outside the original checkout, and preserves the running install on failure", async (t) => {
  const root = await fs.mkdtemp(path.resolve(".tmp", "source-update-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, "fixture"),
    home = path.join(root, "install");
  await fs.mkdir(path.join(repo, "scripts"), { recursive: true });
  await fs.mkdir(home);
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "--quiet");
  await fs.writeFile(
    path.join(repo, "package.json"),
    JSON.stringify({ version: "1.2.0" }),
  );
  await fs.writeFile(
    path.join(repo, "scripts/source-install.mjs"),
    `import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
execFileSync('git', ['rev-parse', '--verify', 'HEAD']);
if (process.env.FAIL_BUILD) process.exit(2);
fs.writeFileSync(path.join(process.env.CRACKEDCODE_SOURCE_HOME, 'built'),process.cwd());`,
  );
  git("add", ".");
  git(
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  const commit = git("rev-parse", "HEAD").trim();
  git("tag", "v1.2.0");
  const receipt = JSON.stringify({
    version: "1.1.0",
    node: process.execPath,
    npm: process.env.npm_execpath || "",
    dir: home,
  });
  await fs.writeFile(path.join(home, "current.json"), receipt);
  await fs.writeFile(path.join(repo, "package.json"), "uncommitted local edit");
  // Route the public release URL to the fixture using a normal Git config file.
  const config = path.join(root, "gitconfig");
  git(
    "config",
    "--file",
    config,
    "url." + pathToFileURL(repo).href + ".insteadOf",
    "https://github.com/SEStarkman/cracked-code.git",
  );
  const env = {
    ...process.env,
    CRACKEDCODE_SOURCE_HOME: home,
    GIT_CONFIG_GLOBAL: config,
    // A GUI launch can drop empty values while keeping the numbered keys.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: undefined,
  };
  const update = (sha, extra = {}) =>
    spawnSync(
      process.execPath,
      [path.resolve("scripts/source-update.mjs"), "--install", "1.2.0", sha],
      { env: { ...env, ...extra }, encoding: "utf8" },
    );
  assert.match(update("b".repeat(40)).stderr, /does not match/);
  assert.notEqual(update(commit, { FAIL_BUILD: "1" }).status, 0);
  assert.equal(
    await fs.readFile(path.join(home, "current.json"), "utf8"),
    receipt,
  );
  assert.deepEqual(await fs.readdir(home), ["current.json"]);
  const success = update(commit);
  assert.equal(success.status, 0, success.stderr);
  const built = await fs.readFile(path.join(home, "built"), "utf8");
  assert.match(path.relative(home, built), /^update-/);
  assert.equal(
    await fs.readFile(path.join(repo, "package.json"), "utf8"),
    "uncommitted local edit",
  );
  assert.deepEqual((await fs.readdir(home)).sort(), ["built", "current.json"]);
});

test(
  "restart launches the updated GUI with the current profile",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await fs.mkdtemp(path.resolve(".tmp", "source-restart-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const profile = path.join(root, "custom profile");
    for (const relative of [
      "User/globalStorage/ext",
      "User/profiles/123/globalStorage/ext",
    ])
      assert.equal(profileForStorage(path.join(profile, relative)), profile);
    const editor = binary(root);
    await fs.mkdir(path.dirname(editor), { recursive: true });
    await fs.writeFile(
      editor,
      `#!/usr/bin/env node
import fs from "node:fs";
import { execFileSync } from "node:child_process";
execFileSync("git", ["config", "--list", "--name-only"], {stdio: "ignore"});
fs.writeFileSync(process.env.QA_LAUNCHED, JSON.stringify({args:process.argv.slice(2), nodeMode:process.env.ELECTRON_RUN_AS_NODE || null}));
`,
      { mode: 0o755 },
    );
    await fs.writeFile(
      path.join(root, "current.json"),
      JSON.stringify({ dir: root }),
    );
    const exited = spawnSync(process.execPath, ["-e", ""]);
    const record = path.join(root, "launch.json");
    execFileSync(
      process.execPath,
      ["scripts/source-update.mjs", "--restart", String(exited.pid), profile],
      {
        env: {
          ...process.env,
          CRACKEDCODE_SOURCE_HOME: root,
          CRACKEDCODE_ISOLATED: "1",
          ELECTRON_RUN_AS_NODE: "1",
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "credential.helper",
          GIT_CONFIG_VALUE_0: undefined,
          QA_LAUNCHED: record,
        },
      },
    );
    let result;
    for (let i = 0; !result && i < 100; i++) {
      result = await fs.readFile(record, "utf8").catch(() => "");
      if (!result) await sleep(50);
    }
    assert.deepEqual(JSON.parse(result), {
      args: ["--user-data-dir", profile],
      nodeMode: null,
    });
  },
);
test("an unanswered prompt never blocks later checks", async () => {
  const events = [];
  const f = fixture({
    notify: (...args) => {
      events.push(args);
      return new Promise(() => {});
    },
  });
  await f.checker.check(true);
  await f.checker.check(true);
  assert.deepEqual(
    events.map(([status]) => status),
    ["available", "available"],
  );
});
test("a manual check during a background check gets its own answer", async () => {
  let finish;
  const f = fixture({
    fetchImpl: async () =>
      f.calls.push(1) === 1
        ? new Promise((resolve) => (finish = resolve))
        : new Response(JSON.stringify(release())),
  });
  const background = f.checker.check();
  await new Promise((r) => setImmediate(r));
  const manual = f.checker.check(true);
  finish(new Response(JSON.stringify(release("0.11.0"))));
  await Promise.all([background, manual]);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(
    f.events.map(([status]) => status),
    ["available"],
  );
});
