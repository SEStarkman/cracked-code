// Bundled Tor client supervisor and a SOCKS5 HTTP(S) client with remote DNS.
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { assetsRoot } from "./assets.mjs";
import { dataDir } from "./state.mjs";

export const torRoot = path.join(assetsRoot, "tor");
export const torPath = path.join(
  torRoot,
  "tor",
  process.platform === "win32" ? "tor.exe" : "tor",
);

// Tor Browser's own User-Agent and language, so reads blend in with its users.
export const readerHeaders = Object.freeze({
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
  "Accept-Encoding": "gzip, deflate, br",
});

const SOCKS_ERRORS = {
  1: "general failure",
  2: "connection not allowed",
  3: "network unreachable",
  4: "host unreachable",
  5: "connection refused",
  6: "TTL expired",
  7: "command not supported",
  8: "address type not supported",
  0xf0: "onion service not found",
  0xf1: "onion service descriptor invalid",
  0xf2: "onion service introduction failed",
  0xf3: "onion service rendezvous failed",
  0xf4: "onion service requires client authorization",
  0xf5: "onion service client authorization rejected",
  0xf6: "invalid onion address",
  0xf7: "onion service introduction timed out",
};

/**
 * Open a TCP stream to host:port through a SOCKS5 proxy. The hostname is always
 * sent to the proxy (ATYP 3), so name resolution happens at the Tor exit.
 */
export function socksConnect({
  proxyPort,
  proxyHost = "127.0.0.1",
  host,
  port,
  username,
  password,
  signal,
  timeoutMs = 60000,
}) {
  return new Promise((resolve, reject) => {
    const name = Buffer.from(String(host).replace(/^\[|\]$/g, ""));
    if (!name.length || name.length > 255)
      return reject(Error("Invalid host name"));
    const socket = net.connect({ host: proxyHost, port: proxyPort });
    let buffer = Buffer.alloc(0),
      stage = "greeting",
      settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        socket.setTimeout(0);
        if (buffer.length) socket.unshift(buffer);
        resolve(socket);
      }
    };
    const onAbort = () =>
      finish(signal.reason || new DOMException("Aborted", "AbortError"));
    const onError = (e) =>
      finish(
        e.code === "ECONNREFUSED"
          ? Error("Private web is not connected")
          : e,
      );
    const onClose = () => finish(Error("Tor closed the connection"));
    const timer = setTimeout(
      () => finish(Error("Tor connection timed out")),
      timeoutMs,
    );
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const auth = username != null;
    const request = () => {
      const portBytes = Buffer.alloc(2);
      portBytes.writeUInt16BE(Number(port));
      socket.write(
        Buffer.concat([
          Buffer.from([5, 1, 0, 3, name.length]),
          name,
          portBytes,
        ]),
      );
      stage = "reply";
    };
    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        for (;;) {
          if (stage === "greeting") {
            if (buffer.length < 2) return;
            const method = buffer[1];
            buffer = buffer.subarray(2);
            if (method === 2 && auth) {
              const u = Buffer.from(String(username)),
                p = Buffer.from(String(password ?? ""));
              socket.write(
                Buffer.concat([
                  Buffer.from([1, u.length]),
                  u,
                  Buffer.from([p.length]),
                  p,
                ]),
              );
              stage = "auth";
            } else if (method === 0 && !auth) request();
            else throw Error("Tor refused the SOCKS handshake");
          } else if (stage === "auth") {
            if (buffer.length < 2) return;
            if (buffer[1] !== 0) throw Error("Tor refused SOCKS authentication");
            buffer = buffer.subarray(2);
            request();
          } else if (stage === "reply") {
            if (buffer.length < 5) return;
            if (buffer[1] !== 0)
              throw Error(
                "Tor could not reach " +
                  host +
                  ": " +
                  (SOCKS_ERRORS[buffer[1]] || "error " + buffer[1]),
              );
            const type = buffer[3];
            const length =
              type === 1 ? 4 : type === 4 ? 16 : type === 3 ? 1 + buffer[4] : -1;
            if (length < 0) throw Error("Invalid SOCKS reply");
            if (buffer.length < 4 + length + 2) return;
            buffer = buffer.subarray(4 + length + 2);
            return finish();
          }
        }
      } catch (e) {
        finish(e);
      }
    }
    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
    socket.once("connect", () =>
      socket.write(Buffer.from(auth ? [5, 1, 2] : [5, 1, 0])),
    );
  });
}

/**
 * HTTP(S) request through SOCKS5. Never follows redirects and returns a
 * standard Response, so callers treat it like fetch(url, {redirect:"manual"}).
 */
export function socksFetch(
  url,
  { proxyPort, isolation, headers = {}, method = "GET", signal } = {},
) {
  const u = new URL(url);
  const secure = u.protocol === "https:";
  if (!secure && u.protocol !== "http:")
    return Promise.reject(Error("Only HTTP(S) URLs are supported"));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const credentials =
    isolation == null
      ? {}
      : {
          username: crypto
            .createHash("sha256")
            .update(String(isolation))
            .digest("hex")
            .slice(0, 24),
          password: "x",
        };
  return new Promise((resolve, reject) => {
    const request = (secure ? https : http).request({
      host,
      port: u.port || (secure ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers,
      signal,
      createConnection: (_options, done) => {
        socksConnect({
          proxyPort,
          host,
          port: u.port || (secure ? 443 : 80),
          signal,
          ...credentials,
        }).then((socket) => {
          if (!secure) return done(null, socket);
          const secured = tls.connect({
            socket,
            servername: net.isIP(host) ? undefined : host,
            ALPNProtocols: ["http/1.1"],
          });
          secured.once("secureConnect", () => done(null, secured));
          secured.once("error", done);
        }, done);
      },
    });
    request.once("error", reject);
    request.once("response", (res) => {
      const encoding = String(res.headers["content-encoding"] || "")
        .trim()
        .toLowerCase();
      const decoder =
        encoding === "gzip" || encoding === "x-gzip"
          ? zlib.createGunzip()
          : encoding === "deflate"
            ? zlib.createInflate()
            : encoding === "br"
              ? zlib.createBrotliDecompress()
              : null;
      let stream = res;
      if (decoder) {
        res.on("error", (e) => decoder.destroy(e));
        stream = res.pipe(decoder);
      }
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (decoder && ["content-encoding", "content-length"].includes(key))
          continue;
        for (const v of [].concat(value)) responseHeaders.append(key, v);
      }
      const empty =
        method === "HEAD" || [204, 205, 304].includes(res.statusCode);
      if (empty) res.resume();
      resolve(
        new Response(empty ? null : Readable.toWeb(stream), {
          status: res.statusCode,
          statusText: res.statusMessage,
          headers: responseHeaders,
        }),
      );
    });
    request.end();
  });
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Supervises one on-demand tor process. */
export function createTorClient({
  executable = torPath,
  root = torRoot,
  dataDirectory = path.join(dataDir, "tor"),
  spawnImpl = spawn,
  portImpl = freePort,
} = {}) {
  let child = null,
    generation = 0,
    ports = null,
    starting = null,
    status = { state: "off", progress: 0 };
  const waiters = new Set();
  const settle = () => {
    for (const w of [...waiters]) w();
  };
  const set = (next) => {
    status = next;
    settle();
  };
  async function start() {
    const run = generation;
    try {
      await fs.access(executable, fs.constants.X_OK);
    } catch {
      set({
        state: "failed",
        progress: 0,
        error: "Tor is not installed. Reinstall crackedcode.",
      });
      return;
    }
    await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    await fs.chmod(dataDirectory, 0o700).catch(() => {});
    const http = await portImpl();
    let browser = await portImpl();
    while (browser === http) browser = await portImpl();
    const data = path.join(root, "data");
    const torrc = path.join(dataDirectory, "torrc");
    const defaults = path.join(dataDirectory, "torrc-defaults");
    await fs.writeFile(defaults, "", { mode: 0o600 });
    await fs.writeFile(
      torrc,
      [
        // HTTP reads isolate circuits per SOCKS credential (one per agent run).
        `SocksPort 127.0.0.1:${http} IsolateSOCKSAuth`,
        // The browser cannot send SOCKS credentials, so isolate per site.
        `SocksPort 127.0.0.1:${browser} IsolateDestAddr IsolateDestPort`,
        // Refuse connections whose name was already resolved locally.
        "SafeSocks 1",
        "ClientOnly 1",
        "AvoidDiskWrites 1",
        `DataDirectory ${dataDirectory}`,
        `GeoIPFile ${path.join(data, "geoip")}`,
        `GeoIPv6File ${path.join(data, "geoip6")}`,
        `__OwningControllerProcess ${process.pid}`,
        "Log notice stdout",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    if (run !== generation) return;
    const directory = path.dirname(executable);
    const env = {
      PATH: process.env.PATH || "/usr/bin:/bin",
      HOME: dataDirectory,
    };
    if (process.platform === "linux") env.LD_LIBRARY_PATH = directory;
    const p = spawnImpl(
      executable,
      ["--defaults-torrc", defaults, "-f", torrc],
      { cwd: directory, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    child = p;
    let last = "";
    const onLine = (text) => {
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        last = line.replace(/^.*?\[\w+\]\s*/, "").slice(0, 200);
        const m = /Bootstrapped (\d+)%/.exec(line);
        if (m && child === p) {
          const progress = Number(m[1]);
          if (progress >= 100) {
            ports = { http, browser };
            set({ state: "ready", progress: 100 });
          } else set({ state: "starting", progress });
        }
      }
    };
    p.stdout?.setEncoding("utf8").on("data", onLine);
    p.stderr?.setEncoding("utf8").on("data", onLine);
    p.on("error", (e) => {
      if (child !== p) return;
      child = null;
      ports = null;
      set({ state: "failed", progress: 0, error: "Tor did not start: " + e.message });
    });
    p.on("exit", (code) => {
      if (child !== p) return;
      child = null;
      ports = null;
      set({
        state: "failed",
        progress: 0,
        error: "Tor stopped" + (code ? " (" + code + ")" : "") + (last ? ": " + last : ""),
      });
    });
  }
  return {
    status: () => ({ ...status }),
    /** Start tor if it is not running. Does not wait for bootstrap. */
    start() {
      if (child || starting) return starting || Promise.resolve();
      set({ state: "starting", progress: 0 });
      starting = start().finally(() => (starting = null));
      return starting;
    },
    stop() {
      generation++;
      const p = child;
      child = null;
      ports = null;
      if (p) p.kill("SIGTERM");
      set({ state: "off", progress: 0 });
    },
    /** Wait for a ready circuit, or throw. Never falls back to a direct path. */
    async ready({ waitMs = 90000, signal } = {}) {
      if (status.state !== "ready" && !child && !starting) this.start();
      await starting;
      if (status.state === "ready" && ports) return { ...ports };
      await new Promise((resolve, reject) => {
        const done = (fn) => {
          clearTimeout(timer);
          waiters.delete(check);
          signal?.removeEventListener("abort", abort);
          fn();
        };
        const check = () => {
          if (status.state === "ready" && ports) done(resolve);
          else if (status.state === "failed" || status.state === "off")
            done(() => reject(Error(status.error || "Private web is off")));
        };
        const abort = () =>
          done(() =>
            reject(signal.reason || new DOMException("Aborted", "AbortError")),
          );
        const timer = setTimeout(
          () =>
            done(() =>
              reject(
                Error(
                  `Private web is still connecting (${status.progress}%). Try again shortly.`,
                ),
              ),
            ),
          waitMs,
        );
        waiters.add(check);
        signal?.addEventListener("abort", abort, { once: true });
        check();
      });
      return { ...ports };
    },
  };
}

export const tor = createTorClient();
process.once("exit", () => tor.stop());
