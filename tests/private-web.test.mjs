// Private web mode: SOCKS5 plumbing, remote DNS, isolation and fail-closed
// behavior. Uses a local SOCKS5 stub instead of the Tor network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
process.env.CRACKEDCODE_DATA_DIR = path.resolve(".tmp/private-web-test-state");
process.env.CRACKEDCODE_ASSETS_DIR ??= path.resolve(".tmp/test-assets");
const { state } = await import("../server/state.mjs");
const { tor, socksFetch, createTorClient, readerHeaders } = await import(
  "../server/tor.mjs"
);
const { webFetch, setNetworkMode } = await import("../server/network.mjs");
const {
  searchWeb,
  fetchDocument,
  browsePage,
  safeURL,
  executeTool,
  duckDuckGoPrivateEndpoints,
} = await import("../server/tools.mjs");
const { assetStatus } = await import("../server/assets.mjs");

const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  );

// Minimal SOCKS5 server. route(host, port) returns a local port or null.
async function socksStub(route) {
  const requests = [];
  const server = net.createServer((client) => {
    let buffer = Buffer.alloc(0),
      stage = "greeting",
      username = null;
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (stage === "greeting") {
          if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
          const methods = [...buffer.subarray(2, 2 + buffer[1])];
          buffer = buffer.subarray(2 + buffer[1]);
          if (methods.includes(2)) {
            client.write(Buffer.from([5, 2]));
            stage = "auth";
          } else {
            client.write(Buffer.from([5, 0]));
            stage = "request";
          }
        } else if (stage === "auth") {
          if (buffer.length < 2) return;
          const ul = buffer[1];
          if (buffer.length < 3 + ul) return;
          const pl = buffer[2 + ul];
          if (buffer.length < 3 + ul + pl) return;
          username = buffer.subarray(2, 2 + ul).toString();
          buffer = buffer.subarray(3 + ul + pl);
          client.write(Buffer.from([1, 0]));
          stage = "request";
        } else if (stage === "request") {
          if (buffer.length < 5) return;
          const atyp = buffer[3];
          const len = atyp === 3 ? 1 + buffer[4] : atyp === 1 ? 4 : 16;
          if (buffer.length < 4 + len + 2) return;
          const host =
            atyp === 3
              ? buffer.subarray(5, 5 + buffer[4]).toString()
              : [...buffer.subarray(4, 4 + len)].join(".");
          const port = buffer.readUInt16BE(4 + len);
          buffer = buffer.subarray(4 + len + 2);
          requests.push({ atyp, host, port, username });
          client.removeListener("data", onData);
          const target = route(host, port);
          if (!target) {
            client.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0]));
            return;
          }
          const upstream = net.connect(target, "127.0.0.1", () => {
            client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            if (buffer.length) upstream.write(buffer);
            client.pipe(upstream).pipe(client);
          });
          upstream.on("error", () => client.destroy());
          client.on("error", () => upstream.destroy());
          return;
        }
      }
    };
    client.on("data", onData);
    client.on("error", () => {});
  });
  const port = await listen(server);
  return { port, requests, close: () => server.close() };
}

async function withPrivateTor(ready, fn) {
  const original = { ready: tor.ready, start: tor.start, stop: tor.stop };
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url));
    throw new Error("Direct network used");
  };
  tor.ready = ready;
  tor.start = async () => {};
  tor.stop = () => {};
  const previous = state.network;
  setNetworkMode("private");
  try {
    await fn(fetchCalls);
  } finally {
    Object.assign(tor, original);
    globalThis.fetch = originalFetch;
    setNetworkMode(previous);
  }
}

test("SOCKS requests send host names for remote DNS, isolate runs and decode bodies", async () => {
  const seen = [];
  const site = http.createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(200, {
      "content-type": "text/plain",
      "content-encoding": "gzip",
    });
    res.end(zlib.gzipSync("hello private"));
  });
  const sitePort = await listen(site);
  const socks = await socksStub(() => sitePort);
  try {
    await withPrivateTor(
      async () => ({ http: socks.port, browser: socks.port }),
      async (fetchCalls) => {
        const a = await webFetch("http://docs.example.invalid/a", {
          isolation: "run-a",
        });
        assert.equal(a.status, 200);
        assert.equal(await a.text(), "hello private");
        await (await webFetch("http://docs.example.invalid/b", {
          isolation: "run-b",
        })).text();
        assert.equal(fetchCalls.length, 0);
      },
    );
    assert.equal(socks.requests.length, 2);
    for (const r of socks.requests) {
      assert.equal(r.atyp, 3, "host name, not a locally resolved address");
      assert.equal(r.host, "docs.example.invalid");
      assert.equal(r.port, 80);
    }
    const id = (v) =>
      crypto.createHash("sha256").update(v).digest("hex").slice(0, 24);
    assert.equal(socks.requests[0].username, id("run-a"));
    assert.equal(socks.requests[1].username, id("run-b"));
    assert.equal(seen[0]["user-agent"], readerHeaders["User-Agent"]);
    assert.doesNotMatch(JSON.stringify(seen), /crackedcode/i);
  } finally {
    site.close();
    socks.close();
  }
});

test("Private mode fails closed when Tor is not ready", async () => {
  await withPrivateTor(
    async () => {
      throw new Error("Private web is still connecting (40%). Try again shortly.");
    },
    async (fetchCalls) => {
      // .invalid names prove no local lookup happens first.
      await assert.rejects(
        fetchDocument("https://docs.example.invalid/x"),
        /Private web is still connecting/,
      );
      await assert.rejects(searchWeb("vite config"), /Private web is still connecting/);
      await assert.rejects(
        browsePage("https://docs.example.invalid/"),
        /Private web is still connecting/,
      );
      assert.deepEqual(fetchCalls, []);
    },
  );
});

test("Private search uses DuckDuckGo over Tor only, onion first, never Bing", async () => {
  const socks = await socksStub(() => null);
  try {
    await withPrivateTor(
      async () => ({ http: socks.port, browser: socks.port }),
      async (fetchCalls) => {
        await assert.rejects(searchWeb("vite config"), /Private search failed/);
        assert.deepEqual(fetchCalls, []);
      },
    );
    assert.deepEqual(
      socks.requests.map((r) => r.host),
      duckDuckGoPrivateEndpoints.map((u) => new URL(u).hostname),
    );
    assert.match(socks.requests[0].host, /\.onion$/);
    assert.ok(socks.requests.every((r) => r.atyp === 3 && r.port === 443));
    assert.ok(!socks.requests.some((r) => /bing/.test(r.host)));
  } finally {
    socks.close();
  }
});

test("URL checks never resolve names locally in Private mode", async () => {
  const previous = state.network;
  try {
    setNetworkMode("direct");
    await assert.rejects(
      safeURL("http://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/"),
      /Private network mode/,
    );
    await assert.rejects(safeURL("https://docs.example.invalid/"), /ENOTFOUND|EAI_AGAIN/);
    tor.stop();
    setNetworkMode("private");
    assert.equal(
      (await safeURL("https://docs.example.invalid/")).hostname,
      "docs.example.invalid",
    );
    for (const blocked of [
      "http://10.0.0.1/",
      "http://192.168.1.1/",
      "http://[fd00::1]/",
      "http://printer.local/",
      "http://intranet/",
      "http://localhost/",
    ])
      await assert.rejects(safeURL(blocked), /not allowed/, blocked);
  } finally {
    setNetworkMode(previous);
    tor.stop();
  }
});

test("Approving web requests shows the exact query and sends nothing when declined", async () => {
  const previous = state.approveWeb;
  state.approveWeb = true;
  const events = [];
  await withPrivateTor(
    async () => {
      throw new Error("must not connect");
    },
    async (fetchCalls) => {
      const result = await executeTool(
        "search_web",
        { query: "acme-internal billing service vite error" },
        {
          id: "run",
          workspace: process.cwd(),
          approve: async () => false,
          abort: new AbortController(),
        },
        (e) => events.push(e),
      );
      assert.match(result.status, /declined/);
      assert.equal(fetchCalls.length, 0);
    },
  );
  state.approveWeb = previous;
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "approval");
  assert.equal(events[0].web, "search");
  assert.equal(events[0].network, "private");
  assert.equal(events[0].command, "acme-internal billing service vite error");
});

test("Tor supervisor waits for bootstrap, writes a SafeSocks config and reports failures", async () => {
  const dir = path.resolve(".tmp/private-web-tor-fake");
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(path.join(dir, "bin"), { recursive: true });
  const fake = path.join(dir, "bin", "tor");
  await fs.writeFile(
    fake,
    "#!/bin/sh\necho 'Nov 30 [notice] Bootstrapped 10% (conn): Connecting'\nsleep 0.2\necho 'Nov 30 [notice] Bootstrapped 100% (done): Done'\nexec sleep 30\n",
    { mode: 0o755 },
  );
  const client = createTorClient({
    executable: fake,
    root: dir,
    dataDirectory: path.join(dir, "data"),
  });
  try {
    const ports = await client.ready({ waitMs: 5000 });
    assert.ok(ports.http > 0 && ports.browser > 0 && ports.http !== ports.browser);
    assert.equal(client.status().state, "ready");
    const torrc = await fs.readFile(path.join(dir, "data", "torrc"), "utf8");
    assert.match(torrc, new RegExp(`SocksPort 127\\.0\\.0\\.1:${ports.http} IsolateSOCKSAuth`));
    assert.match(torrc, new RegExp(`SocksPort 127\\.0\\.0\\.1:${ports.browser} IsolateDestAddr`));
    assert.match(torrc, /^SafeSocks 1$/m);
    assert.match(torrc, new RegExp(`__OwningControllerProcess ${process.pid}`));
    assert.equal((await fs.stat(path.join(dir, "data"))).mode & 0o777, 0o700);
  } finally {
    client.stop();
  }
  assert.equal(client.status().state, "off");

  const missing = createTorClient({
    executable: path.join(dir, "missing"),
    root: dir,
    dataDirectory: path.join(dir, "data"),
  });
  await assert.rejects(missing.ready({ waitMs: 1000 }), /Tor is not installed/);

  const crash = path.join(dir, "bin", "crash");
  await fs.writeFile(
    crash,
    "#!/bin/sh\necho 'Nov 30 [warn] Could not bind to 127.0.0.1'\nexit 1\n",
    { mode: 0o755 },
  );
  const crashing = createTorClient({
    executable: crash,
    root: dir,
    dataDirectory: path.join(dir, "data"),
  });
  await assert.rejects(crashing.ready({ waitMs: 5000 }), /Tor stopped \(1\): Could not bind/);

  const slow = path.join(dir, "bin", "slow");
  await fs.writeFile(
    slow,
    "#!/bin/sh\necho 'Nov 30 [notice] Bootstrapped 25% (loading_status)'\nexec sleep 30\n",
    { mode: 0o755 },
  );
  const stalled = createTorClient({
    executable: slow,
    root: dir,
    dataDirectory: path.join(dir, "data"),
  });
  try {
    await assert.rejects(stalled.ready({ waitMs: 800 }), /still connecting \(25%\)/);
  } finally {
    stalled.stop();
  }
});

test(
  "Private browsing proxies the bundled browser with remote DNS and a generic identity",
  { skip: !(await assetStatus()).browser && "bundled browser not installed" },
  async () => {
    const seen = [];
    let probed = false;
    const site = http.createServer((req, res) => {
      if (req.url === "/local-probe") {
        probed = true;
        res.end();
        return;
      }
      seen.push(req.headers);
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><title>Identity</title><img src="http://127.0.0.1:${sitePort}/local-probe">
<pre id="o"></pre><script>
document.getElementById("o").textContent = JSON.stringify({
  ua: navigator.userAgent,
  webdriver: navigator.webdriver,
  brands: (navigator.userAgentData?.brands || []).map(b => b.brand),
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  lang: navigator.language,
  w: screen.width, h: screen.height, iw: innerWidth, ih: innerHeight
});</script>`);
    });
    const sitePort = await listen(site);
    const socks = await socksStub(() => sitePort);
    try {
      let result;
      await withPrivateTor(
        async () => ({ http: socks.port, browser: socks.port }),
        async (fetchCalls) => {
          result = await browsePage("http://identity.example.invalid/");
          assert.deepEqual(fetchCalls, []);
        },
      );
      assert.equal(result.title, "Identity");
      assert.ok(socks.requests.length >= 1);
      assert.ok(
        socks.requests.every(
          (r) => r.atyp === 3 && r.host === "identity.example.invalid",
        ),
        JSON.stringify(socks.requests),
      );
      assert.equal(probed, false, "proxied page reached a local service");
      const page = JSON.parse(result.text);
      assert.doesNotMatch(page.ua, /Headless/);
      assert.match(page.ua, /^Mozilla\/5\.0 \(Macintosh; Intel Mac OS X 10_15_7\) .* Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
      assert.equal(page.webdriver, false);
      assert.ok(!page.brands.some((b) => /Headless/.test(b)), page.brands.join());
      assert.equal(page.tz, "UTC");
      assert.equal(page.lang, "en-US");
      assert.deepEqual([page.w, page.h, page.iw, page.ih], [1440, 900, 1440, 900]);
      const headers = JSON.stringify(seen);
      assert.doesNotMatch(headers, /Headless|crackedcode/i);
    } finally {
      site.close();
      socks.close();
    }
  },
);
