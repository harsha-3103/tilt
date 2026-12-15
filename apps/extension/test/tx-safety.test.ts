// The transaction safety matrix, end to end through decide(): every case gets the SAME hostile rule
// ("block every action"), so what comes out is the cap the matrix allows, not what the rules wanted.
// Real transaction bytes where we have them (all SOL long); synthetic decoded transactions, built
// from real position addresses and run through the same normalize → classify → check path, otherwise.
import { generateKeyPairSync } from "node:crypto";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { RULE_ACTION_TYPES, RuleSchema, classifyTx, positionPdas, type DecodedTx, type FactPosition, type RawInstruction } from "@tilt/core";
import { testContext as demoContext } from "./helpers/context";
import { decide, decideDecoded, type Decision } from "../lib/decide";
import { PassBook } from "../lib/pass";
import { loadFixture, toBytes } from "../../../packages/core/test/helpers/fixtures";

const NOW = Date.parse("2026-12-13T10:00:00Z");
const T = "2026-12-13T00:00:00.000Z";
/** Together they fire on every action type, always: the strictest thing a trader could write. */
const blockRule = (id: string, op: "=" | "!=") =>
  RuleSchema.parse({ id, when: [...RULE_ACTION_TYPES], if: [{ fact: "action_type", op, value: "open" }], then: "block", traderWords: "test: block everything", createdAt: T, updatedAt: T });
const BLOCK_ALL = [blockRule("block-opens", "="), blockRule("block-the-rest", "!=")];
const ctx = (positions: FactPosition[]) => ({ ...demoContext(positions, NOW, NOW), rules: BLOCK_ALL });
const real = (file: string, positions: FactPosition[]) => decide([toBytes(loadFixture(file))], ctx(positions), new PassBook(), NOW);
const synth = (ixs: RawInstruction[], positions: FactPosition[]) =>
  decideDecoded([{ version: 0, feePayer: OWNER, instructions: ixs } satisfies DecodedTx], ctx(positions), new PassBook(), NOW);
const classOf = (d: Decision) => d.txs.map((t) => t.class).join("+");

// Synthetic: a throwaway owner and its real Jupiter position addresses (so markets are identified).
const OWNER = bs58.encode(Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url"));
const pda = (asset: string, side: "long" | "short", collateral: string) => positionPdas(OWNER).find((p) => p.asset === asset && p.side === side && p.collateral === collateral)!.address;
const SOL_LONG = pda("SOL", "long", "SOL");
const SOL_SHORT = pda("SOL", "short", "USDC");
const ix = (name: string, position: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}): RawInstruction => ({
  program: "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu",
  name,
  args: { params },
  accounts: { owner: OWNER, position, ...extra },
});
const usd = (x: number) => String(Math.round(x * 1e6));
const solLong = (extra: Partial<FactPosition> = {}): FactPosition => ({ asset: "SOL", side: "long", sizeUsd: 100, entryPrice: 60, collateralUsd: 20, ...extra });
const solShort = (extra: Partial<FactPosition> = {}): FactPosition => ({ asset: "SOL", side: "short", sizeUsd: 100, entryPrice: 60, collateralUsd: 20, ...extra });

describe("transaction safety matrix (a 'block everything' rule is active in every case)", () => {
  it("open long: adds risk, the rules decide (block allowed)", () => {
    const d = real("open-2D41JoPR.json", []);
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
  });

  it("open short: adds risk, the rules decide (block allowed)", () => {
    const d = synth([ix("instantIncreasePosition", SOL_SHORT, { side: "Short", sizeUsdDelta: usd(100), collateralTokenDelta: usd(20) })], []);
    expect(d.results[0]!.action).toMatchObject({ type: "open", side: "short" });
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
  });

  it("increase: adds risk, the rules decide (block allowed)", () => {
    const d = real("open-2D41JoPR.json", [solLong()]); // same real bytes, with the position already open
    expect(d.results[0]!.action.type).toBe("add");
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
  });

  it("partial close: only reduces risk, never paused or blocked", () => {
    const d = synth([ix("instantDecreasePosition2", SOL_SHORT, { sizeUsdDelta: usd(30), entirePosition: false })], [solShort()]);
    expect(d.results[0]!.action.type).toBe("reduce");
    expect([classOf(d), d.kind]).toEqual(["reduces_only", "pass"]);
  });

  it("full close: only reduces risk, never paused or blocked", () => {
    const d = real("close-9W5ggXPE.json", [solLong()]);
    expect(d.results[0]!.action.type).toBe("close");
    expect([classOf(d), d.kind]).toEqual(["reduces_only", "pass"]);
  });

  it("tighten stop (long): only reduces risk, never paused or blocked", () => {
    const d = real("move-stop-2H2N4sZy.json", [solLong({ stopPrice: 50 })]); // real move to $55, from $50
    expect(d.results[0]!.action).toMatchObject({ type: "move_stop", stopPrice: 55, prevStopPrice: 50 });
    expect([classOf(d), d.kind]).toEqual(["reduces_only", "pass"]);
  });

  it("tighten stop (short): only reduces risk, never paused or blocked", () => {
    const d = synth(
      [ix("closePositionRequest3", SOL_SHORT, {}, { positionRequest: "req1" }), ix("instantCreateTpsl", SOL_SHORT, { triggerPrice: usd(65), triggerAboveThreshold: true })],
      [solShort({ stopPrice: 70 })],
    );
    expect(d.results[0]!.action).toMatchObject({ type: "move_stop", stopPrice: 65, prevStopPrice: 70 });
    expect([classOf(d), d.kind]).toEqual(["reduces_only", "pass"]);
  });

  it("widen stop (long): adds risk, the rules decide (block allowed)", () => {
    const d = real("move-stop-2H2N4sZy.json", [solLong({ stopPrice: 58 })]); // real move to $55, from $58
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
  });

  it("widen stop (short): adds risk, the rules decide (block allowed)", () => {
    const d = synth(
      [ix("closePositionRequest3", SOL_SHORT, {}, { positionRequest: "req1" }), ix("instantCreateTpsl", SOL_SHORT, { triggerPrice: usd(75), triggerAboveThreshold: true })],
      [solShort({ stopPrice: 70 })],
    );
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
  });

  it("cancel order: only reduces risk, never paused or blocked (a reminder at most)", () => {
    const d = real("cancel-order-5ULPa66U.json", [solLong({ stopPrice: 50 })]);
    expect(d.results[0]!.action.type).toBe("cancel_order");
    expect([classOf(d), d.kind]).toEqual(["reduces_only", "remind"]);
    expect(d.results[0]!.verdict.fired[0]!.then).toBe("remind"); // the block rule was lowered, and says why
    expect(d.results[0]!.verdict.safety).toMatch(/never paused or blocked/);
  });

  it("close + open in one tx: mixed, only the open is checked, a reminder at most", () => {
    const d = synth(
      [ix("instantDecreasePosition2", SOL_LONG, { sizeUsdDelta: usd(100), entirePosition: true }), ix("instantIncreasePosition", SOL_SHORT, { side: "Short", sizeUsdDelta: usd(100), collateralTokenDelta: usd(20) })],
      [solLong()],
    );
    expect(d.results.map((r) => r.action.type)).toEqual(["close", "open"]);
    expect([classOf(d), d.kind]).toEqual(["mixed", "remind"]);
    expect(d.results[0]!.verdict.safety).toBe("exits and reductions are never blocked"); // the close isn't checked
    expect(d.results[1]!.verdict.fired.map((f) => f.then)).toEqual(["remind"]); // the open is checked, capped
  });

  it("open + its own stop in one tx: adds (the stop is part of the open), the rules decide (block allowed)", () => {
    const d = synth(
      [ix("instantIncreasePosition", SOL_SHORT, { side: "Short", sizeUsdDelta: usd(100), collateralTokenDelta: usd(20) }), ix("instantCreateTpsl", SOL_SHORT, { triggerPrice: usd(66), triggerAboveThreshold: true })],
      [],
    );
    expect(d.results.map((r) => r.action.type)).toEqual(["open", "set_stop"]);
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
    expect(d.results[1]!.verdict.verdict).toBe("pass"); // the stop itself is never blocked
    expect(d.results[1]!.verdict.safety).toBe("adding a stop only lowers risk");
  });

  it("increase + its own stop in one tx: adds, the rules decide (block allowed)", () => {
    const d = synth(
      [ix("instantIncreasePosition", SOL_SHORT, { side: "Short", sizeUsdDelta: usd(50), collateralTokenDelta: usd(10) }), ix("instantCreateTpsl", SOL_SHORT, { triggerPrice: usd(66), triggerAboveThreshold: true })],
      [solShort()],
    );
    expect(d.results.map((r) => r.action.type)).toEqual(["add", "set_stop"]);
    expect([classOf(d), d.kind]).toEqual(["adds", "block"]);
  });

  it("open + a stop on a DIFFERENT, existing position: still mixed, a reminder at most", () => {
    const d = synth(
      [ix("instantIncreasePosition", SOL_SHORT, { side: "Short", sizeUsdDelta: usd(100), collateralTokenDelta: usd(20) }), ix("instantCreateTpsl", SOL_LONG, { triggerPrice: usd(55), triggerAboveThreshold: false })],
      [solLong()],
    );
    expect(d.results.map((r) => r.action.type)).toEqual(["open", "set_stop"]);
    expect([classOf(d), d.kind]).toEqual(["mixed", "remind"]);
  });

  it("open + tightening an existing stop in one tx: still mixed, a reminder at most", () => {
    const d = synth(
      [
        ix("instantIncreasePosition", SOL_SHORT, { side: "Short", sizeUsdDelta: usd(100), collateralTokenDelta: usd(20) }),
        ix("closePositionRequest3", SOL_LONG, {}, { positionRequest: "req1" }),
        ix("instantCreateTpsl", SOL_LONG, { triggerPrice: usd(55), triggerAboveThreshold: false }),
      ],
      [solLong({ stopPrice: 50 })],
    );
    expect(d.results.map((r) => r.action.type)).toEqual(["open", "move_stop"]);
    expect([classOf(d), d.kind]).toEqual(["mixed", "remind"]);
  });

  it("unknown instruction: fail open (released as unreadable, reason logged)", () => {
    const d = synth([ix("unknown(0123456789abcdef)", SOL_LONG)], [solLong()]);
    expect([classOf(d), d.kind]).toEqual(["unknown", "unreadable"]);
    expect(d.txs[0]!.reason).toMatch(/fail open/);
  });

  it("decode failure: fail open (released as unreadable, reason logged)", () => {
    const cut = (toBytes(loadFixture("open-2D41JoPR.json")) as Uint8Array).slice(0, 200); // a real tx, cut short
    const d = decide([cut], ctx([]), new PassBook(), NOW);
    expect([classOf(d), d.kind]).toEqual(["undecodable", "unreadable"]);
    expect(d.error).toBeTruthy();
    expect(d.txs[0]!.reason).toMatch(/^couldn't decode: Error: transaction message is cut short/);
  });
});

describe("matrix details", () => {
  it("a real keeper tx (unknown decreasePosition4 + cancel) is risk-reducing: never paused or blocked", () => {
    const d = real("keeper-close-3viaVAPg.json", [solLong()]);
    expect(d.results.map((r) => r.action.type)).toEqual(["unknown", "cancel_order"]);
    expect(classOf(d)).toBe("reduces_only");
    expect(["pass", "unreadable", "remind"]).toContain(d.kind);
  });
  it("an undecodable tx in a batch doesn't hide an open in another: the open is still checked", () => {
    const d = decide([new Uint8Array([9, 9, 9]), toBytes(loadFixture("open-2D41JoPR.json"))], ctx([]), new PassBook(), NOW);
    expect(classOf(d)).toBe("undecodable+adds");
    expect(d.kind).toBe("block");
  });
  it("a stop move whose previous stop is unknown counts as risk-adding (the rules run, as before)", () => {
    expect(classifyTx([{ venue: "jupiter-perps", type: "move_stop", asset: "SOL", side: "long", stopPrice: 55, contextMissing: true, raw: [] }]).class).toBe("adds");
  });
  it("a take-profit change alone is neutral: the rules decide, as before", () => {
    expect(classifyTx([{ venue: "jupiter-perps", type: "set_target", asset: "SOL", side: "long", targetPrice: 70, contextMissing: false, raw: [] }])).toMatchObject({ class: "neutral", max: "block" });
  });
});
