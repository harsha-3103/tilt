// The five coach limits that may come from the environment: defaults, overrides, bad values.
import { afterEach, describe, expect, it, vi } from "vitest";
import { coachLimits } from "../src/config";

afterEach(() => vi.restoreAllMocks());

describe("coachLimits", () => {
  it("defaults when nothing is set", () => {
    expect(coachLimits({})).toEqual({ dailyLimit: 30, history: 50, demoPerIpPerDay: 15, demoGlobalPerDay: 300, timeoutMs: 30_000 });
  });

  it("reads each override", () => {
    const env = { COACH_DAILY_LIMIT: "40", COACH_HISTORY: "20", DEMO_COACH_PER_IP_PER_DAY: "5", DEMO_COACH_GLOBAL_PER_DAY: "100", COACH_TIMEOUT_MS: "45000" };
    expect(coachLimits(env)).toEqual({ dailyLimit: 40, history: 20, demoPerIpPerDay: 5, demoGlobalPerDay: 100, timeoutMs: 45_000 });
  });

  it("ignores blank, zero, negative and non-whole values, naming the variable only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(coachLimits({ COACH_DAILY_LIMIT: " ", COACH_HISTORY: "0", DEMO_COACH_PER_IP_PER_DAY: "-3", COACH_TIMEOUT_MS: "1.5" })).toEqual(coachLimits({}));
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      "COACH_HISTORY is not a positive whole number; using the default.",
      "DEMO_COACH_PER_IP_PER_DAY is not a positive whole number; using the default.",
      "COACH_TIMEOUT_MS is not a positive whole number; using the default.",
    ]);
  });
});
