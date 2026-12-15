// The honesty guard: every number the coach writes must come from what it was shown.
//
// Allowed: any number in the context JSON or the catalog (also as a %, since rates are 0..1), any
// number the trader wrote, the values of rule cards built this turn, plus a narrow whitelist
// (owner, 15 Dec 2026): counts 0-10 and years. A number "matches" when a source rounds to it at
// the precision it was written with: 0.7647 allows "76%", "76.5%" and "0.76", not "80%".
//
// coach.ts retries once with a correction; if that still fails, the offending sentences are removed.

import { GUARD_SMALL_COUNT_MAX, GUARD_YEAR_RANGE } from "../config";

/**
 * Numbers as written: 1,234.5 / -3 / 0.25 / 76% / 10x / 15min / 24h. A short unit right after the
 * digits is part of the number; digits glued to a word before them ("T1", "v3") are not numbers.
 */
const NUMBER = /(?<![\w.])-?\d+(?:,\d+)*(?:\.\d+)?(?=(?:x|h|m|d|s|min|mins|k)?(?![\w]))/g;

export interface Written {
  raw: string;
  value: number;
  decimals: number;
}

export function numbersIn(text: string): Written[] {
  const out: Written[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const raw = m[0].replace(/,(?=\d{3}\b)/g, "");
    if (raw.includes(",")) continue; // "1,2" is a list, not a number: each part is checked on its own below
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    out.push({ raw: m[0], value, decimals: raw.split(".")[1]?.length ?? 0 });
  }
  // Lists like "3,7" fall through the regex as one token: check each part.
  for (const m of text.matchAll(/(?<![\w.])\d+(?:,\d+)+(?![\w])/g))
    if (!/^\d{1,3}(,\d{3})+$/.test(m[0])) for (const p of m[0].split(",")) out.push({ raw: p, value: Number(p), decimals: 0 });
  return out;
}

/** Every number found anywhere in a value: JSON numbers, and numbers inside strings. */
export function collectNumbers(v: unknown, into: number[] = []): number[] {
  if (typeof v === "number" && Number.isFinite(v)) into.push(v);
  else if (typeof v === "string") for (const w of numbersIn(v)) into.push(w.value);
  else if (Array.isArray(v)) for (const x of v) collectNumbers(x, into);
  else if (v && typeof v === "object") for (const x of Object.values(v)) collectNumbers(x, into);
  return into;
}

export class Allowed {
  private readonly values: number[];
  constructor(sources: number[]) {
    // Rates are stored 0..1 but written as %: allow both.
    this.values = [...new Set(sources.flatMap((v) => [v, v * 100]))];
  }

  has(w: Written): boolean {
    const v = Math.abs(w.value);
    // Whitelist: small counts and years.
    if (w.decimals === 0 && ((v >= 0 && v <= GUARD_SMALL_COUNT_MAX) || (v >= GUARD_YEAR_RANGE.min && v <= GUARD_YEAR_RANGE.max))) return true;
    const tol = 0.5 * 10 ** -w.decimals + 1e-9;
    return this.values.some((a) => Math.abs(Math.abs(a) - v) <= tol);
  }
}

/** The numbers in `text` that no source backs. */
export const unbacked = (text: string, allowed: Allowed): string[] => numbersIn(text).filter((w) => !allowed.has(w)).map((w) => w.raw);

/** Split into sentences without breaking decimals ("0.5") and keeping line breaks. */
function sentences(line: string): string[] {
  return line.split(/(?<=[.!?])\s+(?=\S)/);
}

/** Remove every sentence holding an unbacked number. Returns the cleaned text and what was removed. */
export function strip(text: string, allowed: Allowed): { text: string; removed: string[] } {
  const removed: string[] = [];
  const lines = text.split("\n").map((line) =>
    sentences(line)
      .filter((s) => {
        if (unbacked(s, allowed).length === 0) return true;
        removed.push(s.trim());
        return false;
      })
      .join(" "),
  );
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), removed };
}

/**
 * Keep at most `max` sentences (a list item counts as one), cutting the rest. Line breaks are kept
 * for what stays. The coach's text sits on top of visual blocks: two short sentences, then the blocks.
 */
export function limitSentences(text: string, max: number): { text: string; dropped: number } {
  let kept = 0;
  let dropped = 0;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      if (kept < max) lines.push(line);
      continue;
    }
    const parts = sentences(line.trim());
    const room = Math.max(0, max - kept);
    const keep = parts.slice(0, room);
    dropped += parts.length - keep.length;
    kept += keep.length;
    if (keep.length) lines.push(line.slice(0, line.length - line.trimStart().length) + keep.join(" "));
  }
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), dropped };
}
