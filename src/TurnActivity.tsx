import {
  Check,
  ChevronRight,
  FileCode2,
  LoaderCircle,
  AlertCircle,
} from "lucide-react";
import type { Activity, Proposal } from "./api";

export default function TurnActivity({
  activities,
  onReview,
}: {
  activities: Activity[];
  onReview: (proposal: Proposal) => void;
}) {
  const tools = activities.filter((a) => a.type === "tool");
  const running = tools.some((a) => a.status === "running");
  const incomplete = (a: Activity) =>
    ["error", "interrupted", "declined"].includes(a.status || "");
  const failed = tools.some(incomplete);
  const proposalButton = (p: Proposal) => (
    <button
      className="activity-item proposal-item"
      key={p.id}
      onClick={() => onReview(p)}
    >
      <FileCode2 size={13} />
      <span>{p.path}</span>
      <small>{p.status === "pending" ? "Review" : p.status}</small>
      <ChevronRight size={13} />
    </button>
  );
  return (
    <div className="turn-activity">
      <details className="activity-group">
        <summary>
          {running ? (
            <LoaderCircle size={13} className="spin" />
          ) : failed ? (
            <AlertCircle size={13} />
          ) : (
            <Check size={13} />
          )}
          <span>
            {running ? "Working" : "Tool calls"}
            {tools.length ? ` · ${tools.length}` : ""}
          </span>
          <ChevronRight size={13} />
        </summary>
        <div className="activity-list">
          {activities.map((a, i) =>
            a.type === "proposal" ? (
              a.proposal &&
              a.proposal.status !== "pending" &&
              proposalButton(a.proposal)
            ) : (
              <details className="tool-event" key={a.id || i}>
                <summary>
                  {a.status === "running" ? (
                    <LoaderCircle size={12} className="spin" />
                  ) : incomplete(a) ? (
                    <AlertCircle size={12} />
                  ) : (
                    <Check size={12} />
                  )}
                  <span>{a.name?.replaceAll("_", " ")}</span>
                  <ChevronRight size={12} />
                </summary>
                <pre>
                  {a.arguments && `Arguments\n${a.arguments}\n\n`}
                  {a.status === "running"
                    ? "Running"
                    : JSON.stringify(a.result, null, 2) || a.status}
                </pre>
              </details>
            ),
          )}
        </div>
      </details>
      {activities
        .filter((a) => a.proposal?.status === "pending")
        .map((a) => proposalButton(a.proposal!))}
    </div>
  );
}
