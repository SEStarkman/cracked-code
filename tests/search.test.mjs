import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
process.env.CRACKEDCODE_DATA_DIR = path.resolve(".tmp/search-test-state");
const { searchWeb } = await import("../server/tools.mjs");
const { state } = await import("../server/state.mjs");
// These cover Direct mode; Private mode is in private-web.test.mjs.
state.network = "direct";
test("blocked HTML search falls back to RSS; offline mode never contacts providers", async () => {
  const original = globalThis.fetch;
  const previous = state.offline;
  const calls = [];
  state.offline = false;
  try {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return new Response(
        calls.length === 1
          ? "<html>Bot challenge</html>"
          : "<rss><channel><item><title>Official documentation</title><link>https://example.com/docs</link><description>Read the docs.</description></item></channel></rss>",
      );
    };
    assert.deepEqual(await searchWeb("official documentation"), [
      {
        title: "Official documentation",
        url: "https://example.com/docs",
        snippet: "Read the docs.",
      },
    ]);
    assert.equal(calls.length, 2);
    state.offline = true;
    state.network = "offline";
    await assert.rejects(searchWeb("test"), /offline/);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = original;
    state.offline = previous;
    state.network = "direct";
  }
});

test("HTTP 200 generic brand results are reported as unavailable, not successful research", async () => {
  const original = globalThis.fetch;
  const previous = state.offline;
  state.offline = false;
  try {
    globalThis.fetch = async (url) =>
      new Response(
        String(url).includes("duckduckgo")
          ? "<html>Challenge</html>"
          : "<rss><channel><item><title>LG USA</title><link>https://www.lg.com/us/</link><description>Shop home appliances.</description></item></channel></rss>",
      );
    await assert.rejects(
      searchWeb("LG webOS developer mode app"),
      /no query-relevant results/,
    );
  } finally {
    globalThis.fetch = original;
    state.offline = previous;
  }
});
