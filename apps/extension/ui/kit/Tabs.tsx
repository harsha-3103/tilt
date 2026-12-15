// Tabs and sub-tabs: one segmented control with a sliding highlight. Arrow keys move between tabs
// (the ARIA tabs pattern); the selected one is the only one in the tab order.
import type { KeyboardEvent } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: string;
}

export function Tabs<T extends string>({ items, value, onChange, label, size = "md", className = "" }: { items: readonly TabItem<T>[]; value: T; onChange: (id: T) => void; label: string; size?: "md" | "sm"; className?: string }) {
  const index = Math.max(0, items.findIndex((i) => i.id === value));
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = items[(index + step + items.length) % items.length]!;
    onChange(next.id);
    (e.currentTarget.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKey} className={`relative grid rounded-lg bg-sunken p-0.5 ${className}`} style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {/* The highlight slides under the selected tab. */}
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0.5 rounded-md bg-surface shadow-soft ring-1 ring-line transition-transform duration-200 ease-tilt motion-reduce:transition-none dark:bg-raised"
        style={{ width: `calc((100% - 4px) / ${items.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          data-tab={t.id}
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={`relative z-10 rounded-md font-semibold transition-colors duration-150 ${size === "sm" ? "py-1 text-xs" : "py-1.5 text-body"} ${t.id === value ? "text-ink" : "text-faint hover:text-ink"}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
