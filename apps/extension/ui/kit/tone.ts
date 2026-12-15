// The status colours, one meaning each, light and dark in one class string (the `dark:` variant also
// covers the always-dark places, see theme.css). Every badge, dot and pill in the app reads from here.
import type { Outcome, VerdictKind } from "@tilt/core";

export type ToneName = "remind" | "pause" | "block" | "pass" | "unreadable" | "pattern" | "early" | "neutral" | "accent";

export interface ToneClasses {
  /** Coloured text (a label, a number). */
  text: string;
  /** A small solid dot. */
  dot: string;
  /** Soft fill + ring, for a pill. */
  pill: string;
  /** A thin coloured ring around a card. */
  ring: string;
  /** The SVG stroke colour (for rings and sparklines). */
  stroke: string;
}

export const TONE: Record<ToneName, ToneClasses> = {
  remind: {
    text: "text-sky-700 dark:text-sky-300",
    dot: "bg-sky-500 dark:bg-sky-400",
    pill: "bg-sky-500/10 text-sky-800 ring-sky-500/25 dark:bg-sky-400/15 dark:text-sky-300 dark:ring-sky-400/30",
    ring: "ring-sky-400/40",
    stroke: "stroke-sky-500 dark:stroke-sky-400",
  },
  pause: {
    text: "text-amber-700 dark:text-amber-300",
    dot: "bg-amber-500 dark:bg-amber-400",
    pill: "bg-amber-500/10 text-amber-800 ring-amber-500/25 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/30",
    ring: "ring-amber-400/40",
    stroke: "stroke-amber-500 dark:stroke-amber-400",
  },
  block: {
    text: "text-red-700 dark:text-red-400",
    dot: "bg-red-500",
    pill: "bg-red-500/10 text-red-700 ring-red-500/25 dark:bg-red-500/15 dark:text-red-300 dark:ring-red-500/30",
    ring: "ring-red-500/40",
    stroke: "stroke-red-500",
  },
  pass: {
    text: "text-emerald-700 dark:text-emerald-400",
    dot: "bg-emerald-500 dark:bg-emerald-400",
    pill: "bg-emerald-500/10 text-emerald-800 ring-emerald-500/25 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/30",
    ring: "ring-emerald-400/40",
    stroke: "stroke-emerald-500 dark:stroke-emerald-400",
  },
  unreadable: {
    text: "text-zinc-700 dark:text-zinc-300",
    dot: "bg-zinc-400",
    pill: "bg-zinc-500/10 text-zinc-700 ring-zinc-500/25 dark:bg-zinc-500/15 dark:text-zinc-300 dark:ring-zinc-500/30",
    ring: "ring-zinc-500/40",
    stroke: "stroke-zinc-400",
  },
  pattern: {
    text: "text-violet-700 dark:text-violet-300",
    dot: "bg-violet-500 dark:bg-violet-400",
    pill: "bg-violet-500/10 text-violet-800 ring-violet-500/25 dark:bg-violet-400/15 dark:text-violet-300 dark:ring-violet-400/30",
    ring: "ring-violet-400/40",
    stroke: "stroke-violet-500 dark:stroke-violet-400",
  },
  early: {
    text: "text-orange-700 dark:text-orange-300",
    dot: "bg-orange-500 dark:bg-orange-400",
    pill: "bg-orange-500/10 text-orange-800 ring-orange-500/25 dark:bg-orange-400/15 dark:text-orange-300 dark:ring-orange-400/30",
    ring: "ring-orange-400/40",
    stroke: "stroke-orange-500 dark:stroke-orange-400",
  },
  neutral: {
    text: "text-muted",
    dot: "bg-zinc-400",
    pill: "bg-transparent text-muted ring-line-strong",
    ring: "ring-line",
    stroke: "stroke-zinc-400",
  },
  accent: {
    text: "text-accent-600 dark:text-accent-400",
    dot: "bg-accent-500",
    pill: "bg-accent-500/10 text-accent-700 ring-accent-500/25 dark:bg-accent-400/15 dark:text-accent-300 dark:ring-accent-400/30",
    ring: "ring-accent-400/40",
    stroke: "stroke-accent-500 dark:stroke-accent-400",
  },
};

/** A checker outcome -> its tone and its one name. */
export const VERDICT: Record<VerdictKind, { tone: ToneName; label: string }> = {
  remind: { tone: "remind", label: "Reminder" },
  pause: { tone: "pause", label: "Paused" },
  block: { tone: "block", label: "Blocked" },
  pass: { tone: "pass", label: "Allowed" },
  unreadable: { tone: "unreadable", label: "Couldn't read this trade" },
};

/** A rule's strength (what it does when it fires) -> tone and the word on its pill. */
export const STRENGTH: Record<Outcome, { tone: ToneName; label: string }> = {
  remind: { tone: "remind", label: "Remind" },
  pause: { tone: "pause", label: "Pause" },
  block: { tone: "block", label: "Block" },
};
