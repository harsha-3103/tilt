// The math behind each fact, on the real move-stop / open / close fixtures plus small context tweaks.
import { describe, expect, it } from "vitest";
import { decodeTransaction } from "../src/adapters/jupiter/decode";
import { normalize } from "../src/adapters/jupiter/normalize";
import { riskPct } from "../src/engine/behaviour/live";
import { computeFacts, stopsInRequest, usMarketOpen, type FactContext, type FactPosition } from "../src/facts/compute";
import { positionPdas } from "../src/adapters/jupiter/parse-tx";
import type { DecodedTx } from "../src/adapters/jupiter/decode";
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

// The trader's real SOL-long open (2D41JoPR) and real stop (5HDYvnif) are on the same position,
// so they can be put in one request the way a wallet would see them.
describe("a stop sent with the open (same sign request)", () => {
  const TRADER = "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
  const decoded = (f: string) => decodeTransaction(toBytes(loadFixture(f)));
  const actionsOf = (txs: DecodedTx[]) => txs.flatMap((tx) => normalize(tx, { positions: [], prices: { SOL: 60 } }));
  const openFacts = (txs: DecodedTx[]) => {
    const all = actionsOf(txs);
    const open = all.find((a) => a.type === "open")!;
    return computeFacts(open, ctx([], { requestStops: stopsInRequest(all) }));
  };
  // risk_pct from the real stop's price, by the math lab's own formula (entry = the $60 price, $1000 account).
  const stopPrice = actionsOf([decoded("set-stop-5HDYvnif.json")])[0]!.stopPrice!;
  const openSize = actionsOf([decoded("open-2D41JoPR.json")])[0]!.sizeUsd!;
  const riskFromStop = riskPct(openSize, 60, stopPrice, 1000)! * 100;

  it("same transaction: the open has a stop, risk_pct comes from it", () => {
    const open = decoded("open-2D41JoPR.json");
    const both = { ...open, instructions: [...open.instructions, ...decoded("set-stop-5HDYvnif.json").instructions] };
    const f = openFacts([both]);
    expect(f.values.has_stop).toBe(true);
    expect(f.values.no_stop_at_open).toBe(false);
    expect(f.values.risk_pct).toBeCloseTo(riskFromStop, 6);
    expect(f.values.collateral_exposure_pct).toBeUndefined(); // never both
  });

  it("same batch (signAllTransactions): the open has a stop, risk_pct comes from it", () => {
    const f = openFacts([decoded("open-2D41JoPR.json"), decoded("set-stop-5HDYvnif.json")]);
    expect(f.values.has_stop).toBe(true);
    expect(f.values.no_stop_at_open).toBe(false);
    expect(f.values.risk_pct).toBeCloseTo(riskFromStop, 6);
    expect(f.values.collateral_exposure_pct).toBeUndefined();
  });

  it("a stop for a DIFFERENT position doesn't count", () => {
    // The real set-stop, pointed at the trader's ETH-long position instead of SOL long.
    const stop = decoded("set-stop-5HDYvnif.json");
    const ethLong = positionPdas(TRADER).find((p) => p.asset === "ETH" && p.side === "long")!.address;
    const ix = stop.instructions[0]!;
    const other = { ...stop, instructions: [{ ...ix, accounts: { ...ix.accounts, position: ethLong } }] };
    expect(actionsOf([other])[0]).toMatchObject({ type: "set_stop", asset: "ETH", side: "long" });
    const f = openFacts([decoded("open-2D41JoPR.json"), other]);
    expect(f.values.has_stop).toBe(false);
    expect(f.values.no_stop_at_open).toBe(true);
    expect(f.values.risk_pct).toBeUndefined();
    expect(f.values.collateral_exposure_pct).toBeCloseTo(1.08, 6); // $10.80 collateral of $1000
  });

  it("open alone: no stop, capital committed instead of risk", () => {
    const f = openFacts([decoded("open-2D41JoPR.json")]);
    expect(f.values.has_stop).toBe(false);
    expect(f.values.no_stop_at_open).toBe(true);
    expect(f.values.risk_pct).toBeUndefined();
    expect(f.values.collateral_exposure_pct).toBeCloseTo(1.08, 6);
  });

  it("an add keeps the stop the position already has", () => {
    const pos = [solLong({ stopPrice: 50 })];
    const add = normalize(decoded("open-2D41JoPR.json"), { positions: pos, prices: { SOL: 60 } })[0]!;
    const f = computeFacts(add, ctx(pos, { requestStops: [{ asset: "SOL", side: "long", stopPrice: 58 }] }));
    expect(f.notes.risk_pct).toContain("stop $50");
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

describe("display fields (card sentences only)", () => {
  it("a moved stop carries its old and new price; price against entry is signed", () => {
    const pos = [solLong({ stopPrice: 58, entryPrice: 65 })]; // entry 65, price 60 -> a long that's down
    const f = computeFacts(action("move-stop-2H2N4sZy.json", pos), ctx(pos));
    expect(f.display).toMatchObject({ stopFrom: 58, stopTo: 55 });
    expect(f.display?.priceVsEntryPct).toBeCloseTo(((60 - 65) / 65) * 100, 6);
  });
  it("a short gets the same raw price move (above/below entry), not a flipped one", () => {
    const pos = [solLong({ side: "short", entryPrice: 65 })];
    const a = { ...action("move-stop-2H2N4sZy.json", pos), side: "short" as const };
    expect(computeFacts(a, ctx(pos)).display?.priceVsEntryPct).toBeCloseTo(((60 - 65) / 65) * 100, 6);
  });
});
