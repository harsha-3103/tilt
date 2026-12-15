// Facts -> checker -> readback, driven by the REAL Jupiter fixtures from the adapter tests.
// Story: one SOL-long trader. Each test feeds a real signed transaction through
// decode -> normalize -> computeFacts -> check, exactly as the doorway will.
import { describe, expect, it } from "vitest";
import { decodeTransaction } from "../src/adapters/jupiter/decode";
import { normalize } from "../src/adapters/jupiter/normalize";
import type { Action } from "../src/action";
import { computeFacts, type FactContext, type FactPosition } from "../src/facts/compute";
import { check } from "../src/rules/check";
import { readback } from "../src/rules/readback";
import { RuleSchema, type Rule } from "../src/rules/schema";
import { loadFixture, toBytes } from "./helpers/fixtures";

const NOW = Date.parse("2026-12-09T15:00:00Z"); // Wednesday 10:00 in New York
const T = "2026-12-01T00:00:00.000Z";

/** Every rule goes through the real schema, so tests only use rules that could be stored. */
const rule = (r: Omit<Rule, "traderWords" | "createdAt" | "updatedAt"> & { traderWords?: string }): Rule =>
  RuleSchema.parse({ traderWords: "", createdAt: T, updatedAt: T, ...r });

const solLong = (extra: Partial<FactPosition> = {}): FactPosition => ({
  asset: "SOL",
  side: "long",
  sizeUsd: 11.024522,
  entryPrice: 60,
  collateralUsd: 10,
  ...extra,
});

const ctxWith = (positions: FactPosition[] | undefined, extra: Partial<FactContext> = {}): FactContext => ({
  now: NOW,
  positions,
  accountValueUsd: 1000,
  prices: { SOL: 60 },
  ...extra,
});

/** The doorway's path: bytes -> Action[] (positions + prices feed the adapter too). */
function actionsFrom(fixture: string, positions?: FactPosition[], tweak?: (args: Record<string, unknown>) => void) {
  const d = decodeTransaction(toBytes(loadFixture(fixture)));
  if (tweak) tweak(d.instructions[0]!.args.params as Record<string, unknown>);
  return normalize(d, { positions, prices: { SOL: 60 } });
}
const verdictFor = (a: Action, ctx: FactContext, rules: Rule[]) => check(computeFacts(a, ctx), rules);

// ---- the rules used below ----
const noLooserStops = rule({
  id: "no-looser-stops",
  when: ["move_stop"],
  if: [{ fact: "stop_moved_away_pct", op: ">", value: 0 }],
  then: "block",
  traderWords: "Never move my stop further away.",
});
const maxLeverage5 = rule({
  id: "max-5x",
  when: ["open", "add"],
  if: [{ fact: "leverage", op: ">", value: 5 }],
  then: "block",
});
const neverClose = rule({
  id: "never-close", // a bad rule on purpose: the safety gate must ignore it
  when: ["close"],
  if: [{ fact: "action_type", op: "=", value: "close" }],
  then: "block",
});
const blockAnyStopChange = rule({
  id: "block-stop-changes", // also bad on purpose: tightening must still pass
  when: ["move_stop", "set_stop"],
  if: [{ fact: "has_stop", op: "=", value: true }],
  then: "block",
});
const maxRisk2 = rule({
  id: "max-risk-2",
  when: ["open", "add"],
  if: [{ fact: "risk_pct_of_account", op: ">", value: 2 }],
  then: "block",
});
const keepMyStop = rule({
  id: "keep-my-stop",
  when: ["cancel_order"],
  if: [{ fact: "has_stop", op: "=", value: false }],
  then: "block",
});

describe("rules on real transactions", () => {
  it("move stop $58 -> $55 + 'stop_moved_away_pct > 0 -> block' = block", () => {
    const positions = [solLong({ stopPrice: 58 })];
    const [a] = actionsFrom("move-stop-2H2N4sZy.json", positions);
    const v = verdictFor(a!, ctxWith(positions), [noLooserStops]);
    expect(v.verdict).toBe("block");
    expect(v.fired).toEqual([
      {
        ruleId: "no-looser-stops",
        then: "block",
        reason: "stop moved 5.2% further away, $58 -> $55",
        traderWords: "Never move my stop further away.",
      },
    ]);
    expect(readback(noLooserStops)).toBe("Stop me if I move my stop further away.");
  });

  it.each(["close-9W5ggXPE.json", "close-txyuCfoF.json"])("%s + any rule = pass (safety gate)", (name) => {
    const positions = [solLong({ stopPrice: 58 })];
    const [a] = actionsFrom(name, positions);
    const v = verdictFor(a!, ctxWith(positions), [neverClose, noLooserStops, maxLeverage5, maxRisk2, keepMyStop]);
    expect(v).toEqual({ verdict: "pass", fired: [], skipped: [], safety: "exits and reductions are never blocked" });
    expect(readback(neverClose)).toBe("Stop me if I close a position.");
  });

  it("partial reduce + any rule = pass (modified real close fixture)", () => {
    const positions = [solLong()];
    const [a] = actionsFrom("close-9W5ggXPE.json", positions, (p) =>
      Object.assign(p, { entirePosition: false, sizeUsdDelta: "5000000" }),
    );
    expect(a!.type).toBe("reduce");
    const neverReduce = rule({
      id: "never-reduce",
      when: ["reduce"],
      if: [{ fact: "action_type", op: "=", value: "reduce" }],
      then: "block",
    });
    expect(verdictFor(a!, ctxWith(positions), [neverReduce]).verdict).toBe("pass");
    expect(readback(neverReduce)).toBe("Stop me if I reduce a position.");
  });

  it("open at 12x + 'leverage > 5 -> block' = block (modified real open fixture)", () => {
    // Real open with 0.18 SOL ($10.80) collateral; size raised to $129.60 = 12x.
    const [a] = actionsFrom("open-2D41JoPR.json", [], (p) => (p.sizeUsdDelta = "129600000"));
    expect(a!.type).toBe("open");
    const v = verdictFor(a!, ctxWith([]), [maxLeverage5]);
    expect(v.verdict).toBe("block");
    expect(v.fired[0]!.reason).toBe("leverage for this trade is 12x, $129.6 size on $10.8 collateral");
    expect(readback(maxLeverage5)).toBe(
      "Stop me if my leverage (for an add: the whole position's after it) is above 5x when I open a position or add to a position.",
    );
  });

  it("an add at 1.1x on its own that makes the position 7x = block (leverage is the RESULT)", () => {
    // Existing $133.86 on $10 collateral + the real $11.74 / $10.80 add = $145.60 on $20.80 = 7x.
    const positions = [solLong({ sizeUsd: 133.859281, collateralUsd: 10 })];
    const [a] = actionsFrom("open-2D41JoPR.json", positions);
    expect(a!.type).toBe("add");
    expect(a!.leverage).toBeCloseTo(1.09, 2); // the add by itself looks harmless
    const v = verdictFor(a!, ctxWith(positions), [maxLeverage5]);
    expect(v.verdict).toBe("block");
    expect(v.fired[0]!.reason).toBe("position leverage after this add is 7x, $145.6 size on $20.8 collateral");
  });

  it("tighter stop ($52 -> $55 on a long) = pass, even with a rule that would block it", () => {
    const positions = [solLong({ stopPrice: 52 })];
    const [a] = actionsFrom("move-stop-2H2N4sZy.json", positions);
    const v = verdictFor(a!, ctxWith(positions), [noLooserStops, blockAnyStopChange]);
    expect(v).toMatchObject({ verdict: "pass", fired: [], safety: "tightening a stop is never blocked" });
    expect(readback(blockAnyStopChange)).toBe("Stop me if the position has a stop when I move a stop or set a stop.");
  });

  it("setting a first stop = pass, even with a rule that would block it", () => {
    const [a] = actionsFrom("set-stop-5HDYvnif.json", [solLong()]);
    expect(verdictFor(a!, ctxWith([solLong()]), [blockAnyStopChange]).verdict).toBe("pass");
  });

  it("move stop with no previous stop known: not treated as tightening, the rule is skipped", () => {
    const [a] = actionsFrom("move-stop-2H2N4sZy.json"); // no positions: prevStopPrice unknown
    const v = verdictFor(a!, ctxWith(undefined), [noLooserStops]);
    expect(v.verdict).toBe("pass");
    expect(v.safety).toBeUndefined();
    expect(v.skipped).toEqual([
      { ruleId: "no-looser-stops", reason: "skipped: missing data (stop_moved_away_pct)" },
    ]);
  });

  it("missing data: open without context or price = risk rule skipped, not fired", () => {
    const [a] = actionsFrom("open-5GE3cfAi.json"); // no positions -> contextMissing
    const v = verdictFor(a!, ctxWith(undefined, { prices: {} }), [maxRisk2, maxLeverage5]);
    expect(v.verdict).toBe("pass");
    expect(v.fired).toEqual([]);
    expect(v.skipped).toEqual([
      { ruleId: "max-risk-2", reason: "skipped: missing data (risk_pct_of_account)" },
      { ruleId: "max-5x", reason: "skipped: missing data (leverage)" },
    ]);
    expect(readback(maxRisk2)).toBe(
      "Stop me if the risk on this position (for an add: the whole position's after it) is above 2% when I open a position or add to a position.",
    );
  });

  it("a known condition that fails beats missing data: not fired, not skipped", () => {
    const [a] = actionsFrom("open-5GE3cfAi.json");
    const r = rule({
      id: "risky-short",
      when: ["open"],
      if: [
        { fact: "side", op: "=", value: "short" },
        { fact: "leverage", op: ">", value: 5 },
      ],
      then: "block",
    });
    const v = verdictFor(a!, ctxWith(undefined), [r]);
    expect(v).toEqual({ verdict: "pass", fired: [], skipped: [] });
    expect(readback(r)).toBe("Stop me if the side is short and my leverage for the trade is above 5x when I open a position.");
  });

  it("unknown instruction = unreadable, whatever the rules", () => {
    const d = decodeTransaction(toBytes(loadFixture("set-stop-5HDYvnif.json")));
    d.instructions[0]!.name = "instantUpdateTpsl";
    const [a] = normalize(d);
    expect(verdictFor(a!, ctxWith([]), [blockAnyStopChange])).toEqual({ verdict: "unreadable", fired: [], skipped: [] });
  });
});

describe("cancel_order is NOT in the safety gate", () => {
  it("cancelling the ONLY stop leaves no stop: 'has_stop = false -> block' = block", () => {
    const positions = [solLong({ stopPrice: 55 })];
    const [a] = actionsFrom("cancel-order-5ULPa66U.json", positions);
    expect(a!.type).toBe("cancel_order");
    const v = verdictFor(a!, ctxWith(positions), [keepMyStop]);
    expect(v.verdict).toBe("block");
    expect(v.fired[0]!.reason).toBe("the position has no stop");
    expect(readback(keepMyStop)).toBe("Stop me if the position has no stop when I cancel an order.");
  });

  it("position has a stop AND a target: can't tell which was cancelled, rule skipped", () => {
    const positions = [solLong({ stopPrice: 55, targetPrice: 70 })];
    const [a] = actionsFrom("cancel-order-5ULPa66U.json", positions);
    const v = verdictFor(a!, ctxWith(positions), [keepMyStop]);
    expect(v.verdict).toBe("pass");
    expect(v.skipped).toEqual([{ ruleId: "keep-my-stop", reason: "skipped: missing data (has_stop)" }]);
  });

  it("no positions known: rule skipped", () => {
    const [a] = actionsFrom("cancel-order-5ULPa66U.json");
    expect(verdictFor(a!, ctxWith(undefined), [keepMyStop]).skipped).toHaveLength(1);
  });
});

describe("checker details", () => {
  it("strictest wins: remind + pause + block = block, all three listed", () => {
    const positions = [solLong({ stopPrice: 58 })];
    const [a] = actionsFrom("move-stop-2H2N4sZy.json", positions);
    const soft = (id: string, then: "remind" | "pause") => rule({ ...noLooserStops, id, then });
    const v = verdictFor(a!, ctxWith(positions), [soft("r", "remind"), noLooserStops, soft("p", "pause")]);
    expect(v.verdict).toBe("block");
    expect(v.fired.map((f) => f.then)).toEqual(["remind", "block", "pause"]);
    expect(readback(soft("r", "remind"))).toBe("Remind me if I move my stop further away.");
    expect(readback(soft("p", "pause"))).toBe("Make me pause if I move my stop further away.");
  });

  it("asset filter: a SOL-only rule ignores other markets", () => {
    const positions = [solLong({ stopPrice: 58 })];
    const [a] = actionsFrom("move-stop-2H2N4sZy.json", positions);
    const btcOnly = rule({ ...noLooserStops, id: "btc", assets: ["BTC"] });
    const solOnly = rule({ ...noLooserStops, id: "sol", assets: ["SOL"] });
    expect(verdictFor(a!, ctxWith(positions), [btcOnly]).verdict).toBe("pass");
    expect(verdictFor(a!, ctxWith(positions), [solOnly]).verdict).toBe("block");
    expect(readback(solOnly)).toBe("Stop me if I move my stop further away on SOL.");
  });

  it("readback: thresholds, booleans and 'any action'", () => {
    const allTypes = ["open", "add", "reduce", "close", "set_stop", "move_stop", "set_target", "move_target", "cancel_order"] as const;
    expect(
      readback(rule({ id: "a", when: ["move_stop"], if: [{ fact: "stop_moved_away_pct", op: ">", value: 2 }], then: "pause" })),
    ).toBe("Make me pause if I move my stop more than 2% further away.");
    expect(
      readback(
        rule({
          id: "b",
          when: ["open"],
          if: [
            { fact: "losses_today", op: ">=", value: 3 },
            { fact: "minutes_since_last_loss", op: "<", value: 30 },
          ],
          then: "pause",
        }),
      ),
    ).toBe("Make me pause if the number of losing trades today is at least 3 and the time since my last loss is below 30 min when I open a position.");
    expect(
      readback(rule({ id: "c", when: [...allTypes], if: [{ fact: "us_market_open", op: "!=", value: true }], then: "remind" })),
    ).toBe("Remind me if the US stock market is closed.");
  });
});

describe("rule schema", () => {
  const base = { id: "x", when: ["open"], then: "block", traderWords: "", createdAt: T, updatedAt: T };
  const ok = (cond: object) => RuleSchema.safeParse({ ...base, if: [cond] }).success;

  it("accepts valid conditions", () => {
    expect(ok({ fact: "leverage", op: ">", value: 5 })).toBe(true);
    expect(ok({ fact: "has_stop", op: "=", value: false })).toBe(true);
    expect(ok({ fact: "side", op: "!=", value: "short" })).toBe(true);
  });

  it("rejects values that don't fit the fact", () => {
    expect(ok({ fact: "leverage", op: ">", value: "high" })).toBe(false); // not a number
    expect(ok({ fact: "leverage", op: ">", value: 9999 })).toBe(false); // out of range
    expect(ok({ fact: "has_stop", op: ">", value: true })).toBe(false); // > on a boolean
    expect(ok({ fact: "side", op: "=", value: "sideways" })).toBe(false); // not an allowed value
    expect(ok({ fact: "made_up_fact", op: "=", value: 1 })).toBe(false); // not in the catalog
  });

  it("rejects 'unknown' as a target action and a bad outcome", () => {
    expect(RuleSchema.safeParse({ ...base, when: ["unknown"], if: [{ fact: "leverage", op: ">", value: 5 }] }).success).toBe(false);
    expect(RuleSchema.safeParse({ ...base, then: "warn", if: [{ fact: "leverage", op: ">", value: 5 }] }).success).toBe(false);
  });
});
