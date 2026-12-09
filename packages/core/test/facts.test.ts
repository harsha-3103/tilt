// The math behind each fact, on the real move-stop / open / close fixtures plus small context tweaks.
import { describe, expect, it } from "vitest";
import { decodeTransaction } from "../src/adapters/jupiter/decode";
import { normalize } from "../src/adapters/jupiter/normalize";
import { computeFacts, usMarketOpen, type FactContext, type FactPosition } from "../src/facts/compute";
import { loadFixture, toBytes } from "./helpers/fixtures";

const NOW = Date.parse("2026-12-09T15:00:00Z"); // Wednesday 10:00 New York
const solLong = (extra: Partial<FactPosition> = {}): FactPosition => ({
  asset: "SOL",
  side: "long",
  sizeUsd: 100,
  entryPrice: 60,
  collateralUsd: 10,
  ...extra,
});
const action = (fixture: string, positions?: FactPosition[]) =>
  normalize(decodeTransaction(toBytes(loadFixture(fixture))), { positions, prices: { SOL: 60 } })[0]!;
const ctx = (positions: FactPosition[] | undefined, extra: Partial<FactContext> = {}): FactContext => ({
  now: NOW,
  positions,
  accountValueUsd: 1000,
  prices: { SOL: 60 },
  ...extra,
});

describe("risk_pct_of_account", () => {
  it("with a stop: size x distance to stop + round-trip fees, over account value", () => {
    // Move stop to $55 on a $100 long at $60: 8.33% away -> $8.33 + $0.12 fees = $8.45 of $1000.
    const pos = [solLong({ stopPrice: 58 })];
    const f = computeFacts(action("move-stop-2H2N4sZy.json", pos), ctx(pos));
    expect(f.values.risk_pct_of_account).toBeCloseTo(((100 * 5) / 60 + 0.12) / 10, 6);
    expect(f.notes.risk_pct_of_account).toBe("$8.45 if the stop at $55 hits of $1000");
  });

  it("no stop: the full collateral is at risk", () => {
    const f = computeFacts(action("open-2D41JoPR.json", []), ctx([])); // $10.80 collateral
    expect(f.values.has_stop).toBe(false);
    expect(f.values.risk_pct_of_account).toBeCloseTo(1.08, 6);
  });

  it("no account value: undefined, never guessed", () => {
    const f = computeFacts(action("open-2D41JoPR.json", []), ctx([], { accountValueUsd: undefined }));
    expect(f.values.risk_pct_of_account).toBeUndefined();
  });

  // A $0 account (empty wallet, or the server couldn't value it) must not make risk Infinity,
  // which would fire every "risk > x" rule. Same for a negative or broken value.
  for (const bad of [0, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`account value ${bad}: undefined, rule skipped, never infinite`, () => {
      for (const fixture of ["open-2D41JoPR.json", "move-stop-2H2N4sZy.json"]) {
        const pos = fixture.startsWith("open") ? [] : [solLong({ stopPrice: 58 })];
        const f = computeFacts(action(fixture, pos), ctx(pos, { accountValueUsd: bad }));
        expect(f.values.risk_pct_of_account).toBeUndefined();
        expect(f.notes.risk_pct_of_account).toBeUndefined();
      }
    });
  }
});

describe("stop facts", () => {
  it("long: $58 -> $55 is 5.17% further away", () => {
    const pos = [solLong({ stopPrice: 58 })];
    const f = computeFacts(action("move-stop-2H2N4sZy.json", pos), ctx(pos));
    expect(f.values.stop_moved_away_pct).toBeCloseTo((3 / 58) * 100, 6);
    expect(f.values.has_stop).toBe(true);
  });

  it("short: moving the stop UP is further away (side flips the sign)", () => {
    const a = { ...action("move-stop-2H2N4sZy.json"), side: "short" as const, prevStopPrice: 50, stopPrice: 55 };
    expect(computeFacts(a, ctx(undefined)).values.stop_moved_away_pct).toBeCloseTo(10, 6);
  });

  it("stop_vs_volatility: stop distance / typical move", () => {
    const pos = [solLong({ stopPrice: 58 })];
    const market = { assets: { SOL: { volatilityPct: 4 } } };
    const f = computeFacts(action("move-stop-2H2N4sZy.json", pos), ctx(pos, { market }));
    expect(f.values.stop_vs_volatility).toBeCloseTo(8.3333 / 4, 3);
  });
});

describe("other facts", () => {
  it("adding_to_loser: add while price is under the long's entry", () => {
    const pos = [solLong({ entryPrice: 65 })];
    const f = computeFacts(action("open-2D41JoPR.json", pos), ctx(pos));
    expect(f.values.adding_to_loser).toBe(true);
    expect(computeFacts(action("open-2D41JoPR.json", []), ctx([])).values.adding_to_loser).toBe(false);
  });

  it("open without context: resulting-position facts stay undefined (it might be an add)", () => {
    const f = computeFacts(action("open-5GE3cfAi.json"), ctx(undefined));
    expect(f.values).toMatchObject({ action_type: "open", asset: "SOL", side: "long", size_usd: 11.024522 });
    for (const k of ["leverage", "has_stop", "risk_pct_of_account", "adding_to_loser"] as const) {
      expect(f.values[k]).toBeUndefined();
    }
  });

  it("today, market snapshot and trending pass straight through", () => {
    const f = computeFacts(
      action("close-9W5ggXPE.json"),
      ctx(undefined, {
        today: { lossesToday: 2, lastLossAt: NOW - 12 * 60_000 },
        market: { assets: { SOL: { runUp1hPct: 3.1, runUp4hPct: -1.5, fundingCrowdingPct: 88 } }, trending: ["SOL", "BONK"] },
      }),
    );
    expect(f.values).toMatchObject({
      losses_today: 2,
      minutes_since_last_loss: 12,
      run_up_1h_pct: 3.1,
      run_up_4h_pct: -1.5,
      funding_crowding_pct: 88,
      trending: true,
    });
  });

  it("no snapshot: market facts undefined", () => {
    const f = computeFacts(action("close-9W5ggXPE.json"), ctx(undefined));
    for (const k of ["run_up_1h_pct", "run_up_4h_pct", "funding_crowding_pct", "trending", "losses_today"] as const) {
      expect(f.values[k]).toBeUndefined();
    }
  });

  it("us_market_open: weekday 9:30-16:00 New York, daylight saving included", () => {
    expect(usMarketOpen(Date.parse("2026-12-09T15:00:00Z"))).toBe(true); // Wed 10:00 EST
    expect(usMarketOpen(Date.parse("2026-12-09T14:29:00Z"))).toBe(false); // Wed 09:29 EST
    expect(usMarketOpen(Date.parse("2026-12-09T21:00:00Z"))).toBe(false); // Wed 16:00 EST
    expect(usMarketOpen(Date.parse("2026-07-08T13:30:00Z"))).toBe(true); // Wed 09:30 EDT
    expect(usMarketOpen(Date.parse("2026-12-12T15:00:00Z"))).toBe(false); // Saturday
  });
});
