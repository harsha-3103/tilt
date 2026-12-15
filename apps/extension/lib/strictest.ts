// Which fired rule a card leads with. Display only: the checker already decided the outcome.
// Strongest outcome first (block > pause > remind); among equals, the rule the trade overshoots
// most (4x against a 2x limit beats 2.2x against 2x); a tie keeps the order the rules came in.
import type { FiredView } from "../ui/cards";

const STRENGTH_RANK = { remind: 0, pause: 1, block: 2 } as const;

/** How far past its limit the trade is, as a ratio. 1 = right at the limit, none = unknown. */
function overshoot(f: FiredView): number {
  const m = f.meter;
  if (!m || m.value <= 0 || m.limit <= 0) return 1;
  return m.over ? m.value / m.limit : m.limit / m.value;
}

export function sortStrictest(items: FiredView[]): FiredView[] {
  return items
    .map((f, i) => ({ f, i }))
    .sort((a, b) => STRENGTH_RANK[b.f.strength ?? "remind"] - STRENGTH_RANK[a.f.strength ?? "remind"] || overshoot(b.f) - overshoot(a.f) || a.i - b.i)
    .map((x) => x.f);
}

/** The one rule the card shows, and how many others wait under "+N more rules". */
export function splitStrictest(items: FiredView[]): { lead: FiredView; others: FiredView[] } {
  const [lead, ...others] = sortStrictest(items);
  return { lead: lead!, others };
}
