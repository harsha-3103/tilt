// What the price did after the trader exited: side-adjusted for longs and shorts, the 24 h / 72 h
// moves, the peak and trough, and the one-line summary. Made-up prices (no wallet, no market data).
import { describe, expect, it } from "vitest";
import { afterExit, afterExitMarks, afterExitSummary, markLabels, moveSinceExit, noAfterExitText, sinceLeftText, priceAt, signedPct, type ReplayChart } from "../src/engine/trade-replay";

const H = 3_600_000;
const OPEN = Date.parse("2026-11-01T10:00:00Z");
const CLOSE = OPEN + 2 * H;

/** A chart whose price after the exit follows `after(h)` for each hour h = 1..hours. */
function chart(side: "long" | "short", exitPrice: number, after: (h: number) => number, hours = 72): ReplayChart {
  const before = Array.from({ length: 27 }, (_, i) => ({ t: OPEN - 24 * H + i * H, p: 100 }));
  const post = Array.from({ length: hours }, (_, i) => ({ t: CLOSE + (i + 1) * H, p: after(i + 1) }));
  return {
    tradeId: "t", asset: "SOL", side, from: OPEN - 24 * H, to: CLOSE + 72 * H, openAt: OPEN, closeAt: CLOSE,
    prices: [...before, ...post],
    events: [{ t: OPEN, kind: "entry", price: 100 }, { t: CLOSE, kind: "exit", price: exitPrice }],
    stopSteps: [], source: "synthetic", credit: "", empty: null,
  };
}

describe("moveSinceExit", () => {
  it("a long gains when the price rises; a short gains when it falls", () => {
    expect(moveSinceExit("long", 100, 110)).toEqual({ change: expect.closeTo(10, 9), forYou: expect.closeTo(10, 9) });
    expect(moveSinceExit("short", 100, 110)).toEqual({ change: expect.closeTo(10, 9), forYou: expect.closeTo(-10, 9) });
    expect(moveSinceExit("short", 100, 92).forYou).toBeCloseTo(8, 9);
  });
});

describe("afterExit", () => {
  it("long: rose 12% at 18 h, ended +8% at 72 h: peak +12 at 18 h, 24 h and 72 h side-adjusted", () => {
    const up = (h: number) => (h <= 18 ? 100 + (12 * h) / 18 : 112 - ((h - 18) * 4) / 54);
    const a = afterExit(chart("long", 100, up))!;
    expect(a.hours).toBe(72);
    expect(a.peak).toMatchObject({ hoursAfter: 18, forYou: expect.closeTo(12, 6) });
    expect(a.trough).toBeNull();
    expect(a.at72h!.forYou).toBeCloseTo(8, 6);
    expect(a.at24h!.forYou).toBeCloseTo(112 - (6 * 4) / 54 - 100, 6);
    expect(afterExitMarks(a).map((m) => m.kind)).toEqual(["peak"]);
    expect(afterExitSummary("long", a)).toBe("Price +8.0% after you left · you'd have gained (72h · 24h: +11.6%).");
  });

  it("short: the SAME price path is against a short (forYou negative), the trough is marked", () => {
    const up = (h: number) => 100 + h / 6; // +12% after 72 h
    const a = afterExit(chart("short", 100, up))!;
    expect(a.peak).toBeNull(); // never in a short's favour
    expect(a.trough).toMatchObject({ hoursAfter: 72, forYou: expect.closeTo(-12, 6), change: expect.closeTo(12, 6) });
    expect(a.at24h!.forYou).toBeCloseTo(-4, 6);
    expect(afterExitMarks(a).map((m) => m.kind)).toEqual(["trough"]);
    expect(afterExitSummary("short", a)).toBe("Price +12.0% after you left · your exit avoided it (72h · 24h: +4.0%).");
  });

  it("short, price falls: in the short's favour (forYou positive)", () => {
    const a = afterExit(chart("short", 100, (h) => 100 - h / 12))!; // −6% at 72 h
    expect(a.at72h!.forYou).toBeCloseTo(6, 6);
    expect(a.at72h!.change).toBeCloseTo(-6, 6);
    expect(a.peak!.forYou).toBeCloseTo(6, 6);
    expect(afterExitSummary("short", a)).toBe("Price −6.0% after you left · you'd have gained (72h · 24h: −2.0%).");
  });

  it("peak AND trough when the move against is bigger than the best move for you", () => {
    const path = (h: number) => (h <= 6 ? 100 + h / 2 : 103 - (h - 6) / 3); // +3 at 6 h, then down to −19
    const marks = afterExitMarks(afterExit(chart("long", 100, path))!);
    expect(marks.map((m) => m.kind)).toEqual(["peak", "trough"]);
    expect(marks[0]!.move.forYou).toBeCloseTo(3, 6);
  });

  it("a recent trade with only 30 h after the exit: 24 h, then 'in the 30h since'", () => {
    const a = afterExit(chart("long", 100, (h) => 100 + h / 10, 30))!;
    expect(a.hours).toBe(30);
    expect(a.at72h).toBeNull();
    expect(afterExitSummary("long", a)).toBe("Price +3.0% after you left · you'd have gained (30h so far · 24h: +2.4%).");
  });

  it("only 8 h after the exit, or none at all", () => {
    expect(afterExitSummary("long", afterExit(chart("long", 100, (h) => 100 - h / 4, 8)))).toBe("Price −2.0% after you left · your exit avoided it (8h so far).");
    expect(afterExitSummary("long", afterExit(chart("long", 100, () => 100, 0)))).toBe("No price data after the exit yet.");
  });

  it("no exit price: null (nothing invented)", () => {
    const c = chart("long", 100, () => 100);
    expect(afterExit({ ...c, events: c.events.slice(0, 1) })).toBeNull();
  });
});

describe("helpers", () => {
  it("priceAt interpolates and is null outside the points", () => {
    const pts = [{ t: 0, p: 10 }, { t: 10, p: 20 }];
    expect(priceAt(pts, 5)).toBe(15);
    expect(priceAt(pts, 11)).toBeNull();
  });
  it("signedPct uses a real minus sign and no sign for ~0", () => {
    expect([signedPct(8.44), signedPct(-3), signedPct(0.01)]).toEqual(["+8.4%", "−3.0%", "0.0%"]);
  });
});

describe("what the move after the exit meant for the position (long/short x up/down)", () => {
  const last = (side: "long" | "short", dir: 1 | -1) => afterExit(chart(side, 100, (h) => 100 + dir * (h / 12)))!.last!;

  it("long + price rose: you'd have gained (amber wording)", () => {
    expect(sinceLeftText(last("long", 1))).toBe("Price +6.0% after you left · you'd have gained");
  });
  it("long + price fell: your exit avoided it (green wording)", () => {
    expect(sinceLeftText(last("long", -1))).toBe("Price −6.0% after you left · your exit avoided it");
  });
  it("short + price rose: your exit avoided it", () => {
    expect(sinceLeftText(last("short", 1))).toBe("Price +6.0% after you left · your exit avoided it");
  });
  it("short + price fell: you'd have gained", () => {
    expect(sinceLeftText(last("short", -1))).toBe("Price −6.0% after you left · you'd have gained");
  });

  it("peak / trough labels follow the same logic, longest first, shortening instead of overlapping", () => {
    const low = afterExit(chart("long", 100, (h) => 100 - (8.2 * h) / 42, 42))!.trough!;
    expect(markLabels(low)).toEqual(["Low −8.2% · 42h after exit · avoided", "Low −8.2% · avoided", "Low −8.2%"]);
    const high = afterExit(chart("long", 100, (h) => 100 + h / 6, 42))!.peak!;
    expect(markLabels(high)[0]).toBe("High +7.0% · 42h after exit · missed");
    // a short: the price HIGH is the bad one
    const shortHigh = afterExit(chart("short", 100, (h) => 100 + h / 6, 42))!.trough!;
    expect(markLabels(shortHigh)[0]).toBe("High +7.0% · 42h after exit · avoided");
  });

  it("no data after the exit: a trade closed today says the view is on its way", () => {
    const now = CLOSE + 3 * H;
    expect(afterExitSummary("long", null, { closeAt: CLOSE, now })).toBe("Closed today · the after-exit view fills in over the next 72 h");
    expect(afterExitSummary("long", null, { closeAt: CLOSE, now: CLOSE + 10 * 24 * H })).toBe("No price data after the exit yet.");
    expect(noAfterExitText()).toBe("No price data after the exit yet.");
  });
});
