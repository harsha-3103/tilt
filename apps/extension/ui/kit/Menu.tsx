// The "⋯" menu: a small floating panel under its button. Closes on Escape, on a click outside, and
// after an item runs. Items can be plain actions or a switch (Demo mode).
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { IconButton } from "./Button";

export type MenuItem =
  | { kind: "action"; label: string; hint?: string; onSelect: () => void }
  | { kind: "switch"; label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void };

export function Menu({ items, label = "More", icon }: { items: MenuItem[]; label?: string; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <IconButton label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {icon ?? (
          <svg viewBox="0 0 16 16" className="size-4" aria-hidden="true">
            <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
            <circle cx="8" cy="8" r="1.3" fill="currentColor" />
            <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
          </svg>
        )}
      </IconButton>
      {open && (
        <div id={id} role="menu" className="tilt-enter absolute right-0 top-9 z-50 w-60 rounded-xl border border-line bg-raised p-1 shadow-float">
          {items.map((it) =>
            it.kind === "switch" ? (
              <button
                key={it.label}
                type="button"
                role="menuitemcheckbox"
                aria-checked={it.checked}
                onClick={() => it.onChange(!it.checked)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-sunken"
              >
                <span>
                  <span className="block text-body font-semibold text-ink">{it.label}</span>
                  {it.hint && <span className="block text-xs text-muted">{it.hint}</span>}
                </span>
                <Switch on={it.checked} />
              </button>
            ) : (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  it.onSelect();
                }}
                className="flex w-full flex-col rounded-lg px-3 py-2 text-left hover:bg-sunken"
              >
                <span className="text-body font-semibold text-ink">{it.label}</span>
                {it.hint && <span className="text-xs text-muted">{it.hint}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** The look of an on/off switch (the button around it carries the state for screen readers). */
export function Switch({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors duration-150 ${on ? "bg-accent-600" : "bg-line-strong"}`}>
      <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow-soft transition-transform duration-150 ease-tilt motion-reduce:transition-none ${on ? "translate-x-[18px]" : "translate-x-0.5"}`} />
    </span>
  );
}
