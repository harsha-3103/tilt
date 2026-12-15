// The Coach tab (popup and side panel). The history lives on the server, so closing the popup
// loses nothing (it reloads on open).
// Every call goes popup -> background (adds the session token) -> our server -> the AI.
import { useMemo } from "react";
import type { Rule } from "@tilt/core";
import { browser } from "wxt/browser";
import { COACH_IDEAS, COACH_RESTING, type CoachCard, type CoachMessage, type CoachTurn } from "@tilt/core/coach-types";
import type { CoachAnswer, CoachCall, RuntimeMessage } from "../../lib/messages";
import { CoachChat, type CoachApi } from "../../ui/coach/CoachChat";
import type { StarterAdd } from "../../ui/coach/StarterPack";
import { usePlace } from "../../ui/app/Shell";

async function ask<T>(call: CoachCall): Promise<T> {
  const r = (await browser.runtime.sendMessage({ type: "coach", call } satisfies RuntimeMessage)) as CoachAnswer;
  if (!r?.ok) throw new Error(r?.error ?? "no answer");
  return r.data as T;
}

/** A server or network problem while chatting shows the calm resting line, never an error. */
const orResting = (p: Promise<CoachTurn>) => p.catch((): CoachTurn => ({ reply: COACH_RESTING, cards: [], resting: true }));

/** The starter pack, shared by the Status and Coach tabs. */
/** A missing or odd answer (older server) = no pack: it only ever shows when the server says so. */
export const loadStarterPack = async (): Promise<CoachCard[]> => {
  const cards = (await ask<{ cards?: unknown } | undefined>({ kind: "starter-pack" }))?.cards;
  return Array.isArray(cards) ? (cards as CoachCard[]) : [];
};
export const addStarterPack: StarterAdd = async (items) => {
  try {
    const r = await ask<{ saved: unknown[]; failed: unknown[] }>({ kind: "starter-pack-add", items });
    const n = r.saved.length;
    if (!n) return { ok: false, error: "Not saved. Try again in a moment." };
    return { ok: true, note: `Saved ${n === 1 ? "1 rule" : `${n} rules`}. ${n === 1 ? "It protects" : "They protect"} your next trade.${r.failed.length ? ` ${r.failed.length} couldn't be saved.` : ""}` };
  } catch {
    return { ok: false, error: "Not saved. Try again in a moment." };
  }
};

export function Coach({ openStarter = false, autoAsk }: { openStarter?: boolean; autoAsk?: string }) {
  // The side panel gives the chat the whole height (minus header, tabs and the input).
  const height = usePlace() === "sidepanel" ? "h-[calc(100vh-230px)]" : "h-[340px]";
  const api = useMemo<CoachApi>(
    () => ({
      loadHistory: async () => (await ask<{ messages: CoachMessage[] }>({ kind: "history" })).messages,
      send: (text) => orResting(ask<CoachTurn>({ kind: "send", text })),
      starter: (answers) => orResting(ask<CoachTurn>({ kind: "starter", answers })),
      rules: async () => {
        const r = (await browser.runtime.sendMessage({ type: "record", call: { kind: "rules" } } satisfies RuntimeMessage)) as CoachAnswer;
        const rows = (r?.ok ? (r.data as { rules?: { id: string; status?: string; rule?: Rule }[] })?.rules : undefined) ?? [];
        // Same list and order as My rules numbers them (active only, oldest first).
        return rows.filter((x) => x.status !== "disabled" && x.rule).map((x) => ({ ...x.rule!, id: x.id }));
      },
      starterPack: { load: loadStarterPack, add: addStarterPack },
      // Anything unclear counts as "has rules": the chip only shows when we KNOW there are none.
      ruleCount: async () => ((await browser.runtime.sendMessage({ type: "status" } satisfies RuntimeMessage)) as { activeRules?: number } | undefined)?.activeRules ?? -1,
      confirm: async (card: CoachCard, outcome) => {
        try {
          await ask({ kind: "confirm", id: card.id, outcome });
          return { ok: true, note: "Saved. It protects your next trade." };
        } catch {
          return { ok: false, error: "Not saved. Try again in a moment." };
        }
      },
      dismiss: async (card) => {
        await ask({ kind: "dismiss", id: card.id }).catch(() => {});
      },
    }),
    [],
  );
  return <CoachChat api={api} chips={COACH_IDEAS} heightClass={height} openStarter={openStarter} {...(autoAsk ? { autoAsk } : {})} />;
}
