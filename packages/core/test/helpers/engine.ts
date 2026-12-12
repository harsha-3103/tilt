// Shared by the engine tests: the wallet-fixture shape, running the port on one, and a deep
// comparison (labels/booleans exact, numbers within 1e-9).
import { buildEpisodes, type Episode, type HistoryMeta, type InTx } from "../../src/engine/record/episodes";
import { episodeFacts, type EpisodeFacts, type PriceAt } from "../../src/engine/behaviour/episode-facts";
import { runDiscovery } from "../../src/engine/record/engine";
import type { HourRow } from "../../src/engine/weather/replay";
import { DESCRIPTIVE_ONLY } from "../../src/engine/findings";

export interface WalletInput {
  label: string;
  tz: string;
  priceFrom: Record<string, number>;
  historyStart: number | null;
  input: { txs: InTx[]; meta: HistoryMeta; rows: Record<string, HourRow[]>; prices: Record<string, PriceAt | null> };
}
export interface WalletFixture extends WalletInput {
  expected: { episodes: Episode[]; facts: Record<string, EpisodeFacts>; discovery: ReturnType<typeof runDiscovery> };
}

/** The inputs episodeFacts needs, rebuilt from a fixture. */
export function contextOf(w: WalletInput) {
  const market = Object.fromEntries(Object.entries(w.input.rows).map(([a, rows]) => [a, new Map(rows.map((r) => [r.t, r]))]));
  const priceAt = (asset: string, t: number) => w.input.prices[`${asset}:${t}`] ?? null;
  return { market, priceAt, priceFrom: w.priceFrom, tz: w.tz, historyStart: w.historyStart };
}

/** The port, end to end: episodes → facts → discovery. */
export function runWallet(w: WalletInput, seed: number) {
  const eps = buildEpisodes(w.input.txs, w.input.meta);
  const ctx = contextOf(w);
  const facts = Object.fromEntries(eps.map((e) => [e.id, episodeFacts(e, eps, ctx)]));
  const discovery = runDiscovery(eps, facts, { seed, descriptiveOnly: new Set(DESCRIPTIVE_ONLY) });
  return { eps, facts, discovery };
}

/**
 * The app's names for the lab's fields (the "bad" → "severe-loss outcome" rename, 13 Dec). Identifiers
 * only: the values, and the maths behind them, are unchanged.
 */
export const LAB_TO_APP: Record<string, string> = {
  bad: "severeLoss",
  bad_in: "severe_loss_in",
  bad_out: "severe_loss_out",
  badTotal: "severeLossTotal",
  baseBad: "baseSevereLoss",
};
/** The lab's output with the app's field names. */
export function fromLab<T>(x: T): T {
  const walk = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(walk) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, val]) => [LAB_TO_APP[k] ?? k, walk(val)])) : v;
  return walk(JSON.parse(JSON.stringify(x))) as T;
}
/**
 * Text the app words differently from the lab on purpose (findings wording, 13 Dec). Compared
 * separately: the counts inside each sentence must be the lab's counts.
 */
export const WORDING_FIELDS = new Set(["sentence"]);

/** Deep equality: exact for everything except finite numbers, which may differ by ≤ 1e-9. Null = same. */
export function same(a: unknown, b: unknown, path = "$", ignore: Set<string> = WORDING_FIELDS): string | null {
  if (typeof a === "number" && typeof b === "number") {
    if (Number.isNaN(a) && Number.isNaN(b)) return null;
    return a === b || Math.abs(a - b) <= 1e-9 ? null : `${path}: ${a} vs ${b}`;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b ? null : `${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`;
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: array vs object`;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length || ka.some((k) => !kb.includes(k))) return `${path}: keys ${ka.sort().join(",")} vs ${kb.sort().join(",")}`;
  for (const k of ka) {
    if (ignore.has(k)) continue;
    const d = same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, ignore);
    if (d) return d;
  }
  return null;
}

/** JSON round trip: no undefined, no Maps, the shape a stored fixture has. */
export const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
