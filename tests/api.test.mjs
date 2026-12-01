import test from "node:test";
import http from "node:http";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
process.env.CRACKEDCODE_DATA_DIR = path.resolve(".tmp/test-api-state");
process.env.CRACKEDCODE_WORKSPACE = path.resolve(".");
const { createServer } = await import("../server/index.mjs");
const { definitions, safeURL } = await import("../server/tools.mjs");
const server = createServer();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;
const call = (p, opts = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      base + p,
      {
        method: opts.method || "GET",
        headers: { Host: "127.0.0.1:4387", ...opts.headers },
      },
      (res) => {
        let text = "";
        res.on("data", (b) => (text += b));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            json: async () => JSON.parse(text),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
test.after(() => new Promise((r) => server.close(r)));
test("API denies foreign origins and untrusted mutations", async () => {
  assert.equal(
    (
      await call("/api/bootstrap", {
        headers: { Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("/api/sessions", { method: "POST", body: "{}" })).status,
    403,
  );
  const b = await (await call("/api/bootstrap")).json();
  const r = await call("/api/sessions", {
    method: "POST",
    headers: {
      "X-Crackedcode-Client": b.clientToken,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.equal(s.workspace, path.resolve("."));
  // Reads need the token too, so a page or image tag cannot pull data.
  assert.equal((await call("/api/sessions/" + s.id)).status, 403);
  const read = await call("/api/sessions/" + s.id, {
    headers: { "X-Crackedcode-Client": b.clientToken },
  });
  assert.equal((await read.json()).title, "New chat");
});
test("Ask mode cannot write or execute; offline mode removes search", () => {
  const ask = definitions(false, true).map((t) => t.function.name);
  assert.ok(!ask.includes("run_command"));
  assert.ok(!ask.includes("propose_file"));
  assert.ok(!ask.includes("search_web"));
});
test("document URLs reject credentials, metadata endpoints and file schemes", async () => {
  for (const url of [
    "file:///etc/passwd",
    "https://user:password@example.com",
    "http://169.254.169.254/latest/meta-data",
    "http://127.0.0.1:4387/api/bootstrap",
  ])
    await assert.rejects(safeURL(url));
  assert.equal(
    (await safeURL("http://127.0.0.1:3000", { local: true })).hostname,
    "127.0.0.1",
  );
  // Tailscale/CGNAT, NAT64 and this app's own API stay out of reach.
  for (const url of ["http://100.100.100.100/", "http://[64:ff9b::7f00:1]/"])
    await assert.rejects(safeURL(url), /Private network/);
  await assert.rejects(
    safeURL("http://127.0.0.1:4387/api/bootstrap", { local: true }),
    /own API/,
  );
});
