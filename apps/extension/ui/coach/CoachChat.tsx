// The coach chat window. One component, two homes:
//   - the popup's Coach tab (signed in: calls go through the background, which holds the token)
//   - the demo page (made-up trader: calls the public demo endpoint, Confirm saves nothing)
// It never talks to the AI itself: every call goes to OUR server, and every rule sentence on a card
// was written by code (readback), not by the AI. Nothing is saved until the trader taps Confirm.
// Look: like the big chat apps. Coach replies are plain full-width text (no bubble) with a small mark;
// the trader's messages are a quiet pill on the right.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { COACH_RESTING, FIRST_RULES_QUESTION, STARTER_QUESTIONS, type CoachCard, type CoachMessage, type CoachTurn, type Outcome, type StarterAnswers } from "@tilt/core/coach-types";
import { coverReason, coveringRules, type Rule } from "@tilt/core";
import { COINGECKO_CREDIT } from "../cards";
import { Mark } from "../brand";
import { BacktestView } from "../record/BacktestView";
import { ReplayChart } from "../record/ReplayChart";
import { Markdown, revealFor } from "./markdown";
import { Button, Collapse, Chevron, Pill, RedundantBadge, STRENGTH, TONE } from "../kit";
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
  /** The starter rules the trader doesn't have yet (popup only). */
  starterPack?: { load: () => Promise<CoachCard[]>; add: StarterAdd };
  /** How many active rules the trader has (popup only): decides where "What should my first rules be?" shows. */
  ruleCount?: () => Promise<number>;
  /** The trader's active rules, in My rules order (popup only). A card's "redundant" check runs against these when it's drawn. */
  rules?: () => Promise<Rule[]>;
}

const LABEL: Record<Outcome, string> = { remind: "Remind", pause: "Pause", block: "Block" };

/** The chat's looks, from the design tokens. One set: light/dark and the always-dark demo page (.tilt-dark)
 *  come from the tokens themselves. Both names stay so callers keep working. */
const TONE_SET = {
  bubbleUser: "bg-sunken text-ink",
  coachText: "text-ink",
  note: "border-line bg-sunken text-muted",
  card: "border-line bg-surface",
  muted: "text-faint",
  input: "border-line-strong bg-surface text-ink placeholder:text-faint",
  chip: "border-line-strong text-muted hover:bg-sunken hover:text-ink",
  primary: "bg-accent-600 text-white hover:bg-accent-700 dark:hover:bg-accent-500",
  shimmer: "[--sb:#52525b] [--sh:#18181b] dark:[--sb:#a1a1aa] dark:[--sh:#f4f4f5]",
  skeleton: "bg-sunken",
  floating: "border-line-strong bg-raised text-muted shadow-float",
} as const;
export const TONES = { popup: TONE_SET, demo: TONE_SET } as const;
export type Tone = (typeof TONES)[keyof typeof TONES];

/** What the coach seems to be doing while it works (replies take 5 to 15 seconds). The third line
 *  only appears when the trader asked for a rule, so we never promise a card that isn't coming. */
export const COACH_STAGES = ["Reading your record…", "Checking the numbers…", "Drafting a rule card…"] as const;
const STAGE_MS = 2600;
/** Gap between one block fading in and the next. */
const BLOCK_STAGGER_MS = 120;
const wantsRule = (text: string) => /\b(rule|block|pause|remind|stop me|make me|limit|cooldown)\b/i.test(text);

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

/** The "Ideas" drop-up beside the input: a few good questions, one tap to ask. Escape or a click outside closes it. */
function Ideas({ ideas, disabled, onPick, onStarter }: { ideas: readonly string[]; disabled: boolean; onPick: (q: string) => void; onStarter?: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!ideas.length && !onStarter) return null;
  const pick = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className="flex h-9 items-center gap-1 rounded-full border border-line-strong bg-surface px-3 text-xs font-semibold text-muted transition duration-150 hover:bg-sunken hover:text-ink active:scale-95 disabled:opacity-40 motion-reduce:active:scale-100"
      >
        <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden="true">
          <path d="M8 1.75a4.25 4.25 0 0 0-2.5 7.7V11h5V9.45A4.25 4.25 0 0 0 8 1.75zM6 13h4M6.75 14.75h2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Ideas
      </button>
      {open && (
        <div role="menu" className="tilt-enter absolute bottom-11 left-0 z-20 w-64 rounded-xl border border-line bg-raised p-1 shadow-float">
          {ideas.map((q) => (
            <button key={q} type="button" role="menuitem" onClick={pick(() => onPick(q))} className="block w-full rounded-lg px-3 py-2 text-left text-body text-ink hover:bg-sunken">
              {q}
            </button>
          ))}
          {onStarter && (
            <button type="button" role="menuitem" onClick={pick(onStarter)} className="block w-full rounded-lg border-t border-line px-3 py-2 text-left text-body text-muted hover:bg-sunken">
              New here? Starter plan
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function CoachChat({
  api,
  chips = [],
  tone = "popup",
  heightClass = "h-80",
  openStarter = false,
  autoAsk,
}: {
  api: CoachApi;
  chips?: readonly string[];
  tone?: keyof typeof TONES;
  heightClass?: string;
  /** Open the starter-plan questions straight away ("Customise with the coach" on the Status tab). */
  openStarter?: boolean;
  /** Ask this once the history has loaded (the Status tab's "Set up your first rules"). */
  autoAsk?: string;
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
  /** The starter rules shown under the coach's reply to "What should my first rules be?". */
  const [packFor, setPackFor] = useState<{ at: number; cards: CoachCard[] }>();
  const pendingPack = useRef<CoachCard[] | undefined>(undefined);
  const [rules, setRules] = useState<number>();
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

  // How many rules they have: with none (and no chat yet) the starter question is a chip above the input.
  useEffect(() => {
    if (!api.ruleCount) return;
    api.ruleCount().then(setRules, () => setRules(undefined));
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
    if (pendingPack.current) setPackFor({ at, cards: pendingPack.current });
    pendingPack.current = undefined;
    setMessages((m) => [...m, { role: "coach", text: turn.reply, cards: turn.cards, ...(turn.replay ? { replay: turn.replay } : {}), ...(turn.blocks?.length ? { blocks: turn.blocks } : {}), at }]);
  }

  const ask = (q: string) => {
    const s = q.trim();
    if (!s || busy) return;
    setText("");
    if (field.current) field.current.style.height = "auto";
    const before = messages;
    // The starter rules come from the server's fixed list (no AI call), shown as cards: nothing is saved until the trader agrees.
    if (s === FIRST_RULES_QUESTION && api.starterPack) {
      const pack = api.starterPack;
      void run(s, async () => {
        const cards = await pack.load().catch(() => [] as CoachCard[]);
        pendingPack.current = cards.length ? cards : undefined;
        return {
          reply: cards.length
            ? `Here are ${cards.length} safe rules most traders start with. Change the strength or remove any you don't want. Nothing is saved until you tap Add.`
            : "You already have rules covering all of the starter ones. Ask me to suggest ideas based on your track record if you want more.",
          cards: [],
        };
      });
      return;
    }
    void run(s, () => api.send(s, before));
  };

  const autoAsked = useRef(false);
  useEffect(() => {
    if (!autoAsk || !loaded || autoAsked.current) return;
    autoAsked.current = true;
    ask(autoAsk);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoAsk, loaded]);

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

  const empty = loaded && messages.length === 0;
  // 0 rules and no coach message ever: the starter question is a chip above the input, not in Ideas. Otherwise only in Ideas.
  const firstRun = !!api.starterPack && rules === 0 && empty;
  const ideas = firstRun ? chips.filter((q) => q !== FIRST_RULES_QUESTION) : chips;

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
          {empty && (
            <div className={`rounded-xl border border-dashed p-3 text-xs ${t.card} ${t.muted}`}>
              Ask about your record, or tell me a rule you want. I only use your own numbers, and nothing is saved until you tap Confirm.
            </div>
          )}
          {messages.map((m, i) => (
            <Fragment key={i}>
              <MessageView m={m} t={t} tone={tone} api={api} fresh={m.at === freshAt && !reduced} onCard={setCard} />
              {packFor?.at === m.at && api.starterPack && (
                <div className="mb-3">
                  <StarterPack cards={packFor.cards} t={t} onAdd={api.starterPack.add} {...(api.starter ? { onCustomise: () => setShowStarter(true) } : {})} />
                </div>
              )}
            </Fragment>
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
          {firstRun && (
            <div className="flex">
              <button type="button" disabled={busy} onClick={() => ask(FIRST_RULES_QUESTION)} className={`rounded-full border px-3 py-1.5 text-xs font-medium disabled:opacity-40 ${t.chip}`}>
                {FIRST_RULES_QUESTION}
              </button>
            </div>
          )}
          <form
            className="flex items-end gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              ask(text);
            }}
          >
            <Ideas
              ideas={ideas}
              disabled={busy}
              onPick={ask}
              {...(api.starter ? { onStarter: () => setShowStarter(true) } : {})}
            />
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
        <StrengthPick cards={m.cards} t={t} renderCard={renderCard} />
        {m.cards
          .filter((c) => !(c.kind === "strength" && c.number))
          .map((c) => (
            <div key={c.id} className={`w-full ${later(blocks.length).className}`} style={later(blocks.length).style}>
              {renderCard(c)}
            </div>
          ))}
      </div>
    </div>
  );
}

/**
 * Several rules could be the one the trader meant ("make my leverage rule stronger"): each is a small option,
 * and only the one they pick opens its Confirm card. Nothing changes until that Confirm.
 */
export function StrengthPick({ cards, t, renderCard }: { cards: CoachCard[]; t: Tone; renderCard: (c: CoachCard) => React.ReactNode }) {
  const options = cards.filter((c) => c.kind === "strength" && c.number);
  const [picked, setPicked] = useState<string>();
  if (!options.length) return null;
  const chosen = options.find((c) => c.id === picked);
  return (
    <div data-testid="strength-pick" className="flex w-full flex-col gap-1.5">
      {!chosen && (
        <ul className="flex flex-col gap-1" aria-label="Which rule?">
          {options.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => setPicked(c.id)} className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${t.chip}`}>
                <span className="font-semibold">{c.number}.</span> {c.oldReadback} <span className="text-faint">({c.from ? LABEL[c.from] : ""} → {LABEL[c.selected]})</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen && renderCard(chosen)}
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

/**
 * One proposed rule, short by default: ONE sentence (code-written readback for the chosen strength), the
 * strength picker, Confirm. "Details" opens the before/after, the why and the backtest.
 */
/** Is this card's rule redundant at `choice`? From the live rules when we have them, else from what the card carried. */
export function coveredNow(card: CoachCard, choice: Outcome, live: Rule[] | undefined): { reason: string } | undefined {
  if (live) {
    const all = coveringRules({ when: card.rule.when, if: card.rule.if, then: choice, ...(card.rule.assets ? { assets: card.rule.assets } : {}) }, live);
    const by = all[0];
    return by ? { reason: coverReason(live.findIndex((r) => r.id === by.id) + 1, by, choice, all.length - 1) } : undefined;
  }
  const stored = card.coveredBy?.[choice];
  return stored ? { reason: stored.reason ?? `Rule #${stored.number} already covers this.` } : undefined;
}

function RuleCard({ card, t, api, onChange }: { card: CoachCard; t: Tone; api: CoachApi; onChange: (p: Partial<CoachCard>) => void }) {
  const [choice, setChoice] = useState<Outcome>(card.selected);
  // Redundancy is worked out HERE, against the rules as they are now (the stored copy can be old, or from an older server).
  const [live, setLive] = useState<Rule[]>();
  useEffect(() => {
    if (card.kind === "new" && (card.status ?? "pending") === "pending") api.rules?.().then(setLive, () => {});
  }, [api, card.kind, card.status]);
  const covered = card.kind === "new" ? coveredNow(card, choice, live) : undefined;
  const [note, setNote] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [details, setDetails] = useState(false);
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
      <div className="flex items-center justify-between gap-2">
        <p className={`${card.kind === "strength" ? "text-xs" : "text-[11px]"} font-semibold text-faint`}>
          {card.number ? `${card.number}. ` : ""}
          {card.kind === "delete" ? "Delete a rule" : card.kind === "tighten" ? "Replace a rule" : card.kind === "strength" ? "Make a rule stricter" : covered && !done ? <RedundantBadge /> : "New rule"}
        </p>
        {done && (
          <Pill tone={status === "confirmed" ? "pass" : "neutral"}>
            {status === "confirmed" ? (card.kind === "delete" ? "Deleted" : "Saved") : status === "dismissed" ? "Not saved" : "Expired"}
          </Pill>
        )}
      </div>
      {card.kind === "delete" ? (
        <p className="mt-1 text-body font-semibold text-ink">Delete: {card.oldReadback}?</p>
      ) : (
        <>
          {card.kind === "tighten" && card.oldReadback && (
            <p className="mt-1 text-xs text-faint">
              <span className="line-through">{card.oldReadback}</span> →
            </p>
          )}
          {card.kind === "strength" && card.from && (
            <p data-testid="strength-change" className="mt-1 text-xs font-semibold text-muted">
              <span className={`font-medium ${TONE[card.from].text}`}>{LABEL[card.from]}</span> <span className="font-normal">→</span>{" "}
              <span className={`font-medium ${TONE[card.selected].text}`}>{LABEL[card.selected]}</span>
            </p>
          )}
          <p className={`mt-1 text-body font-semibold ${covered && !done ? "text-muted" : "text-ink"}`}>{card.readbacks[choice]}</p>
        </>
      )}
      {/* Redundant: ONE line, written by code (coverReason). Otherwise a plain overlap, listed as before. */}
      {!done && covered ? (
        <p data-testid="redundant-reason" className="mt-1 text-xs text-muted">{covered.reason}</p>
      ) : !done && card.overlaps?.length ? (
        <p className="mt-1 text-xs text-muted">Overlaps your rule{card.overlaps.length > 1 ? "s" : ""}: {card.overlaps.map((o) => o.readback).join(" · ")}</p>
      ) : null}
      {!done && card.kind !== "delete" && card.kind !== "strength" && (
        <p className="mt-1 text-xs text-muted">
          Strength: <span className={`font-semibold ${TONE[STRENGTH[choice].tone].text}`}>{LABEL[choice]}</span>
          {card.intent && choice === card.intent.outcome ? <> · set from your words “{card.intent.words}”</> : null}
        </p>
      )}

      {!done && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {card.kind !== "delete" && card.kind !== "strength" && (
          <div className="flex gap-1 rounded-lg bg-sunken p-0.5" role="radiogroup" aria-label="What should happen">
            {card.options.map((o) => (
              <button
                key={o}
                role="radio"
                aria-checked={choice === o}
                onClick={() => setChoice(o)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition duration-150 ${choice === o ? `bg-surface shadow-soft ring-1 ring-line ${TONE[STRENGTH[o].tone].text}` : "text-faint hover:text-ink"}`}
              >
                {LABEL[o]}
              </button>
            ))}
          </div>
          )}
          <span className="ml-auto flex gap-1.5">
            {api.dismiss && (
              <Button size="sm" kind={covered ? "primary" : "quiet"} disabled={saving} onClick={() => void api.dismiss!(card).then(() => onChange({ status: "dismissed" }))}>
                {covered ? "Skip" : card.kind === "strength" ? "Cancel" : "Not now"}
              </Button>
            )}
            {/* Covered = Skip leads; Confirm still works (the trader decides). */}
            <Button size="sm" kind={covered ? "secondary" : "primary"} busy={saving} onClick={() => void confirm()}>
              {card.kind === "delete" ? "Confirm delete" : "Confirm"}
            </Button>
          </span>
        </div>
      )}
      {card.capped && !done && <p className="mt-1.5 text-xs text-faint">Market data can only pause you, never block: this card stops at {LABEL[card.ceiling].toLowerCase()}.</p>}
      {note && <p className="mt-2 text-xs font-semibold text-muted">{note}</p>}
      {!note && status === "expired" && <p className="mt-2 text-xs text-muted">Expired: ask the coach again.</p>}

      <button type="button" aria-expanded={details} onClick={() => setDetails(!details)} className="mt-2 flex items-center gap-1 text-xs font-semibold text-faint hover:text-ink">
        Details
        <Chevron open={details} />
      </button>
      <Collapse open={details}>
        <div className="pt-1.5 text-xs">
          <p>
            <span className="text-faint">Before: </span>
            {card.oldReadback ?? "no rule"}
          </p>
          <p className="mt-0.5">
            <span className="text-faint">After: </span>
            {card.readbacks[choice]}
          </p>
          {card.why && <p className="mt-1 text-muted">{card.why}</p>}
          {card.backtest && <BacktestView backtest={card.backtest} />}
        </div>
      </Collapse>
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
