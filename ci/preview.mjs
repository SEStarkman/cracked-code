import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
const root = path.resolve("website"),
  config = JSON.parse(await fs.readFile(root + "/firebase.json", "utf8")),
  headers = Object.fromEntries(
    config.hosting.headers[0].headers.map((h) => [h.key, h.value]),
  ),
  types = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".jpg": "image/jpeg",
    ".woff2": "font/woff2",
    ".sh": "text/plain; charset=utf-8",
    ".ps1": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
  };
http
  .createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(
          new URL(req.url, "http://localhost").pathname,
        ),
        file = path.resolve(root, pathname.replace(/^\//, "") || "index.html");
      if (!file.startsWith(root + path.sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const bytes = await fs.readFile(file);
      res.writeHead(200, {
        ...headers,
        "Content-Type": types[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  })
  .listen(5180, "127.0.0.1", () => console.log("http://127.0.0.1:5180"));
