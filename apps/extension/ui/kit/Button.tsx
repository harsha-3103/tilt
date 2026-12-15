// The app's buttons: three kinds, one look everywhere. Pressed state comes from :active (a small
// scale-down), so every press gives feedback before the result arrives. `busy` keeps the width and
// shows a spinner, so the layout never jumps.
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonKind = "primary" | "secondary" | "quiet" | "danger";

const BASE =
  "inline-flex select-none items-center justify-center gap-1.5 rounded-lg font-semibold transition duration-150 ease-tilt active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none motion-reduce:active:scale-100";

export const BUTTON: Record<ButtonKind, string> = {
  primary: "bg-accent-600 text-white shadow-soft hover:bg-accent-700 dark:hover:bg-accent-500",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-sunken",
  quiet: "text-muted hover:bg-sunken hover:text-ink",
  danger: "border border-red-500/30 text-red-700 hover:bg-red-500/10 dark:text-red-300",
};

const SIZE = { sm: "h-7 px-2.5 text-xs", md: "h-9 px-3.5 text-body" } as const;

/** The class string, for the rare place that needs a button look on something else (a link). */
export function buttonClass(kind: ButtonKind = "secondary", size: keyof typeof SIZE = "md", extra = "") {
  return `${BASE} ${BUTTON[kind]} ${SIZE[size]} ${extra}`;
}

export function Button({
  kind = "secondary",
  size = "md",
  busy = false,
  block = false,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind; size?: keyof typeof SIZE; busy?: boolean; block?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-busy={busy || undefined} {...rest} disabled={rest.disabled || busy} className={buttonClass(kind, size, `${block ? "w-full" : ""} ${className}`)}>
      {busy && <Spinner />}
      {children}
    </button>
  );
}

/** A square icon button (side panel, menu, close). `label` is required: it's the only name a screen reader gets. */
export function IconButton({ label, className = "", children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition duration-150 ease-tilt hover:bg-sunken hover:text-ink active:scale-95 motion-reduce:active:scale-100 ${className}`}
    >
      {children}
    </button>
  );
}

export function Spinner({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`animate-spin motion-reduce:animate-none ${className}`}>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** Close ×, always top-right of whatever holds it. */
export function CloseButton({ onClick, label = "Close" }: { onClick: () => void; label?: string }) {
  return (
    <IconButton label={label} onClick={onClick} className="-mr-1.5 -mt-1 size-7">
      <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      </svg>
    </IconButton>
  );
}
