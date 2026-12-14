// Ported verbatim from math-lab/src/core/episodes/episodes.ts (v3-minimal); only import paths differ. Parity: packages/core/test/engine-parity.test.ts
// Position episodes from a wallet's decoded Jupiter Perps transactions.
// Spec: v3-minimal Layer 3 ("Unit: the position episode", episode collateral, outcomes) and
// Layer 2 item 4 (stop discipline: no_stop_at_open, stop_widened_underwater, added_to_loser),
// addendum v2.4.1 items 4 (2-minute attach rule) and 11 (stop-history completeness).
// Pure: no I/O. Input is the decoded transaction list (oldest first); output is episodes.
import { ATTACH_WINDOW_MS } from "../constants";
import { JUPITER_USD_SCALE } from "../../adapters/jupiter/units";

/** Structural copy of data/jupiter TxRecord: core never imports the data layer. */
export interface InTx {
  signature: string;
  slot: number;
  index: number;
  time: number;
  failed: boolean;
  feePayer: string;
  instructions: { name: string; args: Record<string, unknown>; accounts: Record<string, string>; error?: string }[];
  events: { name: string; fields: Record<string, unknown>; error?: string }[];
  cpiInstructions: number;
  unreadable?: string;
}

export interface PositionMeta {
  address: string;
  asset: string;
  side: "long" | "short";
  collateral: string;
  /** Signature list paged back to the very first signature. */
  complete: boolean;
}

export interface HistoryMeta {
  wallet: string;
  positions: PositionMeta[];
  /** Everything before this time is not loaded (transaction cap), or null. */
  truncatedBefore: number | null;
}

export type ActionType = "open" | "increase" | "collateral_in" | "reduce" | "collateral_out" | "close" | "liquidation";

export interface EpisodeAction {
  t: number;
  signature: string;
  type: ActionType;
  /** USD, positive. */
  sizeDelta: number;
  sizeAfter: number;
  /** USD collateral put in (increases) or paid out (decreases, liquidation). */
  collateralIn: number;
  paidOut: number;
  /** Jupiter's execution price for this action. */
  price: number;
  feeUsd: number;
  /** Jupiter's own signed PnL on this decrease (hasProfit ? + : −), USD. */
  pnlDelta: number | null;
  /** Average entry before this action (size-weighted harmonic, Jupiter's PnL convention). */
  entryBefore: number | null;
  /** Unrealised PnL at this action's price, before it (exposure increases only). */
  unrealisedBefore: number | null;
  /** Jupiter's own entry price on decrease events, to check our tracked entry. */
  jupiterEntry: number | null;
  byTrader: boolean;
}

export type StopOpType = "create" | "move" | "cancel" | "cleanup" | "executed";

export interface StopOp {
  t: number;
  signature: string;
  op: StopOpType;
  kind: "stop" | "target";
  requestKey: string;
  trigger: number | null;
  prevTrigger: number | null;
  /** Covers the whole position: entirePosition, or a partial order sized ≥ the position at the time. */
  full: boolean;
  byTrader: boolean;
  /** Position price at the time, when known (only exposure events carry one). */
  note?: string;
}

export interface Episode {
  id: string;
  position: string;
  asset: string;
  side: "long" | "short";
  collateralToken: string;
  openAt: number;
  closeAt: number | null;
  status: "closed" | "liquidated" | "open";
  openPrice: number;
  openingNotional: number;
  maxNotional: number;
  /** v3: all collateral deposited (initial + top-ups); withdrawals not subtracted. */
  collateral: number;
  paidOut: number;
  fees: number;
  /** Paid out − collateral in, after all fees. Null when it can't be valued. */
  netPnl: number | null;
  netPnlWhy: string | null;
  /** Jupiter's own accounting: Σ signed pnlDelta − Σ fees; reconciles against netPnl. */
  jupiterPnl: number | null;
  reconcileResidual: number | null;
  liquidated: boolean;
  actions: EpisodeAction[];
  stops: StopOp[];
  /** The stop attached at open (2-minute rule), its trigger price. */
  stopAtOpen: number | null;
  noStopAtOpen: boolean | null;
  addedToLoser: boolean | null;
  addedToLoserAt: number[];
  /** Stop moves that increased the distance from entry, with the time (mark checked separately). */
  stopWidenings: { t: number; from: number; to: number; entry: number }[];
  complete: boolean;
  incompleteWhy: string[];
  /** Outcomes: v3 primary (severe-loss outcome: lost at least 50% of the collateral committed, or liquidated) + descriptive. */
  severeLoss: boolean | null;
  anyLoss: boolean | null;
  lossPctCollateral: number | null;
}

// ---------- helpers ----------

const usd = (v: unknown) => Number(v ?? 0) / JUPITER_USD_SCALE;
const sideOf = (v: unknown): "long" | "short" | undefined =>
  v === "Long" || v === 1 || (typeof v === "object" && v !== null && "Long" in v) ? "long" : v === "Short" || v === 2 || (typeof v === "object" && v !== null && "Short" in v) ? "short" : undefined;
const isTrigger = (v: unknown) => v === "Trigger" || v === 1 || (typeof v === "object" && v !== null && "Trigger" in v);
const params = (ix: InTx["instructions"][number]) => (ix.args.params ?? {}) as Record<string, unknown>;
/** Long: a trigger BELOW price is the stop. Short: ABOVE is the stop. */
const kindOf = (side: "long" | "short", above: boolean): "stop" | "target" => ((side === "long") === !above ? "stop" : "target");

/** Spec Layer 2 item 4: defined once in ../constants (also used by the no-stop reminder text). */
export { ATTACH_WINDOW_MS };
const INCREASE = new Set(["InstantIncreasePositionEvent", "IncreasePositionEvent"]);
const DECREASE = new Set(["InstantDecreasePositionEvent", "DecreasePositionEvent"]);
const LIQ = "LiquidateFullPositionEvent";
const LEGACY_COLLATERAL = new Set(["DepositCollateralEvent", "WithdrawCollateralEvent"]);
const STOP_EVENTS = new Set(["InstantCreateTpslEvent", "InstantUpdateTpslEvent"]);

interface OpenOrder {
  kind: "stop" | "target";
  trigger: number;
  full: boolean;
  sizeUsd: number;
  entire: boolean;
}

interface Building {
  ep: Episode;
  size: number;
  /** Σ size_i / price_i: entry = size / this (harmonic, matches Jupiter's linear-in-price PnL). */
  invEntry: number;
  sawStart: boolean;
  /** Time of the first non-stop trader action after open (ends the attach window). */
  firstOtherActionAt: number | null;
}

/**
 * Builds every episode for the wallet. Episodes are per position account (one market + side +
 * collateral token): Jupiter keeps longs and shorts in different accounts, so a "side flip" is
 * always a close on one account and an open on another, which is already two episodes.
 */
export function buildEpisodes(txs: InTx[], meta: HistoryMeta): Episode[] {
  const posMeta = new Map(meta.positions.map((p) => [p.address, p]));
  const building = new Map<string, Building>();
  const orders = new Map<string, Map<string, OpenOrder>>(); // position → requestKey → order
  const done: Episode[] = [];
  const unreadableTimes = txs.filter((t) => t.unreadable).map((t) => t.time);

  const newEpisode = (pos: PositionMeta, t: number, sig: string, sawStart: boolean): Building => {
    const ep: Episode = {
      id: `${pos.asset}-${pos.side}-${new Date(t).toISOString().slice(0, 16)}-${sig.slice(0, 4)}`,
      position: pos.address,
      asset: pos.asset,
      side: pos.side,
      collateralToken: pos.collateral,
      openAt: t,
      closeAt: null,
      status: "open",
      openPrice: 0,
      openingNotional: 0,
      maxNotional: 0,
      collateral: 0,
      paidOut: 0,
      fees: 0,
      netPnl: null,
      netPnlWhy: null,
      jupiterPnl: null,
      reconcileResidual: null,
      liquidated: false,
      actions: [],
      stops: [],
      stopAtOpen: null,
      noStopAtOpen: null,
      addedToLoser: null,
      addedToLoserAt: [],
      stopWidenings: [],
      complete: true,
      incompleteWhy: [],
      severeLoss: null,
      anyLoss: null,
      lossPctCollateral: null,
    };
    if (!sawStart) {
      ep.complete = false;
      ep.incompleteWhy.push("episode started before the loaded history");
    }
    if (!pos.complete) {
      ep.complete = false;
      ep.incompleteWhy.push("position signature list not paged to its first signature");
    }
    return { ep, size: 0, invEntry: 0, sawStart, firstOtherActionAt: null };
  };

  const entryOf = (b: Building) => (b.invEntry > 0 ? b.size / b.invEntry : null);
  const flag = (b: Building | undefined, why: string) => {
    if (!b) return;
    b.ep.complete = false;
    if (!b.ep.incompleteWhy.includes(why)) b.ep.incompleteWhy.push(why);
  };

  for (const tx of txs) {
    if (tx.failed) continue;
    if (tx.unreadable) {
      // We can't tell which position it touched: every episode open right now is incomplete.
      for (const b of building.values()) flag(b, `unreadable transaction ${tx.signature.slice(0, 8)}`);
      continue;
    }
    const byTrader = tx.feePayer === meta.wallet;

    // Pass 1: opens and adds (so a stop set in the same transaction as the open finds its episode).
    positionEvents(tx, byTrader, 1);
    // --- stop / target operations, from top-level instructions (they carry the trigger price) ---
    const cancelledHere = new Map<string, { order: OpenOrder; key: string }[]>(); // position → cancelled this tx
    for (const ix of tx.instructions) {
      const position = ix.accounts.position;
      const reqKey = ix.accounts.positionRequest;
      if (!position || !reqKey || !posMeta.has(position)) continue;
      const pos = posMeta.get(position)!;
      const b = building.get(position);
      const book = orders.get(position) ?? new Map<string, OpenOrder>();
      orders.set(position, book);
      const p = params(ix);

      const create = (trigger: number, above: boolean, entire: boolean, sizeUsd: number) => {
        const kind = kindOf(pos.side, above);
        const full = entire || (b !== undefined && b.size > 0 && sizeUsd >= b.size - 1e-6);
        const order = { kind, trigger, full, sizeUsd, entire };
        book.set(reqKey, order);
        const prev = (cancelledHere.get(position) ?? []).find((c) => c.order.kind === kind);
        if (b) {
          b.ep.stops.push({
            t: tx.time, signature: tx.signature, op: prev ? "move" : "create", kind, requestKey: reqKey, trigger,
            prevTrigger: prev ? prev.order.trigger : null, full, byTrader,
          });
          if (prev && kind === "stop") recordWidening(b, prev.order.trigger, trigger, tx.time);
        }
      };

      if (ix.name === "instantCreateTpsl") {
        create(usd(p.triggerPrice), p.triggerAboveThreshold === true, p.entirePosition === true, usd(p.sizeUsdDelta));
      } else if (ix.name === "createDecreasePositionRequest2" && isTrigger(p.requestType)) {
        create(usd(p.triggerPrice), p.triggerAboveThreshold === true, p.entirePosition === true, usd(p.sizeUsdDelta));
      } else if (ix.name === "instantUpdateTpsl" || ix.name === "updateDecreasePositionRequest2") {
        const o = book.get(reqKey);
        if (!o) {
          flag(b, `stop/target update on an order we never saw created (${reqKey.slice(0, 6)})`);
          continue;
        }
        const prevTrigger = o.trigger;
        o.trigger = usd(p.triggerPrice);
        if (b) {
          b.ep.stops.push({ t: tx.time, signature: tx.signature, op: "move", kind: o.kind, requestKey: reqKey, trigger: o.trigger, prevTrigger, full: o.full, byTrader });
          if (o.kind === "stop") recordWidening(b, prevTrigger, o.trigger, tx.time);
        }
      } else if (ix.name === "closePositionRequest2" || ix.name === "closePositionRequest3") {
        const o = book.get(reqKey);
        if (!o) continue; // a market request or limit order closing: not a stop/target
        book.delete(reqKey);
        // Executed orders are closed by the keeper after execution; trader cancels are signed by the owner.
        const executedNow = tx.instructions.some((x) => (x.name === "decreasePositionWithTpsl" || x.name === "decreasePositionWithTpslAndInternalSwap") && x.accounts.positionRequest === reqKey);
        const op: StopOpType = executedNow ? "executed" : byTrader ? "cancel" : "cleanup";
        if (op === "cancel") cancelledHere.set(position, [...(cancelledHere.get(position) ?? []), { order: o, key: reqKey }]);
        const target = b?.ep ?? lastEpisodeFor(position);
        target?.stops.push({ t: tx.time, signature: tx.signature, op, kind: o.kind, requestKey: reqKey, trigger: o.trigger, prevTrigger: null, full: o.full, byTrader });
      }
    }
    // A cancel with no re-create in the same tx is a plain cancel (already recorded). Moves were
    // recorded as "move" on the create, and the cancel line stays as the first half of the pair.

    // Request events with no decoded instruction behind them (another program's CPI, or a retired
    // instruction missing from today's IDL):
    //  - a create/update we can't read → its trigger price is unknown → the episode is incomplete;
    //  - a close → the event names the request, so we can still retire the order (keeper cleanup).
    for (const e of tx.events) {
      const key = String(e.fields.positionRequestKey ?? "");
      const matched = tx.instructions.some((ix) => ix.accounts.positionRequest === key && !ix.name.startsWith("unknown("));
      if (matched) continue;
      if (STOP_EVENTS.has(e.name)) {
        flag(building.get(String(e.fields.positionKey ?? "")), "a stop/target change we couldn't decode (not a top-level instruction we know)");
      } else if (e.name === "CreatePositionRequestEvent") {
        const change = e.fields.requestChange;
        const decrease = change === "Decrease" || change === 2 || (typeof change === "object" && change !== null && "Decrease" in change);
        if (decrease) flag(building.get(String(e.fields.positionKey ?? "")), "a decrease request (maybe a stop) created by an instruction we can't decode");
      } else if (e.name === "ClosePositionRequestEvent") {
        for (const [position, book] of orders) {
          const o = book.get(key);
          if (!o) continue;
          book.delete(key);
          const op: StopOpType = e.fields.executed === true ? "executed" : byTrader ? "cancel" : "cleanup";
          const target = building.get(position)?.ep ?? lastEpisodeFor(position);
          target?.stops.push({ t: tx.time, signature: tx.signature, op, kind: o.kind, requestKey: key, trigger: o.trigger, prevTrigger: null, full: o.full, byTrader, note: "closed by an instruction missing from today's IDL" });
        }
      }
    }

    // Pass 3: reductions, closes, liquidations, legacy collateral events.
    positionEvents(tx, byTrader, 3);
  }
  for (const b of building.values()) done.push(b.ep);

  // --- position changes, from Jupiter's events (exact USD numbers) ---
  function positionEvents(tx: InTx, byTrader: boolean, pass: 1 | 3) {
      for (const e of tx.events) {
        if (INCREASE.has(e.name) !== (pass === 1)) continue;
        if (e.error) {
          for (const b of building.values()) flag(b, `undecodable event in ${tx.signature.slice(0, 8)}`);
          continue;
        }
        const f = e.fields;
        const position = String(f.positionKey ?? "");
        const pos = posMeta.get(position);
        if (!pos) continue;

        if (INCREASE.has(e.name)) {
          const sizeAfter = usd(f.positionSizeUsd);
          const delta = usd(f.sizeUsdDelta);
          const opening = String(f.positionSizeUsd) === String(f.sizeUsdDelta) && delta > 0;
          let b = building.get(position);
          if (opening) {
            if (b) flag(b, "a new open arrived before this episode closed");
            b = newEpisode(pos, tx.time, tx.signature, true);
            building.set(position, b);
          } else if (!b) {
            b = newEpisode(pos, tx.time, tx.signature, false);
            building.set(position, b);
          }
          const price = usd(f.price);
          const entry = entryOf(b);
          const unreal = entry !== null && delta > 0 ? b.size * (pos.side === "long" ? (price - entry) / entry : (entry - price) / entry) : null;
          const type: ActionType = opening ? "open" : delta > 0 ? "increase" : "collateral_in";
          b.ep.actions.push({
            t: tx.time, signature: tx.signature, type, sizeDelta: delta, sizeAfter, collateralIn: usd(f.collateralUsdDelta), paidOut: 0, price,
            feeUsd: usd(f.feeUsd), pnlDelta: null, entryBefore: entry, unrealisedBefore: unreal, jupiterEntry: null, byTrader,
          });
          if (opening) {
            b.ep.openPrice = price;
            b.ep.openingNotional = delta;
          } else if (b.firstOtherActionAt === null && byTrader) b.firstOtherActionAt = tx.time;
          if (type === "increase" && unreal !== null && unreal < 0) b.ep.addedToLoserAt.push(tx.time);
          if (delta > 0) b.invEntry += delta / price;
          b.size = sizeAfter;
          b.ep.collateral += usd(f.collateralUsdDelta);
          b.ep.fees += usd(f.feeUsd);
          b.ep.maxNotional = Math.max(b.ep.maxNotional, sizeAfter);
          continue;
        }

        if (DECREASE.has(e.name) || e.name === LIQ) {
          let b = building.get(position);
          if (!b) {
            b = newEpisode(pos, tx.time, tx.signature, false);
            building.set(position, b);
          }
          const liq = e.name === LIQ;
          const sizeAfter = liq ? 0 : usd(f.positionSizeUsd);
          const delta = liq ? b.size : usd(f.sizeUsdDelta);
          const signed = (f.hasProfit === true ? 1 : -1) * usd(f.pnlDelta);
          const type: ActionType = liq ? "liquidation" : sizeAfter === 0 ? "close" : delta > 0 ? "reduce" : "collateral_out";
          const fee = usd(f.feeUsd) + (liq ? usd(f.liquidationFeeUsd) : 0);
          b.ep.actions.push({
            t: tx.time, signature: tx.signature, type, sizeDelta: delta, sizeAfter, collateralIn: 0, paidOut: usd(f.transferAmountUsd), price: usd(f.price),
            feeUsd: fee, pnlDelta: signed, entryBefore: entryOf(b), unrealisedBefore: null, jupiterEntry: f.positionPrice != null ? usd(f.positionPrice) : null, byTrader,
          });
          if (b.firstOtherActionAt === null && byTrader) b.firstOtherActionAt = tx.time;
          // Remaining size keeps the same average entry: scale the harmonic sum.
          if (b.size > 0) b.invEntry *= sizeAfter / b.size;
          b.size = sizeAfter;
          b.ep.paidOut += usd(f.transferAmountUsd);
          b.ep.fees += fee;
          if (sizeAfter === 0) {
            b.ep.closeAt = tx.time;
            b.ep.status = liq ? "liquidated" : "closed";
            b.ep.liquidated = liq;
            done.push(b.ep);
            building.delete(position);
          }
          continue;
        }

        if (LEGACY_COLLATERAL.has(e.name)) {
          const b = building.get(position);
          if (b) {
            b.ep.netPnlWhy = "collateral moved in tokens with no USD value in the event (legacy deposit/withdraw)";
            if (b.firstOtherActionAt === null && byTrader) b.firstOtherActionAt = tx.time;
          }
        }
      }
  }

  function lastEpisodeFor(position: string): Episode | undefined {
    for (let i = done.length - 1; i >= 0; i--) if (done[i]!.position === position) return done[i];
    return undefined;
  }

  function recordWidening(b: Building, from: number, to: number, t: number) {
    const entry = entryOf(b);
    if (entry === null) return;
    // Side-aware: a long's stop moving LOWER, a short's moving HIGHER, increases the distance from entry.
    const wider = b.ep.side === "long" ? to < from : to > from;
    if (wider) b.ep.stopWidenings.push({ t, from, to, entry });
  }

  // ---------- per-episode derived facts ----------
  for (const ep of done) {
    if (meta.truncatedBefore !== null && ep.openAt <= meta.truncatedBefore) {
      ep.complete = false;
      ep.incompleteWhy.push("history cap: earlier transactions not loaded");
    }
    for (const t of unreadableTimes) {
      if (t >= ep.openAt && (ep.closeAt === null || t <= ep.closeAt) && !ep.incompleteWhy.some((w) => w.startsWith("unreadable"))) {
        ep.complete = false;
        ep.incompleteWhy.push("an unreadable transaction falls inside this episode");
      }
    }
    // Net PnL (v3): paid out − collateral in. Known only for a fully seen, closed episode.
    const seenStart = !ep.incompleteWhy.includes("episode started before the loaded history");
    if (ep.status !== "open" && seenStart && !ep.netPnlWhy) {
      ep.netPnl = ep.paidOut - ep.collateral;
      const pnl = ep.actions.reduce((s, a) => s + (a.pnlDelta ?? 0), 0);
      ep.jupiterPnl = pnl - ep.fees;
      ep.reconcileResidual = ep.netPnl - ep.jupiterPnl;
    } else if (ep.status === "open") ep.netPnlWhy = "still open";
    else if (!seenStart) ep.netPnlWhy ??= "started before the loaded history";

    if (ep.netPnl !== null) {
      ep.anyLoss = ep.netPnl < 0;
      ep.severeLoss = ep.liquidated || ep.netPnl <= -0.5 * ep.collateral;
      ep.lossPctCollateral = ep.collateral > 0 ? Math.min(0, ep.netPnl) / ep.collateral : null;
    } else if (ep.liquidated) {
      ep.severeLoss = true; // liquidated is a severe loss whatever the exact PnL
    }

    // Stop at open (addendum Q4): a full stop created within 2 min of the open, before any other
    // trader action on the position. Only "false" with a complete stop history.
    const open = ep.actions[0];
    const firstOther = ep.actions.find((a) => a !== open && a.byTrader)?.t ?? Infinity;
    const attached = ep.stops.find(
      (s) => s.kind === "stop" && s.full && (s.op === "create" || s.op === "move") && s.t - ep.openAt <= ATTACH_WINDOW_MS && s.t >= ep.openAt && s.t <= firstOther,
    );
    ep.stopAtOpen = attached ? attached.trigger : null;
    ep.noStopAtOpen = attached ? false : ep.complete ? true : null;
    ep.addedToLoser = ep.addedToLoserAt.length ? true : ep.complete ? false : null;
  }
  return done.sort((a, b) => a.openAt - b.openAt);
}
