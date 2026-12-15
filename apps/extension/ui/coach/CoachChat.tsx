// The coach chat window. One component, two homes:
//   - the popup's Coach tab (signed in: calls go through the background, which holds the token)
//   - the demo page (made-up trader: calls the public demo endpoint, Confirm saves nothing)
// It never talks to the AI itself: every call goes to OUR server, and every rule sentence on a card
// was written by code (readback), not by the AI. Nothing is saved until the trader taps Confirm.
import { useEffect, useRef, useState } from "react";
import { COACH_RESTING, STARTER_QUESTIONS, type CoachCard, type CoachMessage, type CoachTurn, type Outcome, type StarterAnswers } from "@tilt/core/coach-types";
import { COINGECKO_CREDIT } from "../cards";
import { BacktestView } from "../record/BacktestView";
import { ReplayChart } from "../record/ReplayChart";

export interface CoachApi {
  /** Earlier messages (popup). Absent: the chat starts empty (demo). */
  loadHistory?: () => Promise<CoachMessage[]>;
  send: (text: string, history: CoachMessage[]) => Promise<CoachTurn>;
  /** Saves (popup) or pretends to (demo). Returns the line to show under the card. */
  confirm: (card: CoachCard, outcome: Outcome) => Promise<{ ok: true; note: string } | { ok: false; error: string }>;
  dismiss?: (card: CoachCard) => Promise<void>;
  /** The starter plan for traders with little history (popup only). */
  starter?: (answers: StarterAnswers) => Promise<CoachTurn>;
}

const LABEL: Record<Outcome, string> = { remind: "Remind", pause: "Pause", block: "Block" };

/** Light/dark for the popup; always dark on the demo page. */
const TONES = {
  popup: {
    bubbleUser: "bg-accent-600 text-white",
    bubbleCoach: "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100",
    resting: "border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400",
    card: "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900",
    muted: "text-zinc-500 dark:text-zinc-400",
    input: "border-zinc-300 bg-white text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100",
    chip: "border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800",
    primary: "bg-accent-600 text-white hover:bg-accent-700",
    dot: "bg-zinc-400 dark:bg-zinc-500",
  },
  demo: {
    bubbleUser: "bg-accent-600 text-white",
    bubbleCoach: "bg-zinc-800 text-zinc-100",
    resting: "border-zinc-800 bg-zinc-900 text-zinc-400",
    card: "border-zinc-800 bg-zinc-950",
    muted: "text-zinc-400",
    input: "border-zinc-700 bg-zinc-950 text-zinc-100 placeholder:text-zinc-600",
    chip: "border-zinc-700 text-zinc-300 hover:bg-zinc-800",
    primary: "bg-accent-600 text-white hover:bg-accent-500",
    dot: "bg-zinc-500",
  },
} as const;

/** Shown while the coach works: replies take 5 to 15 seconds, so say so. */
export const COACH_THINKING = "Thinking…";
type Tone = (typeof TONES)[keyof typeof TONES];

export function CoachChat({ api, chips = [], tone = "popup", heightClass = "h-80" }: { api: CoachApi; chips?: readonly string[]; tone?: keyof typeof TONES; heightClass?: string }) {
  const t = TONES[tone];
  const [messages, setMessages] = useState<CoachMessage[]>([]);
  const [loaded, setLoaded] = useState(!api.loadHistory);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<number>();
  const [showStarter, setShowStarter] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!api.loadHistory) return;
    api
      .loadHistory()
      .then(setMessages)
      .catch(() => setMessages([{ role: "coach", text: COACH_RESTING, cards: [], at: Date.now() }]))
      .finally(() => setLoaded(true));
  }, [api]);
  // Braces on purpose: an effect may only return a cleanup function. Newer Chrome (159+) makes
  // scrollIntoView return a Promise, and React then tried to call that Promise on the next render
  // ("l is not a function" in the popup).
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  async function run(userText: string, call: () => Promise<CoachTurn>) {
    const mine: CoachMessage = { role: "user", text: userText, cards: [], at: Date.now() };
    setMessages((m) => [...m, mine]);
    setBusy(true);
    let turn: CoachTurn;
    try {
      turn = await call();
    } catch {
      turn = { reply: COACH_RESTING, cards: [], resting: true };
    }
    setBusy(false);
    if (turn.left !== undefined) setLeft(turn.left);
    setMessages((m) => [...m, { role: "coach", text: turn.reply, cards: turn.cards, ...(turn.replay ? { replay: turn.replay } : {}), at: Date.now() }]);
  }

  const ask = (q: string) => {
    const s = q.trim();
    if (!s || busy) return;
    setText("");
    const before = messages;
    void run(s, () => api.send(s, before));
  };

  const setCard = (id: string, patch: Partial<CoachCard>) =>
    setMessages((ms) => ms.map((m) => ({ ...m, cards: m.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)) })));

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className={`${heightClass} overflow-y-auto pr-1`} role="log" aria-label="Coach conversation" aria-busy={busy || !loaded}>
        {!loaded && (
          <div className="flex flex-col gap-2" aria-label="Loading">
            <div className={`h-9 w-3/4 animate-pulse rounded-2xl ${t.bubbleCoach}`} />
            <div className={`ml-auto h-9 w-1/2 animate-pulse rounded-2xl ${t.bubbleCoach}`} />
          </div>
        )}
        {loaded && messages.length === 0 && (
          <div className={`rounded-xl border border-dashed p-3 text-xs ${t.card} ${t.muted}`}>
            Ask about your record, or tell me a rule you want. I only use your own numbers, and nothing is saved until you tap Confirm.
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`mb-3 flex flex-col gap-1.5 ${m.role === "user" ? "items-end" : "items-start"}`}>
            {m.role === "coach" && m.text === COACH_RESTING ? (
              // The coach couldn't answer (server, network or daily limit): calm, never an error.
              <p data-testid="coach-resting" className={`flex max-w-[88%] items-center gap-2 rounded-2xl rounded-bl-md border px-3 py-2 ${t.resting}`}>
                <span aria-hidden="true">☾</span>
                {m.text}
              </p>
            ) : (
              <p className={`max-w-[88%] whitespace-pre-wrap rounded-2xl px-3 py-2 leading-relaxed ${m.role === "user" ? `rounded-br-md ${t.bubbleUser}` : `rounded-bl-md ${t.bubbleCoach}`}`}>{m.text}</p>
            )}
            {m.replay && (
              <div className={`w-full rounded-xl border p-3 ${t.card}`}>
                <p className={`mb-1 text-[11px] font-semibold uppercase tracking-wide ${t.muted}`}>Trade replay</p>
                <ReplayChart chart={m.replay} tone={tone === "demo" ? "dark" : "auto"} />
              </div>
            )}
            {m.cards.map((c) => (
              <RuleCard key={c.id} card={c} t={t} api={api} onChange={(p) => setCard(c.id, p)} />
            ))}
          </div>
        ))}
        {busy && (
          <div role="status" data-testid="coach-thinking" className={`mb-3 flex w-fit items-center gap-2 rounded-2xl rounded-bl-md px-3 py-2 ${t.bubbleCoach}`}>
            <span aria-hidden="true" className="flex gap-1">
              {[0, 150, 300].map((d) => (
                <span key={d} style={{ animationDelay: `${d}ms` }} className={`size-1.5 rounded-full motion-safe:animate-bounce ${t.dot}`} />
              ))}
            </span>
            <span>{COACH_THINKING}</span>
            <span className={`text-xs ${t.muted}`}>usually 5 to 15 s</span>
          </div>
        )}
        <div ref={end} />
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
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {chips.map((c) => (
                <button key={c} disabled={busy} onClick={() => ask(c)} className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-40 ${t.chip}`}>
                  {c}
                </button>
              ))}
              {api.starter && (
                <button disabled={busy} onClick={() => setShowStarter(true)} className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-40 ${t.chip}`}>
                  New here? Starter plan
                </button>
              )}
            </div>
          )}
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              ask(text);
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Ask the coach…" aria-label="Message the coach" className={`min-w-0 flex-1 rounded-lg border px-3 py-2 ${t.input}`} />
            <button disabled={busy || !text.trim()} className={`rounded-lg px-4 py-2 font-medium disabled:opacity-40 ${t.primary}`}>
              Send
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
