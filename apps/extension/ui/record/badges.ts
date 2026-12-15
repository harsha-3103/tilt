// One colour per finding badge, used everywhere a finding is shown (demo record panel, coach tiles).
// The strong colours follow the outcome colours (cards.tsx): "pattern" is amber like a pause, "early
// sign" is sky like a reminder. The rest are grey on purpose: they are not warnings.
import type { FindingBadge } from "@tilt/core";

/** `auto` = light page with a dark mode (popup); `dark` = always-dark pages (demo, jup.ag). */
export const FINDING_BADGE: Record<FindingBadge, { auto: string; dark: string }> = {
  pattern: {
    auto: "bg-amber-100 text-amber-800 ring-amber-300 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/30",
    dark: "bg-amber-400/15 text-amber-300 ring-amber-400/30",
  },
  "early sign": {
    auto: "bg-sky-100 text-sky-800 ring-sky-300 dark:bg-sky-400/15 dark:text-sky-300 dark:ring-sky-400/30",
    dark: "bg-sky-400/15 text-sky-300 ring-sky-400/30",
  },
  "observation only": {
    auto: "bg-zinc-100 text-zinc-700 ring-zinc-300 dark:bg-zinc-500/15 dark:text-zinc-300 dark:ring-zinc-500/30",
    dark: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30",
  },
  "not enough data": {
    auto: "bg-transparent text-zinc-600 ring-zinc-300 dark:text-zinc-400 dark:ring-zinc-700",
    dark: "bg-transparent text-zinc-400 ring-zinc-700",
  },
  "no link": {
    auto: "bg-transparent text-zinc-600 ring-zinc-300 dark:text-zinc-400 dark:ring-zinc-700",
    dark: "bg-transparent text-zinc-400 ring-zinc-700",
  },
  "nothing to compare": {
    auto: "bg-transparent text-zinc-600 ring-zinc-300 dark:text-zinc-400 dark:ring-zinc-700",
    dark: "bg-transparent text-zinc-400 ring-zinc-700",
  },
};

export const BADGE_PILL = "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset";
