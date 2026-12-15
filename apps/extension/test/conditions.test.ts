import { describe, expect, it } from "vitest";
import { assetLine, conditionsLine } from "../lib/conditions";

describe("market conditions in one line", () => {
  it("fear & greed first, then the most notable volatility", () => {
    expect(conditionsLine({ fearGreed: "Extreme Fear", assets: { BTC: { volatility: "high", trend: "down", mood: "fear" }, SOL: { volatility: "normal", trend: null, mood: null } } })).toBe("Extreme fear · BTC volatility high");
  });
  it("no fear & greed: the most common asset mood", () => {
    expect(conditionsLine({ assets: { SOL: { volatility: "normal", trend: "up", mood: "greed" }, ETH: { volatility: "normal", trend: "up", mood: "greed" } } })).toBe("Greed · Volatility normal");
  });
  it("enum words are plain words", () => {
    expect(conditionsLine({ fearGreed: "Extreme_fear", assets: { BTC: { volatility: "low", trend: null, mood: null } } })).toBe("Extreme fear · Volatility low");
    expect(conditionsLine({ assets: { SOL: { volatility: "low", trend: null, mood: "extreme_greed" } } })).toBe("Extreme greed · Volatility low");
  });
  it("nothing yet: says so", () => {
    expect(conditionsLine(undefined)).toBe("No market data yet");
  });
  it("one asset's row in words", () => {
    expect(assetLine({ volatility: "high", trend: "ranging", mood: "extreme_fear" })).toBe("volatility high · ranging · extreme fear");
  });
});
