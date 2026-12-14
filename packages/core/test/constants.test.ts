// Pins every shared engine constant, and every text built from one, to the value it had before the
// constants were gathered (constants-cleanup). A change here is a behaviour change: check SPEC first.
import { describe, expect, it } from "vitest";
import { engine, FACTS, FEE_RATE_ROUND_TRIP, JUPITER_USD_SCALE, NO_STOP_AT_OPEN_TEXT, STARTER_QUESTIONS, usMarketOpen, VERDICT_LIMITS } from "../src/index";

describe("engine constants keep their SPEC values", () => {
  it("numbers", () => {
    expect(engine.OPEN_FEE).toBe(0.0006);
    expect(engine.CLOSE_FEE).toBe(0.0006);
    expect(FEE_RATE_ROUND_TRIP).toBe(0.0012);
    expect(engine.SIZE_RATIO_WINDOW).toBe(19);
    expect(engine.SIZE_RATIO_MIN).toBe(5);
    expect(engine.PRICE_AGO_MS).toBe(60 * 60_000);
    expect(engine.PRICE_AGO_TOLERANCE_MS).toBe(3 * 60_000);
    expect(engine.ATTACH_WINDOW_MS).toBe(2 * 60_000);
    expect([engine.T1_WINDOW_MIN, engine.T2_MULTIPLE, engine.T3_CHASE, engine.T5_LOSSES]).toEqual([15, 2, 2, 2]);
    expect(engine.FG_ZONE_TOPS).toEqual({ extreme_fear: 30, fear: 45, neutral: 55, greed: 70 });
    expect([engine.FG_EXTREME_FEAR_MAX, engine.FG_EXTREME_GREED_MIN]).toEqual([30, 71]);
    expect(engine.STALE_MS).toBe(36 * 3_600_000);
    expect([engine.VOL_DWELL_H, engine.TREND_DWELL_H]).toEqual([6, 6]);
    expect(engine.DERIV_STALE_MS).toBe(15 * 60_000);
    expect(JUPITER_USD_SCALE).toBe(1e6);
  });

  it("zone boundaries", () => {
    expect([30, 31, 45, 46, 55, 56, 70, 71].map(engine.zoneOf)).toEqual(["extreme_fear", "fear", "fear", "neutral", "neutral", "greed", "greed", "extreme_greed"]);
  });

  it("US market hours: 9:30 to 16:00 New York", () => {
    // 15 Dec 2026 is a Tuesday; New York is UTC-5 in December.
    expect(usMarketOpen(Date.UTC(2026, 11, 15, 14, 29))).toBe(false);
    expect(usMarketOpen(Date.UTC(2026, 11, 15, 14, 30))).toBe(true);
    expect(usMarketOpen(Date.UTC(2026, 11, 15, 20, 59))).toBe(true);
    expect(usMarketOpen(Date.UTC(2026, 11, 15, 21, 0))).toBe(false);
  });
});

describe("texts built from constants read exactly as before", () => {
  it("TESTS conditions", () => {
    expect(engine.TESTS.map((t) => t.cond)).toEqual([
      "opened within 15 min of a losing close",
      "opened at 2× or more your usual size",
      "opened chasing a strong 1-hour move (chase_z > 2)",
      "opened without a stop",
      "opened after 2 or more losing closes the same day",
      "opened in high volatility",
      "opened against the trend",
      "opened when Fear & Greed was extreme (≤ 30 or ≥ 71)",
    ]);
  });

  it("reminder and catalog", () => {
    expect(NO_STOP_AT_OPEN_TEXT).toBe("No stop yet. Add one within 2 minutes and it counts.");
    expect(FACTS.chase_z.description).toBe("The last hour's move in my direction, in units of normal hourly volatility. Above 2 = chasing. CoinGecko.");
    expect(FACTS.size_ratio.description).toBe("Opening size divided by the median of my previous (up to 19) opening sizes. Needs 5 earlier openings.");
    expect(engine.minutesText(engine.DERIV_STALE_MS)).toBe("15 min");
  });
});

describe("shared limits", () => {
  it("verdict body caps and starter answers", () => {
    expect(VERDICT_LIMITS).toEqual({ actions: 20, fired: 50, reasonChars: 4000, txSignatureChars: 100 });
    const q = Object.fromEntries(STARTER_QUESTIONS.map((x) => [x.key, x]));
    expect(q.max_risk_pct).toMatchObject({ min: 0.1, max: 100 });
    expect(q.pause_after_loss_min).toMatchObject({ min: 0, max: 1440 });
    expect(q.hours).toMatchObject({ maxLength: 80 });
  });
});
