// The backtest line on a rule card. Added by CODE after the coach proposes a card and before it's
// stored, from the trader's stored past trades. The AI never sees or writes it.
// No stored trades yet (a record still being built, or one from before migration 0004) = no line.
import { backtestRule, type BacktestOptions, type CoachCard, type PastTrade } from "@tilt/core";

export function withBacktests(cards: CoachCard[], trades: readonly PastTrade[] | null | undefined, opts: BacktestOptions = {}): CoachCard[] {
  if (!trades) return cards;
  return cards.map((c) => ({ ...c, backtest: backtestRule(c.rule, trades, opts) }));
}
