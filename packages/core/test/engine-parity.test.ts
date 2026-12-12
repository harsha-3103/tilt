// Parity on REAL wallets: the port vs the math lab's stored output for 4 real wallets.
// The fixtures hold real (pseudonymised) trading history, so they are NOT in git: they're made locally
// by packages/core/scripts/export-engine-fixtures.ts from the lab's cache. Where they're absent (CI,
// a fresh clone) this file skips with a message; engine-synthetic.test.ts covers the same code on
// synthetic data everywhere.
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { rowsOf } from "../src/engine/record/engine";
import { calibrateNull, nullHistory, runNull, templateOf } from "../src/engine/record/sim";
import { fgPoints, replayAsset, type HourRow } from "../src/engine/weather/replay";
import { fromLab, plain, runWallet, same, type WalletFixture } from "./helpers/engine";

const DIR = new URL("./fixtures/engine/", import.meta.url);
const gz = <T>(name: string): T => JSON.parse(gunzipSync(readFileSync(new URL(name, DIR))).toString("utf8")) as T;
const REAL = ["wallets.json.gz", "sim-null.json"];
const HAVE_REAL = REAL.every((f) => existsSync(new URL(f, DIR)));
const HOW = "real-wallet fixtures are kept out of git; make them locally with: pnpm exec tsx packages/core/scripts/export-engine-fixtures.ts";
if (!HAVE_REAL) console.warn(`[engine-parity] SKIPPED real-wallet parity: ${REAL.map((f) => `fixtures/engine/${f}`).join(", ")} not present (${HOW})`);

const fx = HAVE_REAL ? gz<{ seed: number; wallets: WalletFixture[] }>("wallets.json.gz") : { seed: 0, wallets: [] };
const results = new Map(fx.wallets.map((w) => [w.label, runWallet(w, fx.seed)]));

describe.skipIf(!HAVE_REAL)(`engine parity with the math lab on 4 real wallets${HAVE_REAL ? "" : ` (skipped: ${HOW})`}`, () => {
  for (const w of fx.wallets) {
    const r = () => results.get(w.label)!;
    it(`${w.label}: episodes identical (${w.expected.episodes.length})`, () => expect(same(plain(r().eps), fromLab(w.expected.episodes))).toBeNull());
    it(`${w.label}: T1-T8 facts and Layer 2 history facts identical`, () => expect(same(plain(r().facts), fromLab(w.expected.facts))).toBeNull());
    it(`${w.label}: discovery identical (counts, shrinkage, score, p, BH, halves, labels, coach JSON)`, () =>
      expect(same(plain(r().discovery), fromLab(w.expected.discovery))).toBeNull());
  }

  it("PnL reconciles with Jupiter's own fields on all 599 closed episodes", () => {
    const closed = [...results.values()].flatMap((r) => r.eps.filter((e) => e.reconcileResidual !== null));
    expect(closed).toHaveLength(599);
    expect(Math.max(...closed.map((e) => Math.abs(e.reconcileResidual!)))).toBeLessThan(1e-6);
  });

  it("Wallet A: no test is a pattern", () => {
    expect(results.get("Wallet A")!.discovery.tests.every((t) => t.coach.label !== "pattern")).toBe(true);
  });

  it("null simulation (200 histories, fixed seed): equals the lab's; any-pattern rate stays below 10%", () => {
    const sim = JSON.parse(readFileSync(new URL("sim-null.json", DIR), "utf8")) as { histories: number; seed: number; nullPar: unknown; result: ReturnType<typeof runNull> };
    const { eps, facts } = results.get("Wallet A")!;
    const tpl = templateOf(rowsOf(eps, facts));
    const par = calibrateNull(tpl);
    expect(same(plain(par), fromLab(sim.nullPar))).toBeNull();
    const run = runNull(sim.histories, (r) => nullHistory(tpl, par, r), sim.seed);
    expect(same(plain(run), fromLab(sim.result))).toBeNull();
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
