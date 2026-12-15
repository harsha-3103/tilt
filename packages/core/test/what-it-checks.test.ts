// "What it checks" honesty audit (16 Dec). The popup lists every fact that is not legacy and not
// hidden. Each must be REALLY computed at the click for at least one real Jupiter transaction, given
// the inputs the server sends. A fact that no action can ever compute must leave the list.
// The inputs below mirror what /v1/context carried on 15 Dec (prices, weather with sigma, the record's
// last losing close and previous openings, today's first account value, the CoinGecko trending list).
import { describe, expect, it } from "vitest";
import { decodeTransaction } from "../src/adapters/jupiter/decode";
import { normalize } from "../src/adapters/jupiter/normalize";
import { factsByCategory, type FactId } from "../src/facts/catalog";
import { computeFacts, stopsInRequest, type FactContext, type FactPosition } from "../src/facts/compute";
import type { Action } from "../src/action";
import { loadFixture, toBytes } from "./helpers/fixtures";

const NOW = Date.parse("2026-12-15T16:33:00Z");
const SHOWN: FactId[] = factsByCategory((f) => !f.legacy && !f.hidden).flatMap((g) => g.facts.map((f) => f.id));

const context = (positions: FactPosition[]): FactContext => ({
  now: NOW,
  positions,
  accountValueUsd: 120,
  prices: { SOL: 55.2 },
  today: { lossesToday: 1, lastLossAt: NOW - 3_600_000, realisedUsd: -0.4 },
  market: { assets: { SOL: { runUp1hPct: 0.4, volatilityPct: 0.59, trendingRank: 3 } }, trending: ["BTC", "SOL"] },
  engine: {
    weather: { SOL: { volatility: "high", trend: "ranging", mood: "extreme_fear", sigma: 0.0069, hourAt: NOW - 1_800_000 } },
    price60mAgo: { SOL: { price: 55.0, at: NOW - 3_600_000, source: "5m" } },
    lastLosingCloseAt: NOW - 3_600_000,
    previousOpenings: [11.02, 11.74, 11.7, 60.61, 60.57, 60.55, 60.3, 11.23, 11.4, 12.15],
    dayStart: { accountValueUsd: 121, firstSeenAt: NOW - 8 * 3_600_000 },
  },
});

const actionsOf = (fixture: string, positions: FactPosition[]) => normalize(decodeTransaction(toBytes(loadFixture(fixture))), { positions, prices: { SOL: 55.2 } });
const factsFor = (actions: Action[], positions: FactPosition[]) => {
  const ctx = { ...context(positions), requestStops: stopsInRequest(actions) };
  return actions.map((a) => computeFacts(a, ctx).values);
};

const solLong: FactPosition = { asset: "SOL", side: "long", sizeUsd: 12.15, entryPrice: 58, collateralUsd: 11, stopPrice: 53 };

describe("every fact under 'What it checks' is really computed at the click", () => {
  // Real transactions: a USDC-paid open (no stop), the same open with a stop set in the same request,
  // an add to an open position that's under water, and a stop moved further away.
  const open = actionsOf("open-preswap-usdc-64yTccYf.json", []);
  const openWithStop = [...open, { ...open[0]!, type: "set_stop" as const, stopPrice: 50, raw: [], sizeUsd: undefined }];
  const add = actionsOf("open-2D41JoPR.json", [solLong]);
  const moveStop = actionsOf("move-stop-2H2N4sZy.json", [{ ...solLong, stopPrice: 58 }]);
  const all = [
    ...factsFor(open, []),
    ...factsFor(openWithStop, []),
    ...factsFor(add, [solLong]),
    ...factsFor(moveStop, [{ ...solLong, stopPrice: 58 }]),
  ];

  it.each(SHOWN)("%s", (id) => {
    expect(all.some((v) => v[id] !== undefined)).toBe(true);
  });

  it("the list is the 20 facts the audit table covers", () => {
    expect(SHOWN).toHaveLength(20);
  });
});
