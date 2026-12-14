// Ported verbatim from math-lab/src/core/market/hysteresis.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Asymmetric-hysteresis state machine with minimum dwell and the null → unknown → restart rule.
// Spec: "Hysteresis and stability" (rule, table, example) and Axis 1 Step 3.
// Pure: no I/O. One machine, configured per axis.
import { TREND_DWELL_H, VOL_DWELL_H } from "../constants";

export const UNKNOWN = "unknown" as const;

export interface HysteresisConfig<S extends string, V> {
  /** Plain cut-offs: the bucket with no memory. Used at the very start and at every restart. */
  plain: (v: V) => S;
  /**
   * May the machine leave `state` given value v? (Its stricter exit level.)
   * When it may, the new state is plain(v).
   */
  canLeave: (state: S, v: V) => boolean;
  /** Minimum time between transitions, ms. */
  dwellMs: number;
}

export interface MachineState<S extends string> {
  state: S | typeof UNKNOWN;
  /** When the current state began (the dwell clock), or null while unknown. */
  since: number | null;
}

export interface StepResult<S extends string> extends MachineState<S> {
  /** Why the state is what it is, for show-your-work. */
  why: string;
}

export const initialState = <S extends string>(): MachineState<S> => ({ state: UNKNOWN, since: null });

/**
 * One step at time t with value v (null = input missing).
 * - null input → unknown immediately (never a stale label); no dwell applies to going unknown.
 * - from unknown, valid input → plain(v) immediately, dwell clock starts now (the restart rule).
 * - otherwise: if the exit level allows leaving AND plain(v) differs AND the dwell has passed,
 *   move to plain(v) and restart the dwell clock. If the dwell blocks it, stay.
 */
export function step<S extends string, V>(
  cfg: HysteresisConfig<S, V>,
  prev: MachineState<S>,
  t: number,
  v: V | null,
): StepResult<S> {
  if (v === null) return { state: UNKNOWN, since: null, why: "input missing → unknown" };
  if (prev.state === UNKNOWN || prev.since === null) {
    const s = cfg.plain(v);
    return { state: s, since: t, why: `restart: plain cut-offs give ${s}; dwell clock starts` };
  }
  const cur = prev.state;
  if (!cfg.canLeave(cur, v)) return { ...prev, why: `stays ${cur}: exit level not crossed` };
  const next = cfg.plain(v);
  if (next === cur) return { ...prev, why: `stays ${cur}` };
  if (t - prev.since < cfg.dwellMs) {
    return { ...prev, why: `stays ${cur}: would become ${next} but dwell not yet passed` };
  }
  return { state: next, since: t, why: `${cur} → ${next}` };
}

/** Replays a whole series hour by hour (the same rule live and in history). */
export function replay<S extends string, V>(
  cfg: HysteresisConfig<S, V>,
  ts: number[],
  values: (V | null)[],
): StepResult<S>[] {
  let s: MachineState<S> = initialState<S>();
  const out: StepResult<S>[] = [];
  for (let i = 0; i < ts.length; i++) {
    const r = step(cfg, s, ts[i]!, values[i] ?? null);
    out.push(r);
    s = r;
  }
  return out;
}

const H = 3_600_000;

// ---------- the three hourly axes (spec table) ----------

export type VolBucket = "low" | "normal" | "high";
/** Volatility: enter HIGH ≥70, leave <60; enter LOW ≤30, leave >40; dwell 6 h. */
export function volatilityConfig(enterHigh = 70, exitHigh = 60, enterLow = 30, exitLow = 40): HysteresisConfig<VolBucket, number> {
  return {
    plain: (p) => (p >= enterHigh ? "high" : p <= enterLow ? "low" : "normal"),
    canLeave: (s, p) => (s === "high" ? p < exitHigh : s === "low" ? p > exitLow : true),
    dwellMs: VOL_DWELL_H * H,
  };
}

/** v3-minimal Layer 1: trend dwell 6 h (defined in ../constants with the volatility dwell). */
export { TREND_DWELL_H, VOL_DWELL_H };

export type TrendBucket = "down" | "ranging" | "up";
/** Trend: UP z > +1, leave z < +0.8; DOWN z < −1, leave z > −0.8; dwell 6 h (v3-minimal; v2.4 had 3 h). */
export function trendConfig(enter = 1, exit = 0.8): HysteresisConfig<TrendBucket, number> {
  return {
    plain: (z) => (z > enter ? "up" : z < -enter ? "down" : "ranging"),
    canLeave: (s, z) => (s === "up" ? z < exit : s === "down" ? z > -exit : true),
    dwellMs: TREND_DWELL_H * H,
  };
}
