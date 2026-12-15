// "Tilt never stops an exit or a tighter stop." is reassuring once, and noise on every close.
// So it shows at most once per calendar day, where "day" is the trader's own: the browser's time
// zone, midnight to midnight. (Not a fixed zone: the product is for traders anywhere.)

/** Today as YYYY-MM-DD in the browser's local time zone. */
export function localDay(now: number = Date.now()): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** True when the note hasn't been shown yet today. `lastShown` is what we stored last time. */
export const exitNoteDue = (lastShown: unknown, today: string): boolean => lastShown !== today;

/** Where the day is remembered: chrome.storage.local, written by the bridge (the page can't reach it). */
export const EXIT_NOTE_KEY = "exitNoteDay";
