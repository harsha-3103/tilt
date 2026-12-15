// "About 5 days ago": how the coach and the chat talk about time. Never an exact minute count:
// a trader reading "47 minutes" hears precision the data doesn't have (records lag, clocks drift),
// and a minute count invites arguing with the number instead of the habit.
// Used by the server (the coach's CONTEXT) and the extension (activity timelines), so both say the same.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** A past moment in words, from `now`. A moment in the future (clock skew) reads as "just now". */
export function relativeAgo(at: number, now: number): string {
  const d = now - at;
  if (d < HOUR) return "within the last hour";
  if (d < 2 * HOUR) return "about an hour ago";
  if (d < DAY) return `about ${Math.round(d / HOUR)} hours ago`;
  if (d < 2 * DAY) return "yesterday";
  if (d < 2 * WEEK) return `about ${Math.round(d / DAY)} days ago`;
  if (d < 8 * WEEK) return `about ${Math.round(d / WEEK)} weeks ago`;
  return `about ${Math.round(d / (30 * DAY))} months ago`;
}

/** A coming moment in words ("in under an hour", "in about 3 hours"). Past = "now". */
export function relativeIn(at: number, now: number): string {
  const d = at - now;
  if (d <= 0) return "now";
  if (d < HOUR) return "in under an hour";
  if (d < 2 * HOUR) return "in about an hour";
  if (d < DAY) return `in about ${Math.round(d / HOUR)} hours`;
  return `in about ${Math.round(d / DAY)} days`;
}
