// The demo page's "New trader" view: what a signed-in trader with no rules yet sees first, the
// "Start with 5 safe rules" pack. The cards come from our server's public demo endpoint (built by
// the same code as the real pack); "Add these rules" saves nothing here.
import { useEffect, useState } from "react";
import type { CoachCard } from "@tilt/core/coach-types";
import { StarterPack } from "../coach/StarterPack";
import { TONES } from "../coach/CoachChat";
import { DEMO_COACH_TIMEOUT_MS } from "../../lib/config";

export const demoSaveLine = (n: number) => `Demo: would save ${n === 1 ? "this rule" : `these ${n} rules`}. A real trader's would protect their next trade.`;

export function DemoNewTrader({ packUrl }: { packUrl: string }) {
  const [cards, setCards] = useState<CoachCard[] | null>();
  useEffect(() => {
    fetch(packUrl, { signal: AbortSignal.timeout(DEMO_COACH_TIMEOUT_MS) })
      .then((r) => (r.ok ? (r.json() as Promise<{ cards: CoachCard[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((b) => setCards(b.cards))
      .catch(() => setCards(null));
  }, [packUrl]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
      <p className="mb-3 text-xs font-medium text-zinc-400">New trader: no rules yet, no history</p>
      {cards === undefined && <div aria-label="Loading" className="h-32 animate-pulse rounded-xl bg-zinc-800" />}
      {cards === null && <p className="text-xs text-zinc-400">Couldn't reach the server for the starter rules. Try again in a moment.</p>}
      {cards && cards.length > 0 && <StarterPack cards={cards} t={TONES.demo} onAdd={async (items) => ({ ok: true, note: demoSaveLine(items.length) })} />}
    </div>
  );
}
