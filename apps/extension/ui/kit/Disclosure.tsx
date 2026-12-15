// Things that open and close: a Disclosure (a header line that reveals more) and an expandable Row.
// Both animate their height with the grid 0fr -> 1fr trick (theme.css .tilt-collapse): no measuring,
// no layout jump, and instant under reduced motion. The closed content stays out of the tab order.
import { useId, useState, type ReactNode } from "react";

export function Chevron({ open, className = "" }: { open: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3.5 shrink-0 text-faint transition-transform duration-200 ease-tilt motion-reduce:transition-none ${open ? "rotate-180" : ""} ${className}`}>
      <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The animated body under any toggle. */
export function Collapse({ open, id, children }: { open: boolean; id?: string; children: ReactNode }) {
  return (
    <div id={id} className="tilt-collapse" data-open={open} inert={!open || undefined}>
      <div>{children}</div>
    </div>
  );
}

/** A header line (title + one-line summary) that opens to reveal more. Closed by default. */
export function Disclosure({
  title,
  summary,
  defaultOpen = false,
  className = "",
  children,
}: {
  title: ReactNode;
  summary?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className={`rounded-xl border border-line bg-surface ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors duration-150 hover:bg-sunken/60"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold text-faint">{title}</span>
          {summary && <span className="mt-0.5 block truncate text-body text-ink">{summary}</span>}
        </span>
        <Chevron open={open} />
      </button>
      <Collapse open={open} id={id}>
        <div className="px-4 pb-4">{children}</div>
      </Collapse>
    </section>
  );
}

/** One list row that expands in place. The header is the whole button; `detail` is what opens. */
export function ExpandRow({ head, detail, open, onToggle, className = "" }: { head: ReactNode; detail: ReactNode; open: boolean; onToggle: () => void; className?: string }) {
  const id = useId();
  return (
    <li className={`list-none ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 hover:bg-sunken ${open ? "bg-sunken/70" : ""}`}
      >
        <span className="min-w-0 flex-1">{head}</span>
        <Chevron open={open} />
      </button>
      <Collapse open={open} id={id}>
        <div className="px-3 pb-3 pt-1">{detail}</div>
      </Collapse>
    </li>
  );
}
