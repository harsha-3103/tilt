// One colour per finding badge, used everywhere a finding is shown (demo record panel, coach tiles).
// From the design system's tones (kit/tone.ts): "pattern" violet, "early sign" orange, so they never
// read as a Pause (amber) or a Reminder (sky). The rest are grey on purpose: they are not warnings.
// `auto` and `dark` are the same now (the `dark:` variant covers always-dark places); both names stay.
import type { FindingBadge } from "@tilt/core";
import { TONE, type ToneName } from "../kit/tone";

const TONE_OF: Record<FindingBadge, ToneName> = {
  pattern: "pattern",
  "early sign": "early",
  "observation only": "unreadable",
  "not enough data": "neutral",
  "no link": "neutral",
  "nothing to compare": "neutral",
};

export const FINDING_BADGE = Object.fromEntries(
  (Object.keys(TONE_OF) as FindingBadge[]).map((b) => [b, { auto: TONE[TONE_OF[b]].pill, dark: TONE[TONE_OF[b]].pill }]),
) as Record<FindingBadge, { auto: string; dark: string }>;

export const BADGE_PILL = "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset";
