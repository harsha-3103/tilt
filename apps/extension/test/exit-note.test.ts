import { describe, expect, it } from "vitest";
import { exitNoteDue, localDay } from "../lib/exit-note";

describe("the exit note shows at most once a day, by the trader's local midnight", () => {
  it("localDay is the browser's calendar date, and rolls over at local midnight (any time zone)", () => {
    const lateEvening = new Date(2026, 11, 15, 23, 59, 0).getTime(); // local time on purpose
    expect(localDay(lateEvening)).toBe("2026-12-15");
    expect(localDay(lateEvening + 2 * 60_000)).toBe("2026-12-16");
    expect(localDay(new Date(2026, 0, 5, 0, 0, 0).getTime())).toBe("2026-01-05"); // zero-padded
  });

  it("is due the first time, and not again the same day", () => {
    const today = "2026-12-15";
    expect(exitNoteDue(undefined, today)).toBe(true); // never shown
    expect(exitNoteDue("2026-12-14", today)).toBe(true); // yesterday
    expect(exitNoteDue(today, today)).toBe(false); // already shown today
    expect(exitNoteDue(12345, today)).toBe(true); // garbage in storage: show once, then it's repaired
  });
});
