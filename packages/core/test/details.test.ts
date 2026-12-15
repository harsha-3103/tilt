// Card Details: two sentences per rule, from one hand-written template per fact.
import { describe, expect, it } from "vitest";
import { FACT_IDS, FACTS, type FactId, type FactValues } from "../src/facts/catalog";
import { detailSentences } from "../src/facts/details";
import type { Rule } from "../src/rules/schema";

const rule = (fact: FactId, op: string, value: number | string | boolean, then: Rule["then"] = "pause", when: Rule["when"] = ["open"]): Rule =>
  ({ id: "r", when, if: [{ fact, op, value }], then, traderWords: "my own private words", createdAt: "", updatedAt: "" }) as Rule;

const d = detailSentences;

describe("one template per fact (what you asked + what this trade does)", () => {
  const stopMove = { stopFrom: 52, stopTo: 49 };
  it("leverage", () => {
    expect(d(rule("leverage", ">", 5), { action_type: "open", leverage: 6 })).toBe("You asked Tilt to pause trades above 5x leverage. This one is 6x.");
    expect(d(rule("leverage", ">", 5, "block", ["add"]), { action_type: "add", leverage: 6 })).toBe("You asked Tilt to block trades above 5x leverage. After this add the position would be 6x.");
  });
  it("cooldown (both the verified and the older fact)", () => {
    const want = "You asked for 15 minutes after a loss. Your last loss was 4 minutes ago.";
    expect(d(rule("cooldown_min", "<", 15), { cooldown_min: 4 })).toBe(want);
    expect(d(rule("minutes_since_last_loss", "<", 15), { minutes_since_last_loss: 4 })).toBe(want);
  });
  it("stop widened under water, and a stop moved away", () => {
    expect(d(rule("stop_widened_underwater", "=", true, "block", ["move_stop"]), { stop_widened_underwater: true }, stopMove)).toBe(
      "You asked Tilt to block moving a stop further away while losing. This would move it from $52 to $49.",
    );
    expect(d(rule("stop_moved_away_pct", ">", 0, "block", ["move_stop"]), { stop_moved_away_pct: 5.7 }, stopMove)).toBe(
      "You asked Tilt to block moving a stop further away. This would move it from $52 to $49.",
    );
    expect(d(rule("stop_moved_away_pct", ">", 3, "pause", ["move_stop"]), { stop_moved_away_pct: 5.7 })).toBe(
      "You asked Tilt to pause moving a stop more than 3% further away. This moves it 5.7% further away.",
    );
  });
  it("adding to a loser (both facts), worded as price against entry, never PnL", () => {
    const r = rule("added_to_loser", "=", true, "block", ["add"]);
    expect(d(r, { added_to_loser: true }, { priceVsEntryPct: -8 })).toBe("You asked Tilt to block adding to a losing position. Price is 8% below your entry.");
    expect(d(rule("adding_to_loser", "=", true, "block", ["add"]), { adding_to_loser: true }, { priceVsEntryPct: -8.04 })).toContain("Price is 8% below your entry.");
    // A short hurt by a rise: price above entry. Still the price move, never "down X%" or PnL.
    const text = d(r, { added_to_loser: true, side: "short" }, { priceVsEntryPct: 8 });
    expect(text).toContain("Price is 8% above your entry.");
    expect(text).not.toMatch(/down|up \d|pnl/i);
    expect(d(r, { added_to_loser: true })).toBe("You asked Tilt to block adding to a losing position. This position is losing.");
  });
  it("daily damage", () => {
    expect(d(rule("day_loss_pct", ">=", 3), { day_loss_pct: 3.4 })).toBe("You set a 3% daily loss limit. You're down 3.4% today.");
  });
  it("size vs usual", () => {
    expect(d(rule("size_ratio", ">", 2, "remind"), { size_ratio: 3.1 })).toBe("You asked for a reminder above 2× your usual size. This trade is 3.1× your usual.");
  });
  it("trade size, risk, capital committed", () => {
    expect(d(rule("size_usd", ">", 500), { size_usd: 750 })).toBe("You asked Tilt to pause trades above $500 in size. This one is $750.");
    expect(d(rule("risk_pct", ">", 2), { action_type: "open", risk_pct: 2.4 })).toBe("You asked Tilt to pause trades risking above 2% of your account. This one risks 2.4%.");
    expect(d(rule("risk_pct_of_account", ">", 2, "pause", ["add"]), { action_type: "add", risk_pct_of_account: 2.4 })).toContain("After this add the position would risk 2.4%.");
    expect(d(rule("collateral_exposure_pct", ">", 20), { action_type: "open", collateral_exposure_pct: 25 })).toBe(
      "You asked Tilt to pause trades committing above 20% of your account. This one commits 25%.",
    );
  });
  it("action, market, side, stop", () => {
    expect(d(rule("action_type", "=", "open", "remind"), { action_type: "open" })).toBe("You asked Tilt to remind you about opening a position. This is opening a position.");
    expect(d(rule("asset", "=", "SOL"), { asset: "SOL" })).toBe("You asked Tilt to pause trades on SOL. This trade is on SOL.");
    expect(d(rule("side", "=", "short"), { side: "short" })).toBe("You asked Tilt to pause short trades. This one is a short.");
    expect(d(rule("has_stop", "=", false), { has_stop: false })).toBe("You asked Tilt to pause positions with no stop. This position would have no stop.");
    expect(d(rule("no_stop_at_open", "=", true), { no_stop_at_open: true })).toBe("You asked Tilt to pause opening without a stop. This trade has no stop.");
  });
  it("losses, price moves, stop vs volatility, crowding, trending, US hours", () => {
    expect(d(rule("losses_today", ">=", 3), { losses_today: 3 })).toBe("You asked Tilt to pause trading once you've had at least 3 losing trades today. You've had 3 losing trades today.");
    expect(d(rule("run_up_1h_pct", ">", 5), { run_up_1h_pct: 6.2, asset: "SOL" })).toBe("You asked Tilt to pause trades when the price has moved above 5% in the last hour. SOL is up 6.2% over the last hour.");
    expect(d(rule("run_up_4h_pct", "<", -5), { run_up_4h_pct: -7 })).toContain("It is down 7% over the last 4 hours.");
    expect(d(rule("stop_vs_volatility", "<", 1), { stop_vs_volatility: 0.6 })).toBe("You asked Tilt to pause stops below 1× the typical move. Your stop is 0.6× the typical move.");
    expect(d(rule("funding_crowding_pct", ">", 80), { funding_crowding_pct: 85 })).toBe("You asked Tilt to pause trades when your side's crowding is above 80 out of 100. Your side's crowding is 85 out of 100.");
    expect(d(rule("trending", "=", true), { trending: true, asset: "SOL" })).toBe("You asked Tilt to pause trades on trending coins. SOL is trending.");
    expect(d(rule("us_market_open", "=", true), { us_market_open: true })).toBe("You asked Tilt to pause trades while US markets are open. US markets are open now.");
    expect(d(rule("chase_z", ">", 2), { chase_z: 2.46 })).toBe("You asked Tilt to pause trades that chase the last hour's move above 2× normal hourly volatility. This one follows a move of 2.5× normal hourly volatility.");
  });
  it("market states use plain words, never enum names", () => {
    expect(d(rule("mood", "=", "extreme_fear", "remind"), { mood: "extreme_fear" })).toBe("You asked Tilt to remind you about trades when the market mood is extreme fear. The market mood is extreme fear right now.");
    expect(d(rule("volatility", "=", "high"), { volatility: "high" })).toBe("You asked Tilt to pause trades when volatility is high. Volatility is high right now.");
    expect(d(rule("trend", "!=", "up"), { trend: "down" })).toBe("You asked Tilt to pause trades when the market trend is not up. The market trend is down right now.");
  });
  it("every fact in the catalog has a template (none falls back by accident)", () => {
    for (const id of FACT_IDS) {
      const f = FACTS[id];
      const value = f.kind === "number" ? 1 : f.kind === "boolean" ? true : (f.values?.[0] ?? "x");
      const v = { [id]: value, action_type: "open", asset: "SOL", side: "long" } as Partial<FactValues>;
      const text = d(rule(id, f.kind === "number" ? ">" : "=", value as number), v, { stopFrom: 2, stopTo: 1, priceVsEntryPct: -1 });
      expect(text, id).toMatch(/^You (asked|set)/);
    }
  });
});

describe("the fallback and the trader's own words", () => {
  it("a missing value gives one plain short readback, never a guess", () => {
    expect(d(rule("leverage", ">", 5), { action_type: "open" })).toBe("Make me pause if leverage is above 5x · opens only.");
    expect(d(rule("stop_widened_underwater", "=", true, "block", ["move_stop"]), { stop_widened_underwater: true })).toBe("Stop me if I move my stop further away while the position is losing.");
  });
  it("never quotes the trader's own words", () => {
    expect(d(rule("leverage", ">", 5), { action_type: "open", leverage: 6 })).not.toContain("private");
    expect(d(rule("leverage", ">", 5), { action_type: "open" })).not.toContain("private");
  });
  it("several conditions: every ask, then every number", () => {
    const r = { ...rule("leverage", ">", 5), if: [{ fact: "leverage", op: ">", value: 5 }, { fact: "cooldown_min", op: "<", value: 15 }] } as Rule;
    expect(d(r, { action_type: "open", leverage: 6, cooldown_min: 4 })).toBe(
      "You asked Tilt to pause trades above 5x leverage. You asked for 15 minutes after a loss. This one is 6x. Your last loss was 4 minutes ago.",
    );
  });
});
