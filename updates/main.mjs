import http from "node:http";
import { responseFor, catalog, site } from "./protocol.mjs";
let cached,
  expires = 0;
async function releases() {
  if (cached && Date.now() < expires) return cached;
  const r = await fetch(site + "/updates/releases.json", {
    signal: AbortSignal.timeout(8000),
    headers: { "Cache-Control": "no-cache" },
  });
  if (!r.ok) throw Error("Release catalog unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of r.body) {
    size += chunk.length;
    if (size > 512 * 1024) throw Error("Release catalog too large");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  catalog(value);
  cached = value;
  expires = Date.now() + 15000;
  return value;
}
const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") {
    res.writeHead(405);
    res.end();
    return;
  }
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/healthz") {
    res.writeHead(200);
    res.end("ok");
    return;
  }
  if (!path.startsWith("/api/update/darwin-arm64/stable/")) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    const result = responseFor(path, await releases());
    res.writeHead(result.status, { "Content-Type": "application/json" });
    res.end(result.body ? JSON.stringify(result.body) : undefined);
  } catch {
    res.writeHead(503);
    res.end();
  }
});
server.listen(Number(process.env.PORT || 8080), "0.0.0.0");
process.on("SIGTERM", () => server.close());
