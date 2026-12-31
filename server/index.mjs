import { inspectTask, rollbackTask } from "./tasks.mjs";
import { warmWorkspace } from "./project.mjs";
import { repositoryFiles } from "./repository-files.mjs";
import { setupRepository } from "./model-setup.mjs";
import { hubConnected, hubSession } from "./hub-access.mjs";
import {
  mediaLibraryRepository,
  mediaLibraryInstall,
} from "./media-model-library.mjs";
import {
  downloadRepositoryFiles,
  librarySearch,
  libraryRepository,
  libraryPlan,
  libraryJobs,
  libraryInstall,
  libraryPause,
  libraryDelete,
} from "./model-library.mjs";
import { stopMediaRuntime } from "./media-runtime.mjs";
import {
  nativeMediaDownloads,
  nativeMediaSelect,
  nativeMediaInstall,
  nativeMediaPause,
  nativeMediaDelete,
  nativeMediaList,
  nativeMediaCharacter,
  nativeMediaGenerate,
  nativeMediaCancel,
  nativeMediaEdit,
  nativeMediaEditDecision,
  stopNativeMedia,
} from "./native-media.mjs";
import http from "node:http";
import { modelCheck, checkedModels, checkingModel } from "./model-check.mjs";
import { mediaList, mediaPreview, mediaUpload, mediaOpen } from "./media.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  state,
  persist,
  newSession,
  sessionById,
  publicState,
} from "./state.mjs";
import { tree, readFile, saveFile } from "./workspace.mjs";
import {
  discoverModels,
  loadModel,
  stopModel,
  modelStatus,
  downloads,
  deleteModel,
} from "./models.mjs";
import {
  runAgent,
  currentRun,
  cancelRun,
  approveRun,
  resolveReview,
} from "./agent.mjs";
import { applyProposal, browsePage, protectApiPort } from "./tools.mjs";
import { commandSettings, updateCommandSettings } from "./approvals.mjs";
const clientToken = crypto.randomBytes(24).toString("hex");
const allowedOrigins = new Set([
  "http://127.0.0.1:4387",
  "http://127.0.0.1:5178",
]);
const json = (res, status, value) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
};
async function body(req, limit = 2 * 1024 * 1024) {
  let s = "";
  for await (const b of req) {
    s += b;
    if (s.length > limit) throw new Error("Request too large");
  }
  return s ? JSON.parse(s) : {};
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export function createServer() {
  // A run outlives its HTTP readers. Closing a reader only unsubscribes it.
  const readers = new Set();
  function watch(res) {
    if (res.destroyed) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    readers.add(res);
    // SSE comments keep idle HTTP clients alive without simulating model progress.
    const heartbeat = setInterval(() => {
      if (!res.writableNeedDrain) res.write(": keep-alive\n\n");
    }, 15000).unref();
    res.once("close", () => {
      clearInterval(heartbeat);
      readers.delete(res);
    });
  }
  function publish(event) {
    const line = "data: " + JSON.stringify(event) + "\n\n";
    for (const reader of readers) reader.write(line);
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host || "")) {
        json(res, 403, { error: "Invalid host" });
        return;
      }
      const origin = req.headers.origin;
      if (
        origin &&
        !allowedOrigins.has(origin) &&
        origin !== `http://127.0.0.1:${req.socket.localPort}`
      ) {
        json(res, 403, { error: "Invalid origin" });
        return;
      }
      const u = new URL(req.url, "http://127.0.0.1:4387");
      const route = u.pathname;
      const method = req.method;
      if (route.startsWith("/api/")) {
        // Page loads and image tags cannot send this header, so every route but
        // bootstrap needs it, reads included.
        if (
          route !== "/api/bootstrap" &&
          req.headers["x-crackedcode-client"] !== clientToken
        ) {
          json(res, 403, { error: "Invalid client token" });
          return;
        }
        if (route === "/api/media/native/selection" && method === "POST")
          return json(res, 200, await nativeMediaSelect(await body(req)));
        if (route === "/api/media/native/status" && method === "GET")
          return json(res, 200, await nativeMediaDownloads());
        if (route === "/api/media/native/install" && method === "POST")
          return json(res, 200, await nativeMediaInstall((await body(req)).id));
        if (route === "/api/media/native/pause" && method === "POST")
          return json(res, 200, nativeMediaPause((await body(req)).id));
        if (route === "/api/media/native/jobs" && method === "GET")
          return json(res, 200, await nativeMediaList());
        if (route === "/api/media/native/jobs" && method === "POST")
          return json(res, 200, await nativeMediaGenerate(await body(req)));
        if (route === "/api/media/native/edits" && method === "POST")
          return json(
            res,
            200,
            await nativeMediaEdit(await body(req, 24 * 1024 ** 2)),
          );
        if (route === "/api/media/native/edits/decision" && method === "POST")
          return json(res, 200, await nativeMediaEditDecision(await body(req)));
        if (route === "/api/media/open" && method === "POST") {
          const b = await body(req, 90 * 1024 ** 2);
          return json(res, 200, await mediaOpen(b.base64, b.filename));
        }
        if (route === "/api/media/native/cancel" && method === "POST")
          return json(res, 200, await nativeMediaCancel((await body(req)).id));
        if (route === "/api/media/native/characters" && method === "POST")
          return json(res, 200, await nativeMediaCharacter(await body(req)));
        if (route === "/api/media/archive" && method === "GET")
          return json(res, 200, await mediaList());
        if (route === "/api/media/input" && method === "POST") {
          json(
            res,
            200,
            await (async () => {
              const b = await body(req, 12 * 1024 ** 2);
              return mediaUpload(b.base64, b.filename);
            })(),
          );
          return;
        }
        if (route === "/api/media/preview" && method === "GET") {
          json(res, 200, await mediaPreview(u.searchParams.get("id")));
          return;
        }
        if (route === "/api/bootstrap" && method === "GET") {
          json(res, 200, {
            ...publicState(),
            clientToken,
            run: currentRun
              ? { id: currentRun.id, sessionId: currentRun.sessionId }
              : null,
          });
          return;
        }
        if (route === "/api/models" && method === "GET") {
          json(res, 200, {
            models: await checkedModels(await discoverModels()),
            checkingModel,
            ...modelStatus(),
            downloads: [...downloads.values()],
          });
          return;
        }
        if (route === "/api/model-library/search" && method === "GET")
          return json(
            res,
            200,
            await librarySearch({
              task: u.searchParams.get("task") || "coding",
              query: u.searchParams.get("q") || "",
              format: u.searchParams.get("format") || "all",
              sort: u.searchParams.get("sort") || "popular",
              fresh: u.searchParams.get("fresh") === "1",
              fit: u.searchParams.get("fit") || "all",
              limit: Number(u.searchParams.get("limit") || 24),
              source: u.searchParams.get("source") || "trusted",
            }),
          );
        if (method === "POST" && route === "/api/model-library/files")
          return json(res, 200, await repositoryFiles(await body(req)));
        if (method === "POST" && route === "/api/model-library/download-files")
          return json(res, 200, await downloadRepositoryFiles(await body(req)));
        if (method === "POST" && route === "/api/model-library/setup")
          return json(res, 200, await setupRepository(await body(req)));
        if (
          route === "/api/model-library/media/repository" &&
          method === "POST"
        )
          return json(res, 200, await mediaLibraryRepository(await body(req)));
        if (route === "/api/model-library/media/install" && method === "POST")
          return json(
            res,
            200,
            await mediaLibraryInstall((await body(req)).id),
          );
        if (route === "/api/model-library/repository" && method === "GET")
          return json(
            res,
            200,
            await libraryRepository(u.searchParams.get("repo")),
          );
        if (route === "/api/model-library/plan" && method === "POST")
          return json(res, 200, await libraryPlan(await body(req)));
        if (route === "/api/model-library/jobs" && method === "GET")
          return json(res, 200, {
            jobs: await libraryJobs(),
            connected: hubConnected(),
            hubSession: hubSession(),
          });
        if (route === "/api/model-library/install" && method === "POST")
          return json(res, 200, await libraryInstall((await body(req)).id));
        if (route === "/api/model-library/pause" && method === "POST") {
          libraryPause((await body(req)).id);
          return json(res, 200, {});
        }
        if (route === "/api/model-library/delete" && method === "POST") {
          const b = await body(req);
          const remove = {
            model: deleteModel,
            files: libraryDelete,
            media: nativeMediaDelete,
          }[b.kind];
          if (!remove) throw Error("Unknown model type");
          if (b.kind === "model" && (currentRun || checkingModel))
            throw Error("Stop the current response before deleting a model.");
          await remove(b.id);
          json(res, 200, {});
          return;
        }
        if (route === "/api/models/check" && method === "POST") {
          const b = await body(req);
          if (currentRun)
            throw Error("Stop the response before testing a model");
          json(res, 200, await modelCheck(b.id));
          return;
        }
        if (route === "/api/models/load" && method === "POST") {
          const b = await body(req);
          if (currentRun || checkingModel)
            throw new Error(
              "Stop the current response or model check before switching models",
            );
          const m = await loadModel(b.id, b.contextMode);
          json(res, 200, { id: m.id });
          return;
        }
        if (route === "/api/settings" && method === "POST") {
          const b = await body(req);
          if (currentRun || checkingModel)
            throw new Error(
              "Stop the current response before changing network mode",
            );
          if (typeof b.offline === "boolean") state.offline = b.offline;
          persist();
          json(res, 200, publicState());
          return;
        }
        if (route === "/api/workspace" && method === "POST") {
          if (currentRun || checkingModel)
            throw new Error("Stop the response before changing workspace");
          const b = await body(req);
          const p = await fs.realpath(b.path);
          if (!(await fs.stat(p)).isDirectory())
            throw new Error("Choose a directory");
          state.workspace = p;
          persist();
          warmWorkspace(p).catch(() => {});
          json(res, 200, publicState());
          return;
        }
        if (route === "/api/tree" && method === "GET") {
          const workspace = u.searchParams.get("session")
            ? sessionById(u.searchParams.get("session")).workspace
            : state.workspace;
          json(res, 200, {
            entries: await tree(workspace, u.searchParams.get("path") || ""),
          });
          return;
        }
        if (route === "/api/file" && method === "GET") {
          const workspace = u.searchParams.get("session")
            ? sessionById(u.searchParams.get("session")).workspace
            : state.workspace;
          json(res, 200, await readFile(workspace, u.searchParams.get("path")));
          return;
        }
        if (route === "/api/file" && method === "POST") {
          const b = await body(req);
          const workspace = b.sessionId
            ? sessionById(b.sessionId).workspace
            : state.workspace;
          json(res, 200, await saveFile(workspace, b.path, b.content, b.hash));
          return;
        }
        if (route === "/api/sessions" && method === "POST") {
          const b = await body(req);
          json(
            res,
            200,
            newSession(
              b.workspaceSessionId
                ? sessionById(b.workspaceSessionId).workspace
                : state.workspace,
            ),
          );
          return;
        }
        if (/^\/api\/sessions\/[^/]+$/.test(route)) {
          const sid = route.split("/").at(-1);
          const session = sessionById(sid);
          if (method === "GET") {
            json(res, 200, session);
            return;
          }
          if (method === "DELETE") {
            if (currentRun?.sessionId === sid)
              throw new Error("Stop the current response before deleting");
            state.sessions = state.sessions.filter((s) => s.id !== sid);
            persist();
            json(res, 200, {});
            return;
          }
          if (method === "PATCH") {
            const b = await body(req);
            if (typeof b.title === "string" && b.title.trim())
              session.title = b.title.trim().slice(0, 100);
            persist();
            json(res, 200, session);
            return;
          }
        }
        if (route === "/api/tasks/rollback" && method === "POST") {
          if (currentRun)
            throw Error("Stop the agent before restoring a checkpoint");
          return json(res, 200, await rollbackTask((await body(req)).id));
        }
        if (/^\/api\/tasks\/[a-f0-9-]{36}$/.test(route) && method === "GET")
          return json(res, 200, await inspectTask(route.split("/").at(-1)));
        if (route === "/api/agent" && method === "POST") {
          const b = await body(req);
          if (checkingModel)
            throw Error("Wait for the model tool check or cancel it first");
          if (currentRun) throw new Error("A response is already running");
          const session = sessionById(b.sessionId);
          const runId = b.runId ?? crypto.randomUUID();
          if (typeof runId !== "string" || !/^[0-9a-f-]{36}$/.test(runId))
            throw Error("Invalid run ID");
          if (session.messages.some((m) => m.runId === runId))
            throw Error("This message was already submitted");
          if (typeof b.prompt !== "string" || !b.prompt.trim())
            throw Error("Enter a message");
          watch(res);
          try {
            await runAgent({ ...b, runId }, publish);
          } catch (error) {
            publish({ type: "error", text: error.message });
            publish({ type: "done" });
          } finally {
            for (const reader of readers) reader.end();
            readers.clear();
          }
          return;
        }
        if (route === "/api/agent/attach" && method === "POST") {
          const { sessionId, runId } = await body(req);
          const session = sessionById(sessionId);
          if (!runId || !session.messages.some((m) => m.runId === runId))
            return json(res, 404, {
              error:
                "Connection lost before the agent confirmed this message. Check the chat before retrying.",
            });
          if (currentRun?.sessionId !== sessionId || currentRun.id !== runId) {
            // The run finished while disconnected. The client refreshes saved history.
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            return res.end('data: {"type":"done"}\n\n');
          }
          watch(res);
          res.write("data: " + JSON.stringify(currentRun.snapshot()) + "\n\n");
          return;
        }
        if (route === "/api/agent/stop" && method === "POST") {
          const { runId } = await body(req);
          if (runId && currentRun?.id !== runId)
            return json(res, 409, {
              error: "This response is no longer running.",
            });
          cancelRun();
          json(res, 200, {});
          return;
        }
        if (route === "/api/approval" && method === "POST") {
          const b = await body(req);
          approveRun(b.id, b.accept === true, b.remember);
          publish({ type: "approval-resolved", id: b.id });
          json(res, 200, {});
          return;
        }
        if (route === "/api/approvals") {
          const b = method === "POST" ? await body(req) : {};
          const sid = b.sessionId || u.searchParams.get("session");
          const workspace = sid ? sessionById(sid).workspace : state.workspace;
          if (method === "GET")
            return json(res, 200, commandSettings(workspace));
          if (method === "POST")
            return json(res, 200, updateCommandSettings(workspace, b));
        }
        if (route === "/api/proposal" && method === "POST") {
          const b = await body(req);
          const p = await applyProposal(b.id, b.accept);
          resolveReview(p.id, p.status);
          const session = sessionById(p.sessionId);
          for (const e of session.events || [])
            if (e.proposal?.id === p.id) e.proposal.status = p.status;
          persist();
          json(res, 200, p);
          return;
        }
        if (route === "/api/preview" && method === "POST") {
          const b = await body(req);
          json(res, 200, await browsePage(b.url));
          return;
        }
        json(res, 404, { error: "Not found" });
        return;
      }
      if (method !== "GET") {
        json(res, 405, { error: "Method not allowed" });
        return;
      }
      const rel =
        decodeURIComponent(route) === "/"
          ? "index.html"
          : decodeURIComponent(route).slice(1);
      const filename = path.resolve(root, "dist", rel);
      if (!filename.startsWith(path.join(root, "dist") + path.sep)) {
        json(res, 403, { error: "Invalid path" });
        return;
      }
      const content = await fs.readFile(filename);
      const ext = path.extname(filename);
      const mime =
        {
          ".html": "text/html",
          ".js": "application/javascript",
          ".css": "text/css",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
          ".png": "image/png",
          ".json": "application/json",
        }[ext] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; font-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'self'",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(content);
    } catch (e) {
      if (res.headersSent) {
        if (!res.destroyed)
          res.end(
            "data: " +
              JSON.stringify({ type: "error", text: e.message }) +
              "\n\n",
          );
      } else json(res, e.code === "ENOENT" ? 404 : 400, { error: e.message });
    }
  });
  server.on("listening", () => protectApiPort(server.address().port));
  return server;
}
export async function startServer() {
  const server = createServer();
  // The editor posts its folder right after startup; warm whichever is current then.
  setTimeout(() => warmWorkspace(state.workspace).catch(() => {}), 500).unref();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(
      Number(process.env.CRACKEDCODE_PORT ?? 4387),
      "127.0.0.1",
      resolve,
    );
  });
  return server;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const server = await startServer();
  console.log("crackedcode http://127.0.0.1:4387");
  const shutdown = async () => {
    cancelRun("shutdown");
    await stopMediaRuntime();
    await stopNativeMedia();
    libraryPauseAll();
    await stopModel();
    server.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
