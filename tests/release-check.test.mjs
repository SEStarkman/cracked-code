import test from "node:test";
import assert from "node:assert/strict";
import {
  createReleaseChecker,
  qualifiedRelease,
  releaseFeed,
} from "../server/release-check.mjs";
function release(version = "0.13.0") {
  const repo = "https://github.com/SEStarkman/cracked-code";
  const name = "crackedcode-macos-arm64.zip";
  return {
    tag_name: "v" + version,
    draft: false,
    prerelease: false,
    html_url: repo + "/releases/tag/v" + version,
    assets: [
      {
        name,
        state: "uploaded",
        size: 123,
        digest: "sha256:" + "a".repeat(64),
        browser_download_url:
          repo + "/releases/download/v" + version + "/" + name,
      },
    ],
  };
}
function fixture(options = {}) {
  const saved = new Map(),
    events = [],
    calls = [];
  let offline = false,
    now = 1e12;
  const checker = createReleaseChecker({
    currentVersion: "0.12.0",
    platform: "darwin",
    arch: "arm64",
    state: {
      get: (k) => saved.get(k),
      update: async (k, v) => saved.set(k, v),
    },
    offline: async () => offline,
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
    setOffline: (v) => (offline = v),
    nextDay: () => (now += 86400001),
  };
}
test("new qualified release notifies once, survives restart state and manual checks bypass throttling", async () => {
  const f = fixture();
  await f.checker.check();
  assert.equal(f.events[0][0], "available");
  assert.equal(f.events[0][1].version, "0.13.0");
  assert.equal(f.calls[0][0], releaseFeed);
  assert.equal(
    f.events[0][1].artifact,
    release().assets[0].browser_download_url,
  );
  assert.equal(f.events[0][1].releasePage, release().html_url);
  await f.checker.check();
  assert.equal(f.calls.length, 1);
  f.nextDay();
  await f.checker.check();
  assert.equal(f.events.length, 1);
  await f.checker.check(true);
  assert.equal(f.events.length, 2);
});
test("offline and disabled background checks make no external requests", async () => {
  const f = fixture();
  f.setOffline(true);
  await f.checker.check();
  await f.checker.check(true);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.events, [["offline"]]);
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
    { assets: [] },
    ...[
      { state: "new" },
      { size: 0 },
      { digest: null },
      { name: "windows.zip" },
      { browser_download_url: "https://example.com/download" },
    ].map((patch) => ({ assets: [{ ...release().assets[0], ...patch }] })),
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
test("concurrent checks share a request and offline transition prevents a prompt", async () => {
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
  f.setOffline(true);
  finish(new Response(JSON.stringify(release())));
  await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.deepEqual(f.events, []);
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
  const unsupported = fixture({ platform: "linux" });
  await unsupported.checker.check(true);
  assert.equal(unsupported.calls.length, 0);
  assert.deepEqual(unsupported.events, [["unsupported"]]);
});
