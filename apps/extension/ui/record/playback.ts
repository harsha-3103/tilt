// The replay chart's playback, as plain functions (no React, no timers), so every rule is testable:
//   - two speeds, 1x and 2x; a speed button RESTARTS the replay at that speed;
//   - clicking the chart while it plays switches to 2x from where it is;
//   - it plays once and stops on the final frame (never loops);
//   - reduced motion: always the final frame.
// The chart calls tick() from requestAnimationFrame with the time since the last frame.

/** One playback at 1x, ms (the old chart's 2x pace). 2x takes half. */
export const BASE_MS = 3_000;
export const SPEEDS = [1, 2] as const;
export type Speed = (typeof SPEEDS)[number];

export interface Playback {
  /** 0..1 through the replay. */
  progress: number;
  playing: boolean;
  speed: Speed;
}

/** Before the first play: the start, or the final frame when motion is reduced. */
export const initialPlayback = (reduced: boolean): Playback => ({ progress: reduced ? 1 : 0, playing: false, speed: 1 });

/** Play from the start at `speed` (auto-play, or a speed button). Reduced motion: final frame, still. */
export const startAt = (speed: Speed, reduced: boolean): Playback => (reduced ? { progress: 1, playing: false, speed } : { progress: 0, playing: true, speed });

/** A click on the chart: while playing, 2x from the current point; otherwise nothing. */
export const chartClicked = (p: Playback): Playback => (p.playing ? { ...p, speed: 2 } : p);

/** Advance by `dtMs` of wall time. At the end it stops on the final frame. */
export function tick(p: Playback, dtMs: number): Playback {
  if (!p.playing) return p;
  const progress = Math.min(1, p.progress + (Math.max(0, dtMs) * p.speed) / BASE_MS);
  return { ...p, progress, playing: progress < 1 };
}
