// The replay chart's playback rules (ui/record/playback.ts), as plain functions.
import { describe, expect, it } from "vitest";
import { BASE_MS, chartClicked, initialPlayback, startAt, tick, type Playback } from "../ui/record/playback";

const run = (p: Playback, ms: number, frame = 16) => {
  for (let t = 0; t < ms; t += frame) p = tick(p, frame);
  return p;
};

describe("replay playback", () => {
  it("1x takes BASE_MS (3 s, the old 2x pace); 2x takes half", () => {
    expect(run(startAt(1, false), BASE_MS - 100).playing).toBe(true);
    expect(run(startAt(1, false), BASE_MS + 20)).toMatchObject({ progress: 1, playing: false });
    expect(run(startAt(2, false), BASE_MS / 2 + 20)).toMatchObject({ progress: 1, playing: false });
  });

  it("a speed button restarts from the start at that speed (mid-play and after the end)", () => {
    const mid = run(startAt(1, false), 1_000);
    expect(mid.progress).toBeGreaterThan(0.3);
    expect(startAt(2, false)).toEqual({ progress: 0, playing: true, speed: 2 });
    const done = run(startAt(1, false), 5_000);
    expect(startAt(1, false)).toEqual({ progress: 0, playing: true, speed: 1 });
    expect(done.progress).toBe(1);
  });

  it("clicking the chart while it plays switches to 2x FROM THE CURRENT POINT", () => {
    const mid = run(startAt(1, false), 1_000);
    const fast = chartClicked(mid);
    expect(fast).toEqual({ ...mid, speed: 2 });
    // and it really goes twice as fast from there
    expect(tick(fast, 100).progress - fast.progress).toBeCloseTo(2 * (tick(mid, 100).progress - mid.progress), 9);
  });

  it("clicking the chart when it isn't playing changes nothing", () => {
    const done = run(startAt(1, false), 5_000);
    expect(chartClicked(done)).toBe(done);
  });

  it("no loop: at the end it stops on the final frame and stays there", () => {
    const done = run(startAt(1, false), BASE_MS + 50);
    expect(done).toEqual({ progress: 1, playing: false, speed: 1 });
    expect(run(done, 10_000)).toEqual(done);
  });

  it("reduced motion: always the final frame, never playing", () => {
    expect(initialPlayback(true)).toMatchObject({ progress: 1, playing: false });
    expect(startAt(2, true)).toEqual({ progress: 1, playing: false, speed: 2 });
  });
});
