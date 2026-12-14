// The coach on the demo page: the made-up trader, no sign-in. It calls our server's public demo
// endpoint (rate-limited); the server holds the AI key, never this page. Confirm saves nothing.
import { useMemo } from "react";
import { COACH_CHIPS, COACH_RESTING, type CoachTurn } from "@tilt/core/coach-types";
import { CoachChat, type CoachApi } from "../coach/CoachChat";
import { DEMO_COACH_TIMEOUT_MS } from "../../lib/config";

export const DEMO_COACH_LABEL = "Demo coach: made-up trader";
export const DEMO_SAVE_LINE = "Demo: would save this rule";

export function DemoCoach({ coachUrl }: { coachUrl: string }) {
  const api = useMemo<CoachApi>(
    () => ({
      send: async (text, history) => {
        try {
          const r = await fetch(coachUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text, history: history.map((m) => ({ role: m.role, text: m.text })) }),
            signal: AbortSignal.timeout(DEMO_COACH_TIMEOUT_MS),
          });
          if (!r.ok) throw new Error(String(r.status));
          return (await r.json()) as CoachTurn;
        } catch {
          return { reply: COACH_RESTING, cards: [], resting: true };
        }
      },
      confirm: async () => ({ ok: true, note: DEMO_SAVE_LINE }),
    }),
    [coachUrl],
  );
  return (
    <section className="rounded-xl bg-zinc-900 p-4">
      <h2 className="font-semibold text-zinc-100">{DEMO_COACH_LABEL}</h2>
      <p className="mb-3 text-xs text-zinc-400">An AI coach that only uses this trader's numbers. It proposes rules as cards; nothing is saved.</p>
      <CoachChat api={api} chips={COACH_CHIPS} tone="demo" heightClass="h-96" />
    </section>
  );
}
