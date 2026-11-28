// Durable task evidence and write-ahead checkpoints for reviewed edits. Never uses git reset.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { state, persist, dataDir, sessionById } from "./state.mjs";
import { readFile, resolveFile, saveFile, hash } from "./workspace.mjs";
const valid = (id) => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id);
const journal = (id) => {
  if (!valid(id)) throw Error("Invalid task");
  return path.join(dataDir, "checkpoints", id + ".json");
};
async function readJournal(id) {
  try {
    return JSON.parse(await fs.readFile(journal(id), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { changes: [] };
    throw e;
  }
}
async function writeJournal(id, data) {
  const file = journal(id);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600 });
  await fs.rename(temp, file);
}
export function findTask(id) {
  for (const session of state.sessions) {
    const task = session.tasks?.find((t) => t.id === id);
    if (task) return { session, task };
  }
  throw Error("Task not found");
}
export function beginTask(
  session,
  { resumeTaskId, objective, modelId, turnId },
) {
  session.tasks ||= [];
  let task;
  if (resumeTaskId) {
    task = session.tasks.find((t) => t.id === resumeTaskId);
    if (!task || task.status === "rolled-back")
      throw Error("Task cannot be resumed");
  } else {
    task = {
      id: randomUUID(),
      objective,
      modelId,
      status: "running",
      createdAt: Date.now(),
      turnIds: [],
      plan: [],
      changes: [],
      checks: [],
      evidence: [],
    };
    session.tasks.push(task);
  }
  task.status = "running";
  task.modelId = modelId;
  task.updatedAt = Date.now();
  task.turnIds.push(turnId);
  persist();
  return task;
}
export function notifyTask(run) {
  if (run.task) {
    run.task.updatedAt = Date.now();
    persist();
    run.notifyTask?.();
  }
}
export function taskMemory(task, maxChars = 15000) {
  const checks = task.checks
    .slice(-3)
    .reverse()
    .map((c) => ({
      command: c.command,
      status: c.status,
      exitCode: c.exitCode,
      stale: c.stale,
      output: c.output?.slice(-Math.min(1800, Math.floor(maxChars * 0.18))),
    }));
  return `Saved task ${task.id}: ${task.objective.slice(0, 1800)}\nPlan (model notes, not verified facts): ${JSON.stringify(task.plan.slice(-12).map((s) => s.slice(0, 160)))}\nLatest checks first (actual command results): ${JSON.stringify(checks)}\nReviewed changes: ${JSON.stringify(task.changes.slice(-20).map((c) => ({ path: c.path, status: c.status, hash: c.afterHash, rollbackBlocked: c.rollbackBlocked })))}\nObserved files: ${JSON.stringify(task.evidence.slice(-8))}\nResume from current disk contents. Initial project excerpts may be stale; re-read files before edits. Expired reviews and command approvals are not authorization to execute them again.`.slice(
    0,
    maxChars,
  );
}

export function rememberObservation(run, name, args, output) {
  if (!run.task) return;
  if (name === "read_file" && !output.error) {
    const item = {
      path: args.path,
      hash: output.hash || hash(output.content),
      observedAt: Date.now(),
    };
    run.task.evidence = run.task.evidence.filter((e) => e.path !== args.path);
    run.task.evidence.push(item);
    run.task.evidence = run.task.evidence.slice(-30);
  }
  notifyTask(run);
}
export async function prepareCheckpoint(taskId, proposal) {
  const { task } = findTask(taskId),
    data = await readJournal(taskId);
  let change = data.changes.find((c) => c.path === proposal.path);
  if (!change) {
    change = {
      path: proposal.path,
      before: proposal.before,
      beforeHash: proposal.expectedHash,
      ownedHashes: [],
      createdDirs: [],
    };
    if (proposal.before === null) {
      let dir = path.dirname(proposal.path);
      while (dir !== ".") {
        try {
          await fs.access(
            await resolveFile(proposal.workspace, dir, {
              create: true,
              agent: true,
            }),
          );
          break;
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
          change.createdDirs.push(dir);
          dir = path.dirname(dir);
        }
      }
    }
    data.changes.push(change);
  } else if (
    change.afterHash !== proposal.expectedHash &&
    change.beforeHash !== proposal.expectedHash
  )
    change.rollbackBlocked =
      "This file contains intervening edits; restore individual changes manually";
  change.afterHash = hash(proposal.after);
  change.ownedHashes = [
    ...new Set([...change.ownedHashes, change.afterHash]),
  ].slice(-50);
  change.phase = "prepared";
  await writeJournal(taskId, data);
  const metadata = {
    path: change.path,
    beforeHash: change.beforeHash,
    afterHash: change.afterHash,
    status: "prepared",
    rollbackBlocked: change.rollbackBlocked,
  };
  task.changes = task.changes.filter((c) => c.path !== change.path);
  task.changes.push(metadata);
  for (const c of task.checks) c.stale = true;
  persist();
}
export async function commitCheckpoint(taskId, proposal) {
  const { task } = findTask(taskId),
    data = await readJournal(taskId),
    change = data.changes.find((c) => c.path === proposal.path);
  if (change) {
    change.phase = "applied";
    await writeJournal(taskId, data);
    task.changes.find((c) => c.path === change.path).status = "applied";
    persist();
  }
}
async function current(root, name) {
  try {
    return await readFile(root, name, true);
  } catch (e) {
    if (e.code === "ENOENT") {
      await resolveFile(root, name, { create: true, agent: true });
      return { content: null, hash: null };
    }
    throw e;
  }
}
let mutating = false;
export async function rollbackTask(id) {
  if (mutating) throw Error("A checkpoint operation is already running");
  mutating = true;
  let lock;
  try {
    const { task, session } = findTask(id),
      data = await readJournal(id);
    if (!data.changes.length) throw Error("No reviewed edits to restore");
    const lockPath = path.join(dataDir, "checkpoint.lock");
    try {
      lock = await fs.open(lockPath, "wx");
      await lock.writeFile(String(process.pid));
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const pid = Number(await fs.readFile(lockPath, "utf8"));
      try {
        process.kill(pid, 0);
        throw Error("Another window is restoring a checkpoint");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      await fs.unlink(lockPath);
      lock = await fs.open(lockPath, "wx");
      await lock.writeFile(String(process.pid));
    }
    const targets = [];
    for (const c of data.changes) {
      const f = await current(session.workspace, c.path);
      if (
        c.rollbackBlocked ||
        (f.hash !== c.beforeHash && !c.ownedHashes.includes(f.hash))
      ) {
        for (const check of task.checks) check.stale = true;
        task.verification = "unverified";
        persist();
        throw Error(
          "Rollback conflict: " +
            c.path +
            ". " +
            (c.rollbackBlocked ||
              "File changed after the agent edit. No files were restored."),
        );
      }
      targets.push({ change: c, file: f });
    }
    task.status = "rolling-back";
    task.verification = "unverified";
    for (const check of task.checks) check.stale = true;
    task.rollback = {
      status: "restoring",
      restored: [],
      startedAt: Date.now(),
    };
    persist();
    for (const { change: c, file: f } of targets) {
      if (f.hash !== c.beforeHash) {
        if (c.before === null) {
          const target = await resolveFile(session.workspace, c.path, {
            agent: true,
          });
          if ((await readFile(session.workspace, c.path, true)).hash !== f.hash)
            throw Error("File changed during rollback: " + c.path);
          await fs.unlink(target);
        } else await saveFile(session.workspace, c.path, c.before, f.hash);
      }
      task.rollback.restored.push(c.path);
      persist();
    }
    for (const c of data.changes)
      for (const dir of c.createdDirs || [])
        await fs
          .rmdir(
            await resolveFile(session.workspace, dir, {
              create: true,
              agent: true,
            }),
          )
          .catch((e) => {
            if (!["ENOTEMPTY", "ENOENT"].includes(e.code)) throw e;
          });
    for (const change of task.changes) change.status = "restored";
    task.rollback.status = "complete";
    task.status = "rolled-back";
    for (const check of task.checks) check.stale = true;
    task.updatedAt = Date.now();
    persist();
    return task;
  } catch (e) {
    for (const session of state.sessions)
      for (const task of session.tasks || [])
        if (task.id === id && task.rollback?.status === "restoring") {
          task.status = "rollback-interrupted";
          task.rollback.status = "interrupted";
          task.rollback.error = e.message;
          persist();
        }
    throw e;
  } finally {
    if (lock) {
      await lock.close();
      await fs.unlink(path.join(dataDir, "checkpoint.lock")).catch(() => {});
    }
    mutating = false;
  }
}
export function finishTask(task, status) {
  task.status = status;
  task.updatedAt = Date.now();
  persist();
}
export async function inspectTask(id) {
  const { task, session } = findTask(id),
    data = await readJournal(id);
  for (const c of data.changes) {
    const f = await current(session.workspace, c.path),
      metadata = task.changes.find((v) => v.path === c.path);
    if (metadata && task.status !== "rolled-back")
      metadata.status =
        f.hash === c.beforeHash
          ? "restored"
          : c.ownedHashes.includes(f.hash)
            ? "applied"
            : "conflict";
  }
  if (task.checks.some((c) => c.status === "passed" && !c.stale)) {
    const { indexProject } = await import("./project.mjs");
    const digest = (await indexProject(session.workspace)).digest;
    for (const c of task.checks)
      if (c.status === "passed" && c.projectDigest !== digest) c.stale = true;
  }
  persist();
  return task;
}
