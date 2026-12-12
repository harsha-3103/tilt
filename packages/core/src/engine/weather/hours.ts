// Ported verbatim from math-lab/src/core/market/hours.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Trading hours: allowed windows in the trader's own timezone.
// Spec: "Axis 5: Trading hours" and "Failure modes" (clock or timezone missing → null).
// Pure: no I/O (Intl is part of the language, not I/O).

export interface HoursConfig {
  /** IANA zone, e.g. "Asia/Kolkata". */
  tz: string;
  /** "HH:MM-HH:MM"; may wrap past midnight ("22:00-02:00"). */
  windows: string[];
}

const toMin = (s: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
};

/** Minutes after local midnight in `tz`, or null if the zone is invalid. */
export function localMinutes(t: number, tz: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(t);
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  } catch {
    return null;
  }
}

/**
 * true = inside an allowed window, false = outside, null = axis not configured or unknown.
 * Windows are half-open: 09:00-23:00 contains 09:00 and 22:59, not 23:00.
 * A wrapping window 22:00-02:00 contains 22:00..23:59 and 00:00..01:59.
 * Interpretation note: the spec doesn't say whether the end minute is inside; half-open is used so
 * back-to-back windows (09:00-12:00, 12:00-18:00) never double-count.
 */
export function inTradingHours(t: number | null, cfg: HoursConfig | null): boolean | null {
  if (!cfg || cfg.windows.length === 0 || t === null) return null; // no windows = any time (null)
  const now = localMinutes(t, cfg.tz);
  if (now === null) return null;
  for (const w of cfg.windows) {
    const [a, b] = w.split("-");
    const s = a ? toMin(a) : null;
    const e = b ? toMin(b) : null;
    if (s === null || e === null) return null; // a malformed window: unknown, never "off"
    const inside = s < e ? now >= s && now < e : s > e ? now >= s || now < e : true; // s === e: all day
    if (inside) return true;
  }
  return false;
}
