// Jupiter adapter against real mainnet transactions (test/fixtures, one SOL-long trader, Dec 2026).
// Timeline: open -> set stop $58 -> move stop to $55 -> close -> (keeper cancels leftover order)
//           -> open again -> close with a swap to USDC.
import { sha256 } from "@noble/hashes/sha256";
import { describe, expect, it } from "vitest";
import { decodeTransaction } from "../src/adapters/jupiter/decode";
import { normalize, type PositionContext } from "../src/adapters/jupiter/normalize";
import { identifyPosition } from "../src/adapters/jupiter/markets";
import { loadFixture, signatureMatches, toBytes, toVersionedTx, type Fixture } from "./helpers/fixtures";

const TRADER = "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
const SOL_LONG = "2R5yXLkPLbHCkRcMVXLLRs9eXYoXFCeSUFgaeKK2ir5Q";
const ALL = [
  "open-5GE3cfAi.json",
  "open-2D41JoPR.json",
  "set-stop-5HDYvnif.json",
  "move-stop-2H2N4sZy.json",
  "close-9W5ggXPE.json",
  "close-txyuCfoF.json",
  "cancel-order-5ULPa66U.json",
];
const solLong = (extra: Partial<PositionContext> = {}): PositionContext => ({
  asset: "SOL",
  side: "long",
  sizeUsd: 11.024522,
  entryPrice: 60,
  ...extra,
});
/** Decode straight from the bytes the wallet would see: no lookup tables, no RPC. */
const run = (name: string, opts?: Parameters<typeof normalize>[1]) => {
  const fx = loadFixture(name);
  return normalize(decodeTransaction(toBytes(fx)), opts);
};

describe("fixtures are the real signed bytes", () => {
  it.each(ALL)("%s: the original signature verifies over the rebuilt message", (name) => {
    expect(signatureMatches(loadFixture(name))).toBe(true);
  });
});

describe("decode", () => {
  it("finds only Perps instructions, with names and args", () => {
    const d = decodeTransaction(toBytes(loadFixture("close-txyuCfoF.json")));
    expect(d.version).toBe(0);
    expect(d.feePayer).toBe(TRADER);
    expect(d.instructions.map((i) => i.name)).toEqual(["setTokenLedger", "instantDecreasePosition2", "swapWithTokenLedger"]);
    expect(d.instructions[1]!.args.params).toMatchObject({ sizeUsdDelta: "0", entirePosition: true });
  });

  it("reads the signature from signed bytes", () => {
    const fx = loadFixture("open-5GE3cfAi.json");
    expect(decodeTransaction(toBytes(fx)).signature).toBe(fx.signature);
  });

  it("accepts a web3.js VersionedTransaction too", () => {
    const d = decodeTransaction(toVersionedTx(loadFixture("set-stop-5HDYvnif.json")));
    expect(d.instructions.map((i) => i.name)).toEqual(["instantCreateTpsl"]);
  });

  it("marks lookup-table accounts honestly, and resolves them when given the addresses", () => {
    const fx: Fixture = loadFixture("open-5GE3cfAi.json");
    const bare = decodeTransaction(toBytes(fx)).instructions[0]!;
    expect(bare.accounts.custody).toMatch(/^lookup#/);
    expect(bare.accounts.position).toBe(SOL_LONG); // the position account is always in the message
    const full = decodeTransaction(toBytes(fx), { lookupAddresses: fx.tx.meta.loadedAddresses }).instructions[0]!;
    expect(full.accounts.custody).toBe("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz");
  });

  it("names an instruction the IDL doesn't know as unknown(<hex>)", () => {
    // Overwrite instantCreateTpsl's 8-byte tag in the real bytes with one the IDL doesn't have.
    const bytes = Buffer.from(toBytes(loadFixture("set-stop-5HDYvnif.json")));
    const realTag = Buffer.from(sha256(new TextEncoder().encode("global:instant_create_tpsl")).subarray(0, 8));
    const at = bytes.indexOf(realTag);
    expect(at).toBeGreaterThan(0);
    Buffer.from("0102030405060708", "hex").copy(bytes, at);
    const decoded = decodeTransaction(new Uint8Array(bytes));
    expect(decoded.instructions[0]!.name).toBe("unknown(0102030405060708)");
    const actions = normalize(decoded);
    expect(actions).toHaveLength(1);
    expect(actions[0]!.type).toBe("unknown");
    expect(actions[0]!.note).toMatch(/couldn't read this trade/);
  });
});

describe("markets", () => {
  it("identifies the SOL long from the position address alone", () => {
    expect(identifyPosition(TRADER, SOL_LONG)).toMatchObject({ asset: "SOL", side: "long" });
  });
  it("returns undefined for an address that matches no known market", () => {
    expect(identifyPosition(TRADER, "11111111111111111111111111111111")).toBeUndefined();
  });
});

describe("normalize: open / add", () => {
  it("open without context: labelled open, flagged contextMissing", () => {
    const [a, ...rest] = run("open-5GE3cfAi.json");
    expect(rest).toHaveLength(0);
    expect(a).toMatchObject({
      venue: "jupiter-perps",
      type: "open",
      asset: "SOL",
      side: "long",
      sizeUsd: 11.024522,
      collateralToken: "SOL",
      collateralAmount: 0.17,
      contextMissing: true,
    });
    expect(a!.collateralUsd).toBeUndefined(); // SOL collateral needs a price
    expect(a!.raw.map((r) => r.name)).toEqual(["instantIncreasePosition"]);
  });

  it("open with context (no positions) and a SOL price: collateral in USD and leverage", () => {
    const [a] = run("open-2D41JoPR.json", { positions: [], prices: { SOL: 60 } });
    expect(a).toMatchObject({ type: "open", sizeUsd: 11.740719, collateralAmount: 0.18, contextMissing: false });
    expect(a!.collateralUsd).toBeCloseTo(10.8);
    expect(a!.leverage).toBeCloseTo(11.740719 / 10.8);
  });

  it("same instruction with an existing SOL long = add", () => {
    const [a] = run("open-2D41JoPR.json", { positions: [solLong()] });
    expect(a).toMatchObject({ type: "add", contextMissing: false });
  });

  it("an existing SHORT doesn't make a long an add", () => {
    const [a] = run("open-2D41JoPR.json", { positions: [solLong({ side: "short" })] });
    expect(a!.type).toBe("open");
  });
});

describe("normalize: close / reduce", () => {
  it.each(["close-9W5ggXPE.json", "close-txyuCfoF.json"])("%s = close (entirePosition), no context needed", (name) => {
    const actions = run(name);
    expect(actions).toHaveLength(1); // setTokenLedger / swapWithTokenLedger are helpers, not actions
    expect(actions[0]).toMatchObject({ type: "close", asset: "SOL", side: "long", contextMissing: false });
  });

  it("close picks up the full size from context", () => {
    const [a] = run("close-9W5ggXPE.json", { positions: [solLong()] });
    expect(a!.sizeUsd).toBe(11.024522);
  });

  // No real partial close captured yet: this flips entirePosition on a REAL fixture's decoded data.
  it("entirePosition false with a smaller size = reduce (modified real fixture)", () => {
    const d = decodeTransaction(toBytes(loadFixture("close-9W5ggXPE.json")));
    Object.assign(d.instructions[0]!.args.params as object, { entirePosition: false, sizeUsdDelta: "5000000" });
    const [a] = normalize(d, { positions: [solLong()] });
    expect(a).toMatchObject({ type: "reduce", sizeUsd: 5 });
  });
});

describe("normalize: stops and targets", () => {
  it("long + trigger below = set_stop at $58", () => {
    const [a] = run("set-stop-5HDYvnif.json");
    expect(a).toMatchObject({ type: "set_stop", asset: "SOL", side: "long", stopPrice: 58, contextMissing: false });
  });

  it("long + trigger above = set_target (modified real fixture)", () => {
    const d = decodeTransaction(toBytes(loadFixture("set-stop-5HDYvnif.json")));
    (d.instructions[0]!.args.params as Record<string, unknown>).triggerAboveThreshold = true;
    const [a] = normalize(d);
    expect(a).toMatchObject({ type: "set_target", targetPrice: 58 });
  });

  it("cancel + new stop = move_stop from $58 to $55 with context", () => {
    const actions = run("move-stop-2H2N4sZy.json", { positions: [solLong({ stopPrice: 58 })] });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "move_stop", stopPrice: 55, prevStopPrice: 58, contextMissing: false });
    expect(actions[0]!.raw.map((r) => r.name)).toEqual(["closePositionRequest3", "instantCreateTpsl"]);
  });

  it("move_stop without context: still a move, previous stop unknown, flagged", () => {
    const [a] = run("move-stop-2H2N4sZy.json");
    expect(a).toMatchObject({ type: "move_stop", stopPrice: 55, contextMissing: true });
    expect(a!.prevStopPrice).toBeUndefined();
  });

  it("closePositionRequest3 alone = cancel_order", () => {
    const actions = run("cancel-order-5ULPa66U.json");
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "cancel_order", asset: "SOL", side: "long" });
  });
});

describe("normalize: never guess", () => {
  it("unsupported Perps instruction = unknown", () => {
    const d = decodeTransaction(toBytes(loadFixture("set-stop-5HDYvnif.json")));
    d.instructions[0]!.name = "instantUpdateTpsl";
    const [a] = normalize(d);
    expect(a!.type).toBe("unknown");
    expect(a!.note).toMatch(/couldn't read this trade/);
  });

  it("position address from an unlisted market: asset unknown, stop/target unreadable", () => {
    const d = decodeTransaction(toBytes(loadFixture("set-stop-5HDYvnif.json")));
    d.instructions[0]!.accounts.position = "11111111111111111111111111111111";
    const [a] = normalize(d);
    expect(a).toMatchObject({ type: "unknown", asset: "unknown", side: "unknown" });
  });

  it("increase on an unlisted market: asset unknown, side from the args", () => {
    const d = decodeTransaction(toBytes(loadFixture("open-5GE3cfAi.json")));
    d.instructions[0]!.accounts.position = "11111111111111111111111111111111";
    const [a] = normalize(d, { positions: [] });
    expect(a).toMatchObject({ type: "open", asset: "unknown", side: "long", contextMissing: true });
  });
});
