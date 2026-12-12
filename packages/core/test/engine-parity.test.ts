// Proof that the port in packages/core/src/engine matches the math lab exactly.
// Fixtures come from packages/core/scripts/export-engine-fixtures.ts, which runs the LAB's code on the
// lab's cached real data (4 wallets, anonymised). Labels and booleans must be identical; numbers
// within 1e-9. Market replay parity needs raw CoinGecko history, which isn't committed: that test
// runs only where the export script has been run (fixtures/engine/local/).
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildEpisodes, type Episode, type HistoryMeta, type InTx } from "../src/engine/record/episodes";
import { episodeFacts, type EpisodeFacts, type PriceAt } from "../src/engine/behaviour/episode-facts";
import { rowsOf, runDiscovery } from "../src/engine/record/engine";
import { calibrateNull, nullHistory, runNull, templateOf } from "../src/engine/record/sim";
import { fgPoints, replayAsset, type HourRow } from "../src/engine/weather/replay";
import { buildFindings, DESCRIPTIVE_ONLY, ENGINE_VERSION } from "../src/engine/findings";
import { priceAtMinute, type Candle } from "../src/engine/weather/minute-price";
// The lab's pure function, imported read-only, for a direct comparison.
import { priceAtMinute as labPriceAtMinute } from "../../../math-lab/src/data/geckoterminal";

const DIR = new URL("./fixtures/engine/", import.meta.url);
const gz = <T>(name: string): T => JSON.parse(gunzipSync(readFileSync(new URL(name, DIR))).toString("utf8")) as T;

interface WalletFixture {
  label: string;
  tz: string;
  priceFrom: Record<string, number>;
  historyStart: number | null;
  input: { txs: InTx[]; meta: HistoryMeta; rows: Record<string, HourRow[]>; prices: Record<string, PriceAt | null> };
  expected: { episodes: Episode[]; facts: Record<string, EpisodeFacts>; discovery: ReturnType<typeof runDiscovery> };
}
const fx = gz<{ seed: number; wallets: WalletFixture[] }>("wallets.json.gz");

/** Deep equality: exact for everything except finite numbers, which may differ by ≤ 1e-9. */
function same(a: unknown, b: unknown, path = "$"): string | null {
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
    const d = same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    if (d) return d;
  }
  return null;
}
/** JSON round trip, so the port's output has the same shape as the stored fixture (no undefined, Maps etc.). */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function run(w: WalletFixture) {
  const eps = buildEpisodes(w.input.txs, w.input.meta);
  const market = Object.fromEntries(Object.entries(w.input.rows).map(([a, rows]) => [a, new Map(rows.map((r) => [r.t, r]))]));
  const priceAt = (asset: string, t: number) => w.input.prices[`${asset}:${t}`] ?? null;
  const ctx = { market, priceAt, priceFrom: w.priceFrom, tz: w.tz, historyStart: w.historyStart };
  const facts = Object.fromEntries(eps.map((e) => [e.id, episodeFacts(e, eps, ctx)]));
  const discovery = runDiscovery(eps, facts, { seed: fx.seed, descriptiveOnly: new Set(DESCRIPTIVE_ONLY) });
  return { eps, facts, discovery };
}
const results = new Map(fx.wallets.map((w) => [w.label, run(w)]));

describe("engine parity with the math lab (4 real wallets, anonymised)", () => {
  for (const w of fx.wallets) {
    const r = () => results.get(w.label)!;
    it(`${w.label}: episodes identical (${w.expected.episodes.length})`, () => {
      expect(same(plain(r().eps), w.expected.episodes)).toBeNull();
    });
    it(`${w.label}: T1-T8 facts and Layer 2 history facts identical`, () => {
      expect(same(plain(r().facts), w.expected.facts)).toBeNull();
    });
    it(`${w.label}: discovery identical (counts, shrinkage, score, p, BH, halves, labels, coach JSON)`, () => {
      expect(same(plain(r().discovery), w.expected.discovery)).toBeNull();
    });
  }

  it("PnL reconciles with Jupiter's own fields on all 599 closed episodes", () => {
    const closed = [...results.values()].flatMap((r) => r.eps.filter((e) => e.reconcileResidual !== null));
    expect(closed).toHaveLength(599);
    expect(Math.max(...closed.map((e) => Math.abs(e.reconcileResidual!)))).toBeLessThan(1e-6);
  });

  it("same seed → identical result; the seed is recorded", () => {
    const { eps, facts } = results.get("Wallet A")!;
    const a = runDiscovery(eps, facts, { seed: 11 });
    const b = runDiscovery(eps, facts, { seed: 11 });
    expect(same(plain(a), plain(b))).toBeNull();
    expect(a.seed).toBe(11);
  });

  it("the comparator is not vacuous: it catches a 1e-6 change, a flipped label and a missing key", () => {
    const d = plain(results.get("Wallet A")!.discovery);
    const nudged = plain(d);
    nudged.tests[0]!.coach.shrunk_in += 1e-6;
    expect(same(nudged, d)).toMatch(/shrunk_in/);
    const relabelled = plain(d);
    relabelled.tests[6]!.coach.label = "pattern";
    expect(same(relabelled, d)).toMatch(/label/);
    const dropped = plain(d) as unknown as Record<string, unknown>;
    delete dropped.p0;
    expect(same(dropped, d)).toMatch(/keys/);
  });

  it("Wallet A: no test is a pattern", () => {
    expect(results.get("Wallet A")!.discovery.tests.every((t) => t.coach.label !== "pattern")).toBe(true);
  });
});

describe("findings JSON (what the coach sees)", () => {
  const { eps, facts, discovery } = results.get("Wallet A")!;
  const f = buildFindings({ episodes: eps, facts, now: 1_797_000_000_000, seed: fx.seed, timeZone: "UTC", history: { transactions: 2112, truncated: false, from: null, to: null } });

  it("carries the lab's labels unchanged, plus the descriptive-only flag for T4 and T5", () => {
    expect(f.engineVersion).toBe(ENGINE_VERSION);
    expect(f.tests.map((t) => t.label)).toEqual(discovery.tests.map((t) => t.coach.label));
    expect(f.tests.filter((t) => t.descriptiveOnly).map((t) => t.id)).toEqual(["T4", "T5"]);
    expect(f.seed).toBe(fx.seed);
    expect(f.computedAt).toBe(1_797_000_000_000);
  });

  it("BH-adjusted q is display only: never below p, 1 for untestable, and bh_pass unchanged", () => {
    for (const t of f.tests) {
      if (t.p === null) expect(t.q_bh).toBe(1);
      else expect(t.q_bh).toBeGreaterThanOrEqual(t.p - 1e-12);
    }
    expect(f.tests.map((t) => t.bh_pass)).toEqual(discovery.tests.map((t) => t.coach.bh_pass));
  });

  it("every number is computed (no NaN or Infinity anywhere)", () => {
    const walk = (v: unknown): boolean => (typeof v === "number" ? Number.isFinite(v) : Array.isArray(v) ? v.every(walk) : v && typeof v === "object" ? Object.values(v).every(walk) : true);
    expect(walk(f)).toBe(true);
  });

  it("a capped history says so", () => {
    const capped = buildFindings({ episodes: eps, facts, now: 0, seed: 1, B: 99, timeZone: "UTC", history: { transactions: 5000, truncated: true, from: 1, to: 2 } });
    expect(capped.history.basedOn).toBe("based on the most recent 5000 transactions");
  });
});

describe("null simulation parity (fixed seed)", () => {
  const sim = JSON.parse(readFileSync(new URL("sim-null.json", DIR), "utf8")) as { histories: number; seed: number; nullPar: unknown; result: ReturnType<typeof runNull> };
  const { eps, facts } = results.get("Wallet A")!;
  const tpl = templateOf(rowsOf(eps, facts));
  const par = calibrateNull(tpl);

  it("calibration and the false-positive tallies equal the lab's; any-pattern rate stays below 10%", () => {
    expect(same(plain(par), sim.nullPar)).toBeNull();
    const run = runNull(sim.histories, (r) => nullHistory(tpl, par, r), sim.seed);
    expect(same(plain(run), sim.result)).toBeNull();
    expect(run.anyPatternRate).toBeLessThan(0.1);
  });
});

const LOCAL = new URL("local/", DIR);
describe.runIf(existsSync(new URL("market.json.gz", LOCAL)))("market replay parity (720 days, local fixture)", () => {
  it("hourly volatility, trend and mood rows identical for SOL, ETH and BTC", () => {
    const m = gz<{ inputs: { hourly: Record<string, [number, number][]>; fearGreed: [number, number, string][] }; expected: Record<string, HourRow[]> }>("local/market.json.gz");
    const fg = fgPoints(m.inputs.fearGreed);
    for (const a of ["SOL", "ETH", "BTC"]) {
      const rows = replayAsset(m.inputs.hourly[a]!, fg).rows;
      expect(rows.length).toBe(m.expected[a]!.length);
      expect(same(plain(rows), m.expected[a])).toBeNull();
    }
  });
  it("the port's transaction parser matched the lab's on every cached transaction", () => {
    const p = JSON.parse(readFileSync(new URL("parse-parity.json", LOCAL), "utf8")) as { checked: number; different: number };
    expect(p.checked).toBeGreaterThan(4000);
    expect(p.different).toBe(0);
  });
});

describe("historical 1-minute price (T3/T7 source) parity", () => {
  it("priceAtMinute equals the lab's at every offset around a window with gaps", () => {
    const candles: Candle[] = [];
    for (let m = 0; m < 120; m++) if (m % 7 !== 3 && !(m >= 50 && m < 58)) candles.push({ t: m * 60_000, o: 100 + m, h: 0, l: 0, c: 100.5 + m, v: 1 });
    for (let t = -5 * 60_000; t <= 125 * 60_000; t += 7_000) expect(priceAtMinute(candles, t)).toEqual(labPriceAtMinute(candles, t));
  });
});
