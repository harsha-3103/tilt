// Opens paid in another token (USDC): Jupiter sends setTokenLedger + instantIncreasePositionPreSwap +
// instantIncreasePosition. Until 16 Dec the collateral of these came out unknown, so leverage was
// unknown and every leverage rule was silently skipped (the real 11.8x open below went through a 2x block rule).
import { describe, expect, it } from "vitest";
import { decodeTransaction } from "../src/adapters/jupiter/decode";
import { normalize } from "../src/adapters/jupiter/normalize";
import { CUSTODIES, paidValueUsd, type Custody } from "../src/adapters/jupiter/markets";
import { computeFacts } from "../src/facts/compute";
import { check } from "../src/rules/check";
import { RuleSchema } from "../src/rules/schema";
import { loadFixture, toBytes } from "./helpers/fixtures";

const open = (name: string, opts: Parameters<typeof normalize>[1]) => {
  const actions = normalize(decodeTransaction(toBytes(loadFixture(name))), opts);
  expect(actions).toHaveLength(1);
  return actions[0]!;
};
const T = "2026-12-15T00:00:00.000Z";
const cap = (x: number) => RuleSchema.parse({ id: `max-${x}x`, when: ["open", "add"], if: [{ fact: "leverage", op: ">", value: x }], then: "block", traderWords: "never above", createdAt: T, updatedAt: T });

describe("USDC-paid opens (real transactions from 15 Dec)", () => {
  it("64yTcc: $129.97 on $11.03 USDC is 11.8x, as on chain", () => {
    const a = open("open-preswap-usdc-64yTccYf.json", { positions: [], prices: { SOL: 55.2 } });
    expect(a.type).toBe("open");
    expect(a.collateralUsd).toBeCloseTo(11.029123, 5);
    expect(a.leverage).toBeCloseTo(11.78, 2);
  });

  it("GGTan6: $12.75 on $11.61 USDC is 1.1x", () => {
    const a = open("open-preswap-usdc-GGTan68x.json", { positions: [], prices: { SOL: 56.1 } });
    expect(a.leverage).toBeCloseTo(1.098, 2);
  });

  it("a 2x block rule now BLOCKS the real 11.8x open (it was skipped before)", () => {
    const a = open("open-preswap-usdc-64yTccYf.json", { positions: [], prices: { SOL: 55.2 } });
    const v = check(computeFacts(a, { now: Date.parse(T), positions: [] }), [cap(2)]);
    expect(v.verdict).toBe("block");
    expect(v.skipped).toEqual([]);
  });

  it("without a SOL price the collateral stays unknown (never guessed)", () => {
    const a = open("open-preswap-usdc-64yTccYf.json", { positions: [], prices: {} });
    expect(a.collateralUsd).toBeUndefined();
    expect(a.leverage).toBeUndefined();
  });

  it("the SOL price may come from CoinGecko's onchain price by mint instead", () => {
    const sol = CUSTODIES.find((c) => c.symbol === "SOL")!;
    const a = open("open-preswap-usdc-64yTccYf.json", { positions: [], tokenPrices: { [sol.mint]: 55.2 } });
    expect(a.leverage).toBeCloseTo(11.78, 2);
  });
});

describe("paidValueUsd", () => {
  const prices: Record<string, number> = { SOL: 55, ETH: 1400, BTC: 45000 };
  const priceOf = (c: Custody) => (c.stable ? 1 : prices[c.symbol]);

  it("stablecoins agree on the value: the answer", () => {
    expect(paidValueUsd(11_029_123, 10.46, priceOf)?.usd).toBeCloseTo(11.029, 3);
  });

  it("nothing fits (minimum out way off): unknown", () => {
    expect(paidValueUsd(11_029_123, 500, priceOf)).toBeUndefined();
  });

  it("two tokens fit with different values: unknown, never a guess", () => {
    // 1 SOL-decimals unit priced so SOL and USDC both fit but disagree by 10%.
    const amount = 10_000_000; // 10 USDC (6 dec) or 0.01 SOL (9 dec)
    const close = (c: Custody) => (c.symbol === "SOL" ? 1100 : c.stable ? 1 : undefined);
    expect(paidValueUsd(amount, 9.5, close)).toBeUndefined();
  });

  it("a non-stable, non-major token priced only by mint (CoinGecko onchain) is valued", () => {
    const bonkLike: Custody = { symbol: "BONK", custody: "x", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5, stable: false };
    const byMint: Record<string, number> = { [bonkLike.mint]: 0.00002 };
    const priceOfMint = (c: Custody) => (c.stable ? 1 : byMint[c.mint]);
    // 500,000 tokens (5 decimals) paid = $10; minimum out worth $9.70.
    const v = paidValueUsd(50_000_000_000, 9.7, priceOfMint, [...CUSTODIES, bonkLike]);
    expect(v?.token).toBe("BONK");
    expect(v?.usd).toBeCloseTo(10, 6);
    // No CoinGecko price for it: unknown.
    expect(paidValueUsd(50_000_000_000, 9.7, (c) => (c.stable ? 1 : undefined), [bonkLike])).toBeUndefined();
  });
});
