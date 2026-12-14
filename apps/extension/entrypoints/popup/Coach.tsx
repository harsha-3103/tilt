// The popup's Coach tab. A tab, not a side panel: no new permission, no new entrypoint, and the
// history lives on the server, so closing the popup loses nothing (it reloads on open).
// Every call goes popup -> background (adds the session token) -> our server -> the AI.
import { useMemo } from "react";
import { browser } from "wxt/browser";
import { COACH_CHIPS, COACH_RESTING, type CoachCard, type CoachMessage, type CoachTurn } from "@tilt/core/coach-types";
import type { CoachAnswer, CoachCall, RuntimeMessage } from "../../lib/messages";
import { CoachChat, type CoachApi } from "../../ui/coach/CoachChat";

async function ask<T>(call: CoachCall): Promise<T> {
  const r = (await browser.runtime.sendMessage({ type: "coach", call } satisfies RuntimeMessage)) as CoachAnswer;
  if (!r?.ok) throw new Error(r?.error ?? "no answer");
  return r.data as T;
}

/** A server or network problem while chatting shows the calm resting line, never an error. */
const orResting = (p: Promise<CoachTurn>) => p.catch((): CoachTurn => ({ reply: COACH_RESTING, cards: [], resting: true }));

export function Coach() {
  const api = useMemo<CoachApi>(
    () => ({
      loadHistory: async () => (await ask<{ messages: CoachMessage[] }>({ kind: "history" })).messages,
      send: (text) => orResting(ask<CoachTurn>({ kind: "send", text })),
      starter: (answers) => orResting(ask<CoachTurn>({ kind: "starter", answers })),
      confirm: async (card: CoachCard, outcome) => {
        try {
          await ask({ kind: "confirm", id: card.id, outcome });
          return { ok: true, note: "Saved. It protects your next trade." };
        } catch (e) {
          return { ok: false, error: `Not saved: ${e instanceof Error ? e.message : "try again"}` };
        }
      },
      dismiss: async (card) => {
        await ask({ kind: "dismiss", id: card.id }).catch(() => {});
      },
    }),
    [],
  );
  return <CoachChat api={api} chips={COACH_CHIPS.slice(0, 4)} heightClass="h-72" />;
}
