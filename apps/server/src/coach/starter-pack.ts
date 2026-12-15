// The new-trader starter pack: 5 safe rules offered to a signed-in trader with NO active rules.
// Fixed, not AI: the list below is data. Each entry goes through the same buildCard() as a coach
// proposal (catalog, value ranges, strength policy), so its sentence is readback() and a market fact
// could never be offered stronger than "pause".
//
// Unlike a coach card, a starter card opens on its suggested strength (owner, 15 Dec 2026: the pack
// IS "block / block / pause / remind / remind"), still capped by the policy. Nothing is saved until
// the trader taps "Add these rules"; the server then rebuilds the cards from THIS list (never the
// client's copy) and saves each through the normal confirm path.
import { OUTCOMES, type CoachCard, type Outcome, type RuleDraft } from "@tilt/core";
import { buildCard } from "./proposals";

export interface StarterEntry {
  key: string;
  rule: Pick<RuleDraft, "when" | "if">;
  /** The strength the pack suggests. Capped by the policy if it's ever stronger than allowed. */
  strength: Outcome;
  /** One line: why it's in the pack. Plain words, no numbers from anyone's record. */
  why: string;
}

export const STARTER_PACK: readonly StarterEntry[] = [
  {
    key: "no-widening",
    rule: { when: ["move_stop"], if: [{ fact: "stop_widened_underwater", op: "=", value: true }] },
    strength: "block",
    why: "Moving a stop away while losing is how a small loss becomes a big one.",
  },
  {
    key: "no-adding-to-losers",
    rule: { when: ["add"], if: [{ fact: "added_to_loser", op: "=", value: true }] },
    strength: "block",
    why: "Adding to a losing trade doubles down on a plan that isn't working.",
  },
  {
    key: "cooldown",
    rule: { when: ["open", "add"], if: [{ fact: "cooldown_min", op: "<", value: 15 }] },
    strength: "pause",
    why: "The trade right after a loss is the one most often taken to win it back.",
  },
  {
    key: "stop-at-open",
    rule: { when: ["open"], if: [{ fact: "no_stop_at_open", op: "=", value: true }] },
    strength: "remind",
    why: "A stop set while you're calm is the easiest one to keep.",
  },
  {
    key: "risk-2pct",
    rule: { when: ["open", "add"], if: [{ fact: "risk_pct", op: ">", value: 2 }] },
    strength: "remind",
    why: "Keeping each trade small means no single loss can wreck your week.",
  },
];

const rank = (o: Outcome) => OUTCOMES.indexOf(o);

/** The card for one entry: validated and policy-capped by buildCard, opening on the pack's strength (or the cap). */
export function starterCard(e: StarterEntry): CoachCard {
  const made = buildCard({ ...e.rule, then: e.strength, traderWords: "", why: e.why }, [], `starter-${e.key}`);
  // The list is ours: a bad entry is a bug, caught by the tests, never shown half-built.
  if (!made.ok) throw new Error(`starter pack entry ${e.key}: ${made.error}`);
  const c = made.card;
  const selected = rank(e.strength) <= rank(c.ceiling) ? e.strength : c.ceiling;
  // `starter: true` rides on the draft, so the saved rule is tagged (My rules: "Remove all starter rules").
  return { ...c, rule: { ...c.rule, then: selected, starter: true }, selected };
}

export const starterCards = (pack: readonly StarterEntry[] = STARTER_PACK): CoachCard[] => pack.map(starterCard);
