// The coach chat window. One component, two homes:
//   - the popup's Coach tab (signed in: calls go through the background, which holds the token)
//   - the demo page (made-up trader: calls the public demo endpoint, Confirm saves nothing)
// It never talks to the AI itself: every call goes to OUR server, and every rule sentence on a card
// was written by code (readback), not by the AI. Nothing is saved until the trader taps Confirm.
// Look: like the big chat apps. Coach replies are plain full-width text (no bubble) with a small mark;
// the trader's messages are a quiet pill on the right.
import { useCallback, useEffect, useRef, useState } from "react";
import { COACH_CHIPS, COACH_RESTING, STARTER_QUESTIONS, type CoachCard, type CoachMessage, type CoachTurn, type Outcome, type StarterAnswers } from "@tilt/core/coach-types";
import { COINGECKO_CREDIT } from "../cards";
import { Mark } from "../brand";
import { BacktestView } from "../record/BacktestView";
import { ReplayChart } from "../record/ReplayChart";
import { Markdown, revealFor } from "./markdown";
import { BlockView } from "./Blocks";
import { StarterPack, type StarterAdd } from "./StarterPack";

export interface CoachApi {
  /** Earlier messages (popup). Absent: the chat starts empty (demo). */
  loadHistory?: () => Promise<CoachMessage[]>;
  send: (text: string, history: CoachMessage[]) => Promise<CoachTurn>;
  /** Saves (popup) or pretends to (demo). Returns the line to show under the card. */
  confirm: (card: CoachCard, outcome: Outcome) => Promise<{ ok: true; note: string } | { ok: false; error: string }>;
  dismiss?: (card: CoachCard) => Promise<void>;
  /** The starter plan for traders with little history (popup only). */
  starter?: (answers: StarterAnswers) => Promise<CoachTurn>;
  /** The "Start with 5 safe rules" pack: [] once the trader has any rule (popup only). */
  starterPack?: { load: () => Promise<CoachCard[]>; add: StarterAdd };
}

const LABEL: Record<Outcome, string> = { remind: "Remind", pause: "Pause", block: "Block" };

/** Light/dark for the popup; always dark on the demo page. */
export const TONES = {
  popup: {
    bubbleUser: "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100",
    coachText: "text-zinc-900 dark:text-zinc-100",
    note: "border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400",
    card: "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900",
    muted: "text-zinc-500 dark:text-zinc-400",
    input: "border-zinc-300 bg-white text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100",
    chip: "border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800",
    primary: "bg-accent-600 text-white hover:bg-accent-700",
    shimmer: "[--sb:#52525b] [--sh:#18181b] dark:[--sb:#a1a1aa] dark:[--sh:#f4f4f5]",
    skeleton: "bg-zinc-100 dark:bg-zinc-800",
    floating: "border-zinc-300 bg-white text-zinc-700 shadow dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200",
  },
  demo: {
    bubbleUser: "bg-zinc-800 text-zinc-100",
    coachText: "text-zinc-100",
    note: "border-zinc-800 bg-zinc-900 text-zinc-400",
    card: "border-zinc-800 bg-zinc-950",
    muted: "text-zinc-400",
    input: "border-zinc-700 bg-zinc-950 text-zinc-100 placeholder:text-zinc-600",
    chip: "border-zinc-700 text-zinc-300 hover:bg-zinc-800",
    primary: "bg-accent-600 text-white hover:bg-accent-500",
    shimmer: "[--sb:#a1a1aa] [--sh:#f4f4f5]",
    skeleton: "bg-zinc-800",
    floating: "border-zinc-700 bg-zinc-900 text-zinc-200 shadow",
  },
} as const;
export type Tone = (typeof TONES)[keyof typeof TONES];

/** What the coach seems to be doing while it works (replies take 5 to 15 seconds). The third line
 *  only appears when the trader asked for a rule, so we never promise a card that isn't coming. */
export const COACH_STAGES = ["Reading your record…", "Checking the numbers…", "Drafting a rule card…"] as const;
const STAGE_MS = 2600;
/** Gap between one block fading in and the next. */
const BLOCK_STAGGER_MS = 120;
const wantsRule = (text: string) => /\b(rule|block|pause|remind|stop me|make me|limit|cooldown)\b/i.test(text);

/** Two follow-up chips that fit the last reply, from a fixed list (no extra server call). */
export function followUps(messages: CoachMessage[]): string[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "coach" || last.text === COACH_RESTING) return [];
  const asked = new Set(messages.filter((m) => m.role === "user").map((m) => m.text));
  const pool = last.cards.length > 0 ? [COACH_CHIPS[0], COACH_CHIPS[3], COACH_CHIPS[4]] : last.blocks?.length ? [COACH_CHIPS[1], COACH_CHIPS[3], COACH_CHIPS[2]] : last.replay ? ["Make me a rule for that", COACH_CHIPS[0], COACH_CHIPS[2]] : [COACH_CHIPS[1], COACH_CHIPS[2], COACH_CHIPS[0]];
  return pool.filter((c) => !asked.has(c)).slice(0, 2);
}

/** Honours the system "reduce motion" setting, and follows it if it changes. */
function useReducedMotion(): boolean {
  const query = () => (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")) || undefined;
  const [reduced, setReduced] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const q = query();
    if (!q?.addEventListener) return;
    const on = () => setReduced(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function CoachChat({
  api,
  chips = [],
  tone = "popup",
  heightClass = "h-80",
  openStarter = false,
}: {
  api: CoachApi;
  chips?: readonly string[];
  tone?: keyof typeof TONES;
  heightClass?: string;
  /** Open the starter-plan questions straight away ("Customise with the coach" on the Status tab). */
  openStarter?: boolean;
}) {
  const t = TONES[tone];
  const reduced = useReducedMotion();
  const [messages, setMessages] = useState<CoachMessage[]>([]);
  const [loaded, setLoaded] = useState(!api.loadHistory);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [askedRule, setAskedRule] = useState(false);
  const [left, setLeft] = useState<number>();
  const [showStarter, setShowStarter] = useState(openStarter && !!api.starter);
  const [pack, setPack] = useState<CoachCard[]>([]);
  /** The `at` of the reply that just arrived: only that one is revealed word by word. */
  const [freshAt, setFreshAt] = useState<number>();
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);

  useEffect(() => {
    if (!api.loadHistory) return;
    api
      .loadHistory()
      .then(setMessages)
      .catch(() => setMessages([{ role: "coach", text: COACH_RESTING, cards: [], at: Date.now() }]))
      .finally(() => setLoaded(true));
  }, [api]);

  // The starter pack, for a trader with no rules yet. A failure just leaves it out.
  useEffect(() => {
    if (!api.starterPack) return;
    api.starterPack
      .load()
      .then((c) => setPack(Array.isArray(c) ? c : []))
      .catch(() => setPack([]));
  }, [api]);

  const toBottom = useCallback(() => {
    const el = scroller.current;
    // scrollTo, not scrollIntoView: newer Chrome (159+) returns a Promise from scrollIntoView, and
    // React tried to call that Promise as an effect cleanup ("l is not a function" in the popup).
    el?.scrollTo?.({ top: el.scrollHeight, behavior: reduced ? "auto" : "smooth" });
  }, [reduced]);
  // Follow new content only while the trader is at the bottom; if they scrolled up to read, leave
  // them there and offer the ↓ button instead. Braces on purpose: an effect may only return a cleanup.
  useEffect(() => {
    if (pinned.current) toBottom();
    else setAway(true);
  }, [messages, busy, toBottom]);

  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (pinned.current) setAway(false);
  }

  async function run(userText: string, call: () => Promise<CoachTurn>) {
    const mine: CoachMessage = { role: "user", text: userText, cards: [], at: Date.now() };
    pinned.current = true; // sending your own message always brings you to the bottom
    setMessages((m) => [...m, mine]);
    setAskedRule(wantsRule(userText));
    setBusy(true);
    let turn: CoachTurn;
    try {
      turn = await call();
    } catch {
      turn = { reply: COACH_RESTING, cards: [], resting: true };
    }
    setBusy(false);
    if (turn.left !== undefined) setLeft(turn.left);
    const at = Date.now();
    setFreshAt(at);
    setMessages((m) => [...m, { role: "coach", text: turn.reply, cards: turn.cards, ...(turn.replay ? { replay: turn.replay } : {}), ...(turn.blocks?.length ? { blocks: turn.blocks } : {}), at }]);
  }

  const ask = (q: string) => {
    const s = q.trim();
    if (!s || busy) return;
    setText("");
    if (field.current) field.current.style.height = "auto";
    const before = messages;
    void run(s, () => api.send(s, before));
  };

  /** A card changed (saved, dismissed): wherever it sits, a plain card or inside a suggestion. */
  const setCard = (id: string, patch: Partial<CoachCard>) =>
    setMessages((ms) =>
      ms.map((m) => ({
        ...m,
        cards: m.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)),
        ...(m.blocks
          ? {
              blocks: m.blocks.map((b) =>
                b.type === "suggestions" ? { ...b, items: b.items.map((i) => (i.card?.id === id ? { ...i, card: { ...i.card, ...patch } } : i)) } : b,
              ),
            }
          : {}),
      })),
    );

  // Starter chips only on an empty chat; after a reply, up to two that fit it.
  const empty = loaded && messages.length === 0;
  const shownChips = busy || !loaded ? [] : empty ? chips : followUps(messages);

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="relative">
        <div ref={scroller} onScroll={onScroll} className={`${heightClass} overflow-y-auto pr-1`} role="log" aria-label="Coach conversation" aria-busy={busy || !loaded}>
          {!loaded && (
            <div className="flex flex-col gap-3" aria-label="Loading">
              <div className={`h-10 w-3/4 animate-pulse rounded-xl ${t.skeleton}`} />
              <div className={`ml-auto h-8 w-1/2 animate-pulse rounded-full ${t.skeleton}`} />
            </div>
          )}
          {empty && pack.length > 0 && api.starterPack && (
            <div className="mb-3">
              <StarterPack cards={pack} t={t} onAdd={api.starterPack.add} {...(api.starter ? { onCustomise: () => setShowStarter(true) } : {})} />
            </div>
          )}
          {empty && (
            <div className={`rounded-xl border border-dashed p-3 text-xs ${t.card} ${t.muted}`}>
              Ask about your record, or tell me a rule you want. I only use your own numbers, and nothing is saved until you tap Confirm.
            </div>
          )}
          {messages.map((m, i) => (
            <MessageView key={i} m={m} t={t} tone={tone} api={api} fresh={m.at === freshAt && !reduced} onCard={setCard} />
          ))}
          {busy && <Thinking t={t} rule={askedRule} reduced={reduced} />}
        </div>
        {away && (
          <button
            aria-label="Jump to the latest message"
            onClick={() => {
              pinned.current = true;
              setAway(false);
              toBottom();
            }}
            className={`absolute bottom-2 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border ${t.floating}`}
          >
            <span aria-hidden="true">↓</span>
          </button>
        )}
      </div>

      {api.starter && showStarter ? (
        <StarterForm
          t={t}
          onCancel={() => setShowStarter(false)}
          onSubmit={(answers) => {
            setShowStarter(false);
            void run("My starter plan answers", () => api.starter!(answers));
          }}
        />
      ) : (
        <>
          {(shownChips.length > 0 || (empty && api.starter)) && (
            <div className="flex flex-wrap gap-1">
              {shownChips.map((c) => (
                <button key={c} disabled={busy} onClick={() => ask(c)} className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-40 ${t.chip}`}>
                  {c}
                </button>
              ))}
              {empty && api.starter && (
                <button disabled={busy} onClick={() => setShowStarter(true)} className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-40 ${t.chip}`}>
                  New here? Starter plan
                </button>
              )}
            </div>
          )}
          <form
            className="flex items-end gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              ask(text);
            }}
          >
            <textarea
              ref={field}
              rows={1}
              value={text}
              maxLength={1000}
              placeholder="Ask the coach…"
              aria-label="Message the coach"
              onChange={(e) => {
                setText(e.target.value);
                // Grow with the text (up to about five lines), then scroll inside.
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
              }}
              onKeyDown={(e) => {
                // Enter sends, Shift+Enter is a new line. isComposing: don't send while an IME is mid-word.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask(text);
                }
              }}
              className={`max-h-[120px] min-w-0 flex-1 resize-none rounded-2xl border px-3 py-2 leading-snug ${t.input}`}
            />
            <button aria-label="Send" disabled={busy || !text.trim()} className={`flex size-9 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${t.primary}`}>
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>
          </form>
        </>
      )}
      <p className={`text-[11px] ${t.muted}`}>
        {left !== undefined && `${left} coach messages left today · `}Findings are observations from your history, not proof. Market weather: {COINGECKO_CREDIT}
      </p>
    </div>
  );
}

/** One message: the trader's pill, a calm system note, or a full-width coach reply with its cards. */
function MessageView({ m, t, tone, api, fresh, onCard }: { m: CoachMessage; t: Tone; tone: keyof typeof TONES; api: CoachApi; fresh: boolean; onCard: (id: string, p: Partial<CoachCard>) => void }) {
  if (m.role === "user") {
    return (
      <div className="mb-4 flex justify-end">
        <p className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-[14px] leading-snug ${t.bubbleUser}`}>{m.text}</p>
      </div>
    );
  }
  if (m.text === COACH_RESTING) {
    // The coach couldn't answer (server, network or daily limit): a calm note, never an error.
    return (
      <p data-testid="coach-resting" role="note" className={`mx-auto mb-4 flex w-fit max-w-[92%] items-center gap-2 rounded-full border px-3 py-1.5 text-xs ${t.note}`}>
        <span aria-hidden="true">☾</span>
        {m.text}
      </p>
    );
  }
  const reveal = fresh ? revealFor(m.text) : undefined;
  // Blocks, cards and replays wait for the words, then fade in one after another.
  const later = (i = 0) => (fresh ? { className: "tilt-fade", style: { animationDelay: `${reveal!.total + i * BLOCK_STAGGER_MS}ms` } } : { className: "", style: undefined });
  const blocks = m.blocks ?? [];
  const renderCard = (c: CoachCard) => <RuleCard card={c} t={t} api={api} onChange={(p) => onCard(c.id, p)} />;
  return (
    <div className="mb-5 flex gap-2.5">
      <Mark className="mt-0.5 size-5" />
      <div className={`flex min-w-0 flex-1 flex-col gap-2 text-[14.5px] leading-[1.55] ${t.coachText}`}>
        {m.text && <Markdown text={m.text} {...(reveal ? { reveal: { step: reveal.step } } : {})} />}
        {blocks.map((b, i) => (
          <div key={i} className={`w-full ${later(i).className}`} style={later(i).style}>
            <BlockView
              block={b}
              t={t}
              tone={tone}
              renderCard={renderCard}
              onDismiss={(c) => {
                if (api.dismiss) void api.dismiss(c).then(() => onCard(c.id, { status: "dismissed" }));
              }}
            />
          </div>
        ))}
        {m.replay && (
          <div className={`w-full rounded-xl border p-3 ${t.card} ${later(blocks.length).className}`} style={later(blocks.length).style}>
            <p className={`mb-1 text-[11px] font-semibold uppercase tracking-wide ${t.muted}`}>Trade replay</p>
            <ReplayChart chart={m.replay} tone={tone === "demo" ? "dark" : "auto"} />
          </div>
        )}
        {m.cards.map((c) => (
          <div key={c.id} className={`w-full ${later(blocks.length).className}`} style={later(blocks.length).style}>
            {renderCard(c)}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A small pulsing mark and one shimmering line that changes every few seconds. */
function Thinking({ t, rule, reduced }: { t: Tone; rule: boolean; reduced: boolean }) {
  const last = rule ? COACH_STAGES.length - 1 : 1; // no "Drafting a rule card…" unless a rule was asked for
  const [stage, setStage] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStage((s) => Math.min(s + 1, last)), STAGE_MS);
    return () => clearInterval(id);
  }, [last]);
  return (
    <div role="status" data-testid="coach-thinking" className="mb-5 flex items-center gap-2.5">
      <Mark className={`size-5 ${reduced ? "" : "tilt-pulse"}`} />
      <span key={stage} className={`text-[14.5px] ${reduced ? t.muted : `tilt-shimmer ${t.shimmer}`} ${reduced ? "" : "tilt-fade"}`}>
        {COACH_STAGES[stage]}
      </span>
    </div>
  );
}

/** One proposed rule: old → new in code-written sentences, the outcome choice (weakest pre-selected), Confirm. */
function RuleCard({ card, t, api, onChange }: { card: CoachCard; t: Tone; api: CoachApi; onChange: (p: Partial<CoachCard>) => void }) {
  const [choice, setChoice] = useState<Outcome>(card.selected);
  const [note, setNote] = useState<string>();
  const [saving, setSaving] = useState(false);
  const status = card.status ?? "pending";
  const done = status !== "pending";

  async function confirm() {
    setSaving(true);
    const r = await api.confirm(card, choice).catch(() => ({ ok: false as const, error: "Couldn't reach the server. Nothing was saved." }));
    setSaving(false);
    setNote(r.ok ? r.note : r.error);
    if (r.ok) onChange({ status: "confirmed", selected: choice });
  }

  return (
    <div className={`w-full rounded-xl border p-3 ${t.card}`}>
      <p className={`text-[11px] font-semibold uppercase tracking-wide ${t.muted}`}>{card.kind === "tighten" ? "Make a rule stricter" : "New rule"}</p>
      <p className="mt-1">
        <span className={t.muted}>Before: </span>
        {card.oldReadback ?? "no rule"}
      </p>
      <p className="mt-0.5">
        <span className={t.muted}>After: </span>
        <span className="font-medium">{card.readbacks[choice]}</span>
      </p>
      {card.why && <p className={`mt-1 text-xs ${t.muted}`}>{card.why}</p>}
      {card.backtest && <BacktestView backtest={card.backtest} muted={t.muted} />}

      {!done && (
        <>
          <div className="mt-2 flex gap-1" role="radiogroup" aria-label="What should happen">
            {card.options.map((o) => (
              <button
                key={o}
                role="radio"
                aria-checked={choice === o}
                onClick={() => setChoice(o)}
                className={`rounded-lg border px-2 py-1 text-xs ${choice === o ? t.primary : t.chip}`}
              >
                {LABEL[o]}
              </button>
            ))}
          </div>
          {card.capped && <p className={`mt-1 text-xs ${t.muted}`}>Market data can only pause you, never block: this card stops at {LABEL[card.ceiling].toLowerCase()}.</p>}
          <div className="mt-2 flex gap-2">
            <button disabled={saving} onClick={() => void confirm()} className={`rounded-lg px-3 py-1 text-xs font-medium disabled:opacity-40 ${t.primary}`}>
              {saving ? "Saving…" : "Confirm"}
            </button>
            {api.dismiss && (
              <button
                disabled={saving}
                onClick={() => void api.dismiss!(card).then(() => onChange({ status: "dismissed" }))}
                className={`rounded-lg border px-3 py-1 text-xs ${t.chip}`}
              >
                Not now
              </button>
            )}
          </div>
        </>
      )}
      {(note || done) && (
        <p className={`mt-2 text-xs font-medium ${t.muted}`}>{note ?? (status === "confirmed" ? "Saved." : status === "dismissed" ? "Not saved." : "Expired: ask the coach again.")}</p>
      )}
    </div>
  );
}

function StarterForm({ t, onSubmit, onCancel }: { t: Tone; onSubmit: (a: StarterAnswers) => void; onCancel: () => void }) {
  const [a, setA] = useState<Record<string, string>>({});
  const answers = (): StarterAnswers =>
    Object.fromEntries(
      STARTER_QUESTIONS.flatMap((q) => {
        const v = a[q.key]?.trim();
        if (!v) return [];
        return [[q.key, q.kind === "number" ? Number(v) : v]];
      }),
    );
  return (
    <form
      className={`flex flex-col gap-2 rounded-xl border p-3 ${t.card}`}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(answers());
      }}
    >
      <p className="font-medium">Starter plan: 4 quick questions</p>
      {STARTER_QUESTIONS.map((q) => (
        <label key={q.key} className="flex flex-col gap-0.5 text-xs">
          {q.question}
          {q.kind === "choice" ? (
            <select value={a[q.key] ?? ""} onChange={(e) => setA({ ...a, [q.key]: e.target.value })} className={`rounded-lg border px-2 py-1 ${t.input}`}>
              <option value="">(skip)</option>
              {q.choices.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          ) : (
            <input
              type={q.kind === "number" ? "number" : "text"}
              {...(q.kind === "number" ? { min: q.min, max: q.max, step: "any" } : { maxLength: q.maxLength })}
              value={a[q.key] ?? ""}
              onChange={(e) => setA({ ...a, [q.key]: e.target.value })}
              className={`rounded-lg border px-2 py-1 ${t.input}`}
            />
          )}
        </label>
      ))}
      <div className="flex gap-2">
        <button disabled={!Object.keys(answers()).length} className={`rounded-lg px-3 py-1 text-xs font-medium disabled:opacity-40 ${t.primary}`}>
          Suggest my rules
        </button>
        <button type="button" onClick={onCancel} className={`rounded-lg border px-3 py-1 text-xs ${t.chip}`}>
          Cancel
        </button>
      </div>
    </form>
  );
}
