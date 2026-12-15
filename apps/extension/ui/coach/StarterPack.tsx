// "Start with 5 safe rules": the new-trader starter pack, as suggestion flashcards (same row and card
// look as the coach's `suggest` block). Shown to a signed-in trader with NO active rules (popup Status
// and Coach tabs, and the coach's empty chat), and on the demo page's "New trader" view.
//
// The cards come from our server, built by code (readback sentences, strength policy). Here the trader
// can remove a card or change its strength; nothing is saved until "Add these rules". That sends only
// WHICH rules and HOW strong: the server rebuilds each card from its own list and confirms it like any
// coach card. Once the trader has any rule, the server stops offering the pack and it disappears.
import { useState } from "react";
import type { CoachCard, Outcome } from "@tilt/core/coach-types";
import { FLASHCARD, FlashRow, flashItem } from "./Blocks";
import type { Tone } from "./CoachChat";

export interface StarterChoice {
  key: string;
  outcome: Outcome;
}
export type StarterAdd = (items: StarterChoice[]) => Promise<{ ok: true; note: string } | { ok: false; error: string }>;

/** The server's card id is "starter-<key>"; the key is what goes back. */
export const starterKey = (card: CoachCard) => card.id.replace(/^starter-/, "");

const LABEL: Record<Outcome, string> = { remind: "Remind", pause: "Pause", block: "Block" };
const HEADING = "text-[11px] font-semibold uppercase tracking-wide";

export const addLabel = (n: number) => (n === 1 ? "Add this rule" : `Add these ${n} rules`);

export function StarterPack({ cards, t, onAdd, onCustomise }: { cards: CoachCard[]; t: Tone; onAdd: StarterAdd; onCustomise?: () => void }) {
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [choice, setChoice] = useState<Record<string, Outcome>>(() => Object.fromEntries(cards.map((c) => [c.id, c.selected])));
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string }>();
  const shown = cards.filter((c) => !removed.has(c.id));

  async function add() {
    setSaving(true);
    const r = await onAdd(shown.map((c) => ({ key: starterKey(c), outcome: choice[c.id] ?? c.selected }))).catch(() => ({ ok: false as const, error: "Couldn't reach the server. Nothing was saved." }));
    setSaving(false);
    setNote(r.ok ? { ok: true, text: r.note } : { ok: false, text: r.error });
  }

  if (note?.ok)
    return (
      <p data-testid="starter-pack-done" role="status" className={`rounded-xl border p-3 text-sm ${t.card}`}>
        {note.text}
      </p>
    );

  return (
    <section data-block="starter-pack" aria-label="Starter rules" className="@container flex w-full flex-col gap-2">
      <div>
        <p className="text-[15px] font-semibold">Start with {cards.length} safe rules</p>
        <p className={`text-xs ${t.muted}`}>Change the strength or remove any. Nothing is saved until you tap Add.</p>
      </div>
      {shown.length > 0 ? (
        <FlashRow count={shown.length}>
          {shown.map((c) => {
            const o = choice[c.id] ?? c.selected;
            return (
              <li key={c.id} className={flashItem(shown.length)}>
                <article data-starter={starterKey(c)} className={`${FLASHCARD} ${t.card}`}>
                  <div className="flex items-start justify-between gap-2">
                    <p className={`${HEADING} ${t.muted}`}>{LABEL[o]}</p>
                    <button
                      type="button"
                      aria-label={`Remove: ${c.readbacks[o]}`}
                      onClick={() => setRemoved(new Set([...removed, c.id]))}
                      className={`-mr-1 -mt-1 rounded-md px-1.5 text-sm leading-none ${t.muted}`}
                    >
                      ×
                    </button>
                  </div>
                  <p className="text-[14px] font-medium leading-snug">{c.readbacks[o]}</p>
                  <p className={`text-xs leading-snug ${t.muted}`}>{c.why}</p>
                  <div className="mt-auto flex gap-1 pt-1" role="radiogroup" aria-label="How strong">
                    {c.options.map((x) => (
                      <button
                        key={x}
                        type="button"
                        role="radio"
                        aria-checked={o === x}
                        onClick={() => setChoice({ ...choice, [c.id]: x })}
                        className={`rounded-lg border px-2 py-1 text-xs ${o === x ? t.primary : t.chip}`}
                      >
                        {LABEL[x]}
                      </button>
                    ))}
                  </div>
                  {c.capped && <p className={`text-[11px] ${t.muted}`}>Market data can only pause you, never block.</p>}
                </article>
              </li>
            );
          })}
        </FlashRow>
      ) : (
        <p className={`text-xs ${t.muted}`}>
          All removed.{" "}
          <button type="button" onClick={() => setRemoved(new Set())} className="font-medium underline">
            Show them again
          </button>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={saving || shown.length === 0} onClick={() => void add()} className={`rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-40 ${t.primary}`}>
          {saving ? "Saving…" : addLabel(shown.length)}
        </button>
        {onCustomise && (
          <button type="button" onClick={onCustomise} className={`rounded-lg border px-3 py-1.5 text-sm ${t.chip}`}>
            Customise with the coach
          </button>
        )}
      </div>
      {note && !note.ok && <p role="alert" className={`text-xs ${t.muted}`}>{note.text}</p>}
    </section>
  );
}
