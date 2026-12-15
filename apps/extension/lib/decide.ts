// One sign request -> one decision. Pure and synchronous, so it fits inside the sign call
// (target: under 50 ms) and can be unit-tested without a browser.
//
//   per tx: decodeTransaction -> normalize (with cached positions) -> classifyTx (ALL its actions)
//   the request's new stops (set_stop) are collected first, so an open sent with its stop has one
//   per Action: computeFacts -> check (ALWAYS, even on a retry with a pass) -> capped by the tx's
//   class (risk-reducing or mixed: a reminder at most) -> a live one-time pass can waive the
//   pause rule(s) it was granted for. The request's decision is its strictest Action.
//   A tx that can't be decoded is released ("unreadable") with the reason logged; the others are still checked.
import {
  capVerdict,
  check,
  classifyTx,
  computeFacts,
  decodeTransaction,
  normalize,
  stopsInRequest,
  type Action,
  type DecodedTx,
  type FactDisplay,
  type FactValues,
  type TxInput,
  type TxSafety,
  type Verdict,
  type VerdictKind,
} from "@tilt/core";
import type { DoorwayContext } from "./messages";
import type { PassBook } from "./pass";

export interface ActionResult {
  action: Action;
  /** The safety class of the transaction this action came from. */
  tx: TxSafety;
  verdict: Verdict;
  /** The facts computed for this action, kept so a card can show the number next to the limit. Display only. */
  facts?: Partial<FactValues>;
  /** Extra numbers for the card's Details sentences ("down 8%", "$52 to $49"). Display only. */
  display?: FactDisplay;
  /** A one-time pass waived every pause rule that fired. */
  passed: boolean;
  /** Paused, there were passes, and none fitted: why each one didn't (for the console). */
  passRefused?: string[];
  /** Pause rules a fitting pass already waives: the new Slow down card shows only the others. */
  acknowledged?: string[];
}

/** The pause rules that fired for this action. */
export const pauseRuleIds = (v: Verdict) => v.fired.filter((f) => f.then === "pause").map((f) => f.ruleId);

export interface Decision {
  kind: VerdictKind;
  results: ActionResult[];
  /** Set when a transaction couldn't be decoded (it was released). */
  error?: string;
  /** One entry per transaction in the request, in order. */
  txs: (TxSafety | { class: "undecodable"; max: "unreadable"; reason: string })[];
}

/** Strictness for the whole request. remind/unreadable still release; pause/block reject. */
const RANK: VerdictKind[] = ["pass", "unreadable", "remind", "pause", "block"];
const stricter = (a: VerdictKind, b: VerdictKind) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a);

export const releases = (k: VerdictKind) => k !== "pause" && k !== "block";

export function decide(txs: TxInput[], ctx: DoorwayContext | undefined, passes: PassBook, now: number): Decision {
  const decoded = txs.map((tx): DecodedTx | { error: string } => {
    try {
      return decodeTransaction(tx);
    } catch (e) {
      return { error: String(e) };
    }
  });
  return decideDecoded(decoded, ctx, passes, now);
}

/** Everything after decoding. Exported so tests can feed synthetic decoded transactions through the same path. */
export function decideDecoded(decoded: (DecodedTx | { error: string })[], ctx: DoorwayContext | undefined, passes: PassBook, now: number): Decision {
  const perTx: { actions: Action[]; safety: TxSafety }[] = [];
  const classes: Decision["txs"] = [];
  let error: string | undefined;
  const fail = (why: string) => {
    // Fail open: this transaction is released; the reason goes to the log.
    error ??= why;
    classes.push({ class: "undecodable", max: "unreadable", reason: `couldn't decode: ${why.slice(0, 200)}` });
  };
  for (const tx of decoded) {
    if ("error" in tx) {
      fail(tx.error);
      continue;
    }
    try {
      const actions = normalize(tx, { positions: ctx?.positions, prices: ctx?.prices, tokenPrices: ctx?.tokenPrices });
      const safety = classifyTx(actions);
      perTx.push({ actions, safety });
      classes.push(safety);
    } catch (e) {
      fail(String(e));
    }
  }

  const factCtx = {
    now,
    positions: ctx?.positions,
    accountValueUsd: ctx?.accountValueUsd,
    prices: ctx?.prices,
    today: ctx?.today,
    market: ctx?.market,
    engine: ctx?.engine,
    // A stop sent with the open (same tx or same batch) counts as a stop at open.
    requestStops: stopsInRequest(perTx.flatMap((t) => t.actions)),
  };
  const rules = ctx?.rules ?? [];

  // A tx with no Perps instructions (e.g. a swap) just passes; one we couldn't decode is released.
  let kind: VerdictKind = error !== undefined ? "unreadable" : "pass";
  const results = perTx.flatMap(({ actions, safety }) => actions.map((action) => ({ action, safety }))).map(({ action, safety }): ActionResult => {
    const facts = computeFacts(action, factCtx);
    const verdict = capVerdict(check(facts, rules), safety);
    // Passes are only looked at for a pause. A block is final: the pass isn't touched.
    const pass = verdict.verdict === "pause" ? passes.check(action, pauseRuleIds(verdict), now) : undefined;
    const passed = pass?.ok === true;
    const refused = pass && !pass.ok ? pass : undefined;
    // A pass lifts the pause only: a reminder that fired alongside it still shows.
    const effective = passed ? (verdict.fired.some((f) => f.then === "remind") ? "remind" : "pass") : verdict.verdict;
    kind = stricter(kind, effective);
    return {
      action,
      tx: safety,
      verdict,
      facts: facts.values,
      display: facts.display,
      passed,
      passRefused: refused?.refused.length ? refused.refused : undefined,
      acknowledged: refused?.acknowledged.length ? refused.acknowledged : undefined,
    };
  });

  // Use passes up only when the request really goes through: if another action in the same
  // request is still paused or blocked, the trader keeps the pass for the next try.
  if (releases(kind)) for (const r of results) if (r.passed) passes.consume(r.action, pauseRuleIds(r.verdict), now);
  return { kind, results, txs: classes, ...(error !== undefined ? { error } : {}) };
}
