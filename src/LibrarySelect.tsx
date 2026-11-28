import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check } from "lucide-react";
type Option = {
  value: string;
  label: ReactNode;
  text: string;
  disabled: boolean;
};
const text = (node: ReactNode): string =>
  Children.toArray(node)
    .map((n) =>
      typeof n === "string" || typeof n === "number"
        ? String(n)
        : isValidElement<{ children?: ReactNode }>(n)
          ? text(n.props.children)
          : "",
    )
    .join("");
function optionsOf(children: ReactNode): Option[] {
  return Children.toArray(children).flatMap((n) => {
    if (
      !isValidElement<{
        children?: ReactNode;
        value?: string;
        disabled?: boolean;
      }>(n)
    )
      return [];
    if (n.type === Fragment) return optionsOf(n.props.children);
    return [
      {
        value: String(n.props.value ?? text(n.props.children)),
        label: n.props.children,
        text: text(n.props.children),
        disabled: !!n.props.disabled,
      },
    ];
  });
}
export default function LibrarySelect({
  value,
  onChange,
  children,
  disabled = false,
  "aria-label": label,
}: {
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  children: ReactNode;
  disabled?: boolean;
  "aria-label": string;
}) {
  const options = useMemo(() => optionsOf(children), [children]),
    id = useId(),
    button = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null),
    [open, setOpen] = useState(false),
    [active, setActive] = useState(0),
    [position, setPosition] = useState<React.CSSProperties>({}),
    typed = useRef({ value: "", at: 0 });
  const selected = options.findIndex((o) => o.value === value),
    current = options[selected];
  function place() {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(Math.max(r.width, 220), innerWidth - 16),
      below = innerHeight - r.bottom - 12,
      above = r.top - 12,
      down = below >= 150 || below >= above;
    setPosition({
      left: Math.max(8, Math.min(r.left, innerWidth - width - 8)),
      width,
      maxHeight: Math.max(60, Math.min(320, down ? below : above)),
      ...(down ? { top: r.bottom + 4 } : { bottom: innerHeight - r.top + 4 }),
    });
  }
  function show(index = selected) {
    if (disabled) return;
    setActive(index >= 0 ? index : options.findIndex((o) => !o.disabled));
    place();
    setOpen(true);
  }
  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange({ target: { value: option.value } });
    setOpen(false);
    button.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (
        !button.current?.contains(e.target as Node) &&
        !menu.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    const visibility = () => {
      if (document.hidden) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", place, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("resize", place);
    };
  }, [open]);
  useEffect(() => {
    if (open)
      menu.current
        ?.querySelector(`[data-index="${active}"]`)
        ?.scrollIntoView({ block: "nearest" });
  }, [open, active]);
  function key(e: React.KeyboardEvent) {
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      if (!open) {
        show();
        return;
      }
      let next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? options.length - 1
            : (active + (e.key === "ArrowUp" ? -1 : 1) + options.length) %
              options.length;
      for (let n = 0; n < options.length && options[next]?.disabled; n++)
        next =
          (next + (e.key === "ArrowUp" ? -1 : 1) + options.length) %
          options.length;
      setActive(next);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open ? choose(active) : show();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Tab") setOpen(false);
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const now = Date.now();
      typed.current = {
        value:
          (now - typed.current.at < 700 ? typed.current.value : "") +
          e.key.toLowerCase(),
        at: now,
      };
      const match = options.findIndex(
        (o) =>
          !o.disabled && o.text.toLowerCase().startsWith(typed.current.value),
      );
      if (match >= 0) {
        e.preventDefault();
        open ? setActive(match) : show(match);
      }
    }
  }
  return (
    <span className="library-select">
      <button
        ref={button}
        type="button"
        role="combobox"
        className="library-select-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        disabled={disabled}
        data-value={value}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={key}
      >
        <span>{current?.label || "Choose"}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            id={id}
            ref={menu}
            role="listbox"
            aria-label={label}
            className="library-select-menu"
            style={position}
          >
            {options.map((option, i) => (
              <div
                id={`${id}-${i}`}
                key={option.value}
                role="option"
                aria-selected={option.value === value}
                aria-disabled={option.disabled || undefined}
                className={
                  (active === i ? "active " : "") +
                  (option.disabled ? "disabled" : "")
                }
                data-value={option.value}
                data-index={i}
                onPointerDown={(e) => e.preventDefault()}
                onMouseMove={() => !option.disabled && setActive(i)}
                onClick={() => choose(i)}
              >
                <span>{option.label}</span>
                {option.value === value ? (
                  <Check size={13} aria-hidden="true" />
                ) : (
                  <span className="library-option-space" />
                )}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </span>
  );
}
