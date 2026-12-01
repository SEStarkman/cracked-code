import { ChevronRight } from "lucide-react";
import type { CodingTask } from "./api";
export default function TaskPanel({
  task,
  busy,
  onResume,
  onRollback,
}: {
  task: CodingTask;
  busy: boolean;
  onResume: (id: string) => void;
  onRollback: (id: string) => void;
}) {
  const status = task.status.replaceAll("-", " "),
    last = task.checks.at(-1);
  return (
    <details className="coding-task" aria-label="Coding task">
      <summary>
        <span className="task-label">
          <ChevronRight size={12} className="task-chevron" />
          Task · {status}
        </span>
        <span>
          {task.changes.length} {task.changes.length === 1 ? "file" : "files"}
          {last ? ` · ${last.stale ? "checks stale" : last.status}` : ""}
        </span>
      </summary>
      <div className="task-content">
        <p>{task.objective}</p>
        {task.plan.length > 0 && (
          <ul className="task-plan">
            {task.plan.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ul>
        )}
        {task.context && (
          <div className="task-budget">
            Context {task.context.inputTokens.toLocaleString()} /{" "}
            {task.context.contextTokens.toLocaleString()} tokens ·{" "}
            {task.context.outputTokens.toLocaleString()} reserved for output
          </div>
        )}
        <details>
          <summary>
            Project context · {task.index?.files || 0} files
            {task.index?.limited ? " · scan limited" : ""}
          </summary>
          {task.contextFiles?.map((f) => (
            <button
              className="task-file"
              key={f.path}
              onClick={() =>
                window.crackedcodeWorkbench?.post({
                  command: "open-file",
                  path: f.path,
                })
              }
            >
              {f.path}:{f.line}
            </button>
          ))}
        </details>
        {task.changes.length > 0 && (
          <ul className="task-changes">
            {task.changes.map((c) => (
              <li key={c.path}>
                <span>{c.path}</span>
                <span title={c.rollbackBlocked}>{c.status}</span>
              </li>
            ))}
          </ul>
        )}
        {task.checks.map((c) => (
          <details className={"task-check " + c.status} key={c.id}>
            <summary>
              {c.stale ? "Stale · " : ""}
              {c.status} · {c.command}
            </summary>
            <pre>{c.output || "No command result"}</pre>
          </details>
        ))}
        {task.rollback?.error && <div role="alert">{task.rollback.error}</div>}
        <div className="task-actions">
          {task.status !== "rolled-back" &&
            task.status !== "running" &&
            task.rollback?.status !== "interrupted" && (
              <button disabled={busy} onClick={() => onResume(task.id)}>
                Resume task
              </button>
            )}
          {task.changes.length > 0 && task.status !== "rolled-back" && (
            <button
              disabled={busy || task.status === "running"}
              onClick={() => onRollback(task.id)}
            >
              {task.rollback?.status === "interrupted"
                ? "Resume rollback"
                : "Rollback task"}
            </button>
          )}
        </div>
      </div>
    </details>
  );
}
