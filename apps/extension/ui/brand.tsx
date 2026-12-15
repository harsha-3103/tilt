// The brand: the mark (a tilted bar on a pivot, in the accent colour) and the small wordmark.
// public/icon.svg is the same drawing; scripts/icons.mjs renders the toolbar PNGs from it.
import { APP_NAME } from "@tilt/core/name";

/** The accent as a hex value, for places that can't use the CSS theme (SVG files, PNG icons). */
export const ACCENT_HEX = "#4f46e5";

export function Mark({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" className={`shrink-0 ${className}`} aria-hidden="true">
      <rect width="128" height="128" rx="30" fill={ACCENT_HEX} />
      <path d="M28 64 L100 42" stroke="#fff" strokeWidth="14" strokeLinecap="round" />
      <path d="M64 66 L50 94 L78 94 Z" fill="#fff" stroke="#fff" strokeWidth="6" strokeLinejoin="round" />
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
