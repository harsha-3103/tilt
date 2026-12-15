// The brand: the mark (a bold rounded T tilted -12 degrees, yellow on near-black) and the small wordmark.
// public/icon.svg is the same drawing; scripts/icons.mjs renders the toolbar PNGs from it.
import { APP_NAME } from "@tilt/core/name";

/** The UI accent as a hex value, for places that can't use the CSS theme. (The mark has its own colours below.) */
export const ACCENT_HEX = "#4f46e5";
export const MARK_YELLOW = "#F5C542";
export const MARK_BLACK = "#121212";

export function Mark({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" className={`shrink-0 ${className}`} aria-hidden="true">
      <rect width="128" height="128" rx="28" fill={MARK_BLACK} />
      <path d="M34 42 H94 M64 42 V98" transform="rotate(-12 64 64)" fill="none" stroke={MARK_YELLOW} strokeWidth="20" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The mark and the name, small. `className` sets the text size and colour. */
export function Wordmark({ className = "text-sm" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-semibold tracking-tight ${className}`}>
      <Mark className="size-[1.15em]" />
      {APP_NAME}
    </span>
  );
}
