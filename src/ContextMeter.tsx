import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { ContextMode, ContextProfile, ContextBudget } from "./api";

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const limits = {
  memory:
    "Limited by memory. Close other apps and reselect a mode to recalculate.",
  metadata:
    "The model is missing context or cache details. Using a conservative estimate.",
  runtime: "The runtime reported a smaller window.",
};

export default function ContextMeter({
  profile,
  mode,
  usage,
  busy,
  onSelect,
}: {
  profile?: ContextProfile;
  mode: ContextMode;
  usage?: ContextBudget;
  busy: boolean;
  onSelect: (mode: ContextMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const capacity = profile ?? usage;
  const tokens = capacity?.contextTokens;
  const counts = usage?.contextTokens === tokens ? usage : undefined;
  const fraction = counts && tokens ? counts.inputTokens / tokens : 0;
  const label = tokens
    ? (counts ? counts.inputTokens.toLocaleString() + " / " : "") +
      tokens.toLocaleString() +
      " tokens"
    : "Context window";
  return (
    <div
      className="context-meter"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={button}
        aria-label={tokens ? "Context window · " + label : label}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={label}
      >
        <span
          className="context-gauge"
          aria-hidden="true"
          style={{
            background:
              "conic-gradient(" +
              (fraction >= 0.9 ? "#efb967" : "#8dc7ff") +
              " " +
              fraction * 100 +
              "%, #525252 0)",
          }}
        />
        {counts?.removedMessages ? "Compacted · " : null}
        {tokens
          ? (counts ? compact.format(counts.inputTokens) + " / " : "") +
            compact.format(tokens)
          : "Context"}
        <ChevronDown size={11} />
      </button>
      {open && (
        <section className="context-details" aria-label="Context settings">
          <strong>Context window</strong>
          {tokens && (
            <div>
              {!profile ? "Last request · " : ""}
              {label}
            </div>
          )}
          {counts && (
            <div>
              {counts.outputTokens.toLocaleString()} reserved for output
            </div>
          )}
          {!!counts?.removedMessages && (
            <div>
              {counts.removedMessages} earlier messages compacted. Full chat
              saved.
            </div>
          )}
          {capacity?.contextLimit && (
            <div>
              {capacity.maxContextTokens
                ? "Model maximum " +
                  capacity.maxContextTokens.toLocaleString() +
                  ". "
                : ""}
              {limits[capacity.contextLimit]}
            </div>
          )}
          <div role="group" aria-label="Context mode">
            {(["auto", "maximum"] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={(profile?.contextMode ?? mode) === value}
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  onSelect(value);
                }}
              >
                {value === "auto" ? "Auto" : "Maximum"}
              </button>
            ))}
          </div>
          <small>
            Auto budgets up to 80% of RAM, Maximum up to 90%. Changing modes
            reloads the model.
          </small>
        </section>
      )}
    </div>
  );
}
