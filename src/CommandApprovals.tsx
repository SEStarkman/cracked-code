import { useEffect, useState } from "react";
import { X, Plus, RotateCcw } from "lucide-react";
import { api, post } from "./api";

export type CommandSettings = {
  workspace: string;
  autoRun: boolean;
  denylist: string[];
  commands: string[];
  prefixes: string[];
};

// Remembered command approvals for one workspace.
export default function CommandApprovals({
  sessionId,
  onClose,
}: {
  sessionId?: string;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<CommandSettings | null>(null),
    [deny, setDeny] = useState(""),
    [error, setError] = useState("");
  const query = sessionId ? "?session=" + encodeURIComponent(sessionId) : "";
  useEffect(() => {
    api<CommandSettings>("/approvals" + query)
      .then(setSettings)
      .catch((e) => setError(e.message));
  }, [query]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  async function change(update: Record<string, unknown>) {
    try {
      setError("");
      setSettings(await post("/approvals", { sessionId, ...update }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const remembered = settings
    ? [
        ...settings.prefixes.map((value) => ({ kind: "prefix", value })),
        ...settings.commands.map((value) => ({ kind: "command", value })),
      ]
    : [];
  return (
    <div
      className="approvals-panel"
      role="dialog"
      aria-label="Command approvals"
    >
      <div className="approvals-heading">
        <strong>Command approvals</strong>
        <button
          className="icon-button"
          title="Close"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={14} />
        </button>
      </div>
      {settings && (
        <>
          <small className="approvals-workspace" title={settings.workspace}>
            {settings.workspace.replace(/^\/Users\/[^/]+/, "~")}
          </small>
          <label className="approvals-toggle">
            <input
              type="checkbox"
              checked={settings.autoRun}
              onChange={(e) => change({ autoRun: e.target.checked })}
            />
            Auto-run commands
          </label>
          <small className="approvals-note">
            Chained, redirected and denied commands still ask.
          </small>
          <div className="approvals-section">Allowed</div>
          {remembered.length ? (
            <ul className="approvals-list">
              {remembered.map((r) => (
                <li key={r.kind + r.value}>
                  <code>
                    {r.value}
                    {r.kind === "prefix" ? " …" : ""}
                  </code>
                  <button
                    className="icon-button"
                    title="Revoke"
                    aria-label={"Revoke " + r.value}
                    onClick={() => change({ revoke: r })}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <small className="approvals-empty">None</small>
          )}
          <div className="approvals-section">
            Denylist
            <button
              className="icon-button"
              title="Restore default denylist"
              aria-label="Restore default denylist"
              onClick={() => change({ resetDenylist: true })}
            >
              <RotateCcw size={12} />
            </button>
          </div>
          <div className="approvals-chips">
            {settings.denylist.map((d) => (
              <span key={d}>
                {d}
                <button
                  title={"Remove " + d}
                  aria-label={"Remove " + d}
                  onClick={() =>
                    change({
                      denylist: settings.denylist.filter((x) => x !== d),
                    })
                  }
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
          <form
            className="approvals-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!deny.trim()) return;
              change({ denylist: [...settings.denylist, deny.trim()] });
              setDeny("");
            }}
          >
            <input
              value={deny}
              placeholder="Add command"
              aria-label="Add to denylist"
              onChange={(e) => setDeny(e.target.value)}
            />
            <button className="icon-button" title="Add" aria-label="Add">
              <Plus size={13} />
            </button>
          </form>
        </>
      )}
      {error && <small className="approvals-error">{error}</small>}
    </div>
  );
}
