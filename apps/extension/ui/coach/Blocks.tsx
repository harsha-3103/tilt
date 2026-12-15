// The coach's visual blocks, drawn under its (short) text. "The AI chooses, the code renders": the
// server filled every number, label and sentence in a block from stored data; this file only lays
// them out. Nothing here formats a number the server didn't send (dates and "2 days ago" excepted).
//
// Width: one layout for the popup (about 330 px of chat) and the demo page (wider). Container
// queries (@container / @lg:) switch on the CHAT's width, not the window's, so the popup and the
// demo each get the right one.
import { useState, type ReactNode } from "react";
import { relativeAgo } from "@tilt/core/relative-time";
import type { ActivityItem, CoachBlock, CoachCard, FindingsBlock, RuleActivityBlock, SnapshotBlock, Suggestion, SuggestionsBlock } from "@tilt/core/coach-types";
import { OUTCOME } from "../cards";
import { TONE } from "../kit";
import { ReplayChart } from "../record/ReplayChart";
import { BADGE_PILL, FINDING_BADGE } from "../record/badges";
import type { Tone } from "./CoachChat";

export interface BlockProps {
  t: Tone;
  tone: "popup" | "demo";
  /** The existing rule-card flow (confirm, backtest), drawn by the chat. */
  renderCard: (card: CoachCard) => ReactNode;
  /** "Not now" on a suggestion that carries a card: the chat dismisses the card (popup) or just hides it (demo). */
  onDismiss?: (card: CoachCard) => void;
  /** "Now", for relative times. A prop so tests can fix it. */
  now?: number;
}

const HEADING = "text-[11px] font-semibold uppercase tracking-wide";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function BlockView({ block, ...p }: BlockProps & { block: CoachBlock }) {
  switch (block.type) {
    case "snapshot":
      return <Snapshot b={block} {...p} />;
    case "findings":
      return <FindingsGrid b={block} {...p} />;
    case "rule_activity":
      return <Activity b={block} {...p} />;
    case "suggestions":
      return <Suggestions b={block} {...p} />;
  }
}

// ---------- snapshot ----------

const monthYear = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", year: "numeric" });

function Snapshot({ b, t }: BlockProps & { b: SnapshotBlock }) {
  const stats: [string, number][] = [
    ["Closed trades", b.closedTrades],
    ["Severe losses", b.severeLosses],
    ["Liquidations", b.liquidations],
    ["Sessions", b.sessions],
  ];
  return (
    <section data-block="snapshot" aria-label="Your record" className={`@container w-full rounded-xl border p-3 ${t.card}`}>
      <div className="flex items-baseline justify-between gap-2">
        <p className={`${HEADING} ${t.muted}`}>Your record</p>
        {b.from !== null && b.to !== null && <p className={`text-[11px] ${t.muted}`}>{`${monthYear(b.from)} – ${monthYear(b.to)}`}</p>}
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 @lg:grid-cols-4">
        {stats.map(([label, n]) => (
          <div key={label} className="min-w-0">
            <dd className="text-2xl font-semibold leading-tight tabular-nums">{n}</dd>
            <dt className={`text-xs ${t.muted}`}>{label}</dt>
          </div>
        ))}
      </dl>
    </section>
  );
}

// ---------- findings ----------

function FindingsGrid({ b, t, tone }: BlockProps & { b: FindingsBlock }) {
  // The focused tile starts open, so its sentence is there without a tap.
  const [open, setOpen] = useState<string | null>(b.focus);
  return (
    <section data-block="findings" aria-label="What your record shows" className={`@container w-full rounded-xl border p-3 ${t.card}`}>
      <p className={`${HEADING} ${t.muted}`}>What your record shows</p>
      <ul className="mt-2 grid grid-cols-2 gap-1.5 @lg:grid-cols-4">
        {b.tiles.map((x) => {
          const isOpen = open === x.id;
          const focus = b.focus === x.id;
          return (
            <li key={x.id} className={isOpen ? "col-span-full" : ""}>
              <button
                type="button"
                data-tile={x.id}
                data-focus={focus || undefined}
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : x.id)}
                className={`flex h-full w-full flex-col items-start gap-1 rounded-lg border p-2 text-left transition-colors duration-150 ${focus ? "border-accent-500 ring-1 ring-accent-500" : "border-line hover:border-line-strong"}`}
              >
                <span className="text-[13px] font-medium leading-tight">{cap(x.name)}</span>
                <span className={`${BADGE_PILL} ${FINDING_BADGE[x.badge][tone === "demo" ? "dark" : "auto"]}`}>{x.badge}</span>
                <span className={`text-[11px] tabular-nums ${t.muted}`}>
                  {x.severeIn} of {x.nIn} vs {x.severeOut} of {x.nOut}
                </span>
                {isOpen && <span className="mt-1 text-xs leading-snug">{x.sentence}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <p className={`mt-2 text-[11px] ${t.muted}`}>Severe losses in the group vs your other trades. Tap a tile to read it.</p>
    </section>
  );
}

// ---------- rule activity ----------

const VERDICT = { remind: "Reminded you", pause: "Paused you", block: "Blocked" } as const;
const CHOICE = { proceeded: "you traded anyway", cancelled: "you didn't trade", released: "you went ahead" } as const;
const CHANGE = { create: "Rule added", tighten: "Rule made stricter", loosen: "Rule loosened", disable: "Rule turned off", enable: "Rule turned back on", delete: "Rule deleted" } as const;

function Activity({ b, t, now = Date.now() }: BlockProps & { b: RuleActivityBlock }) {
  return (
    <section data-block="rule_activity" aria-label="What your rules did" className={`w-full rounded-xl border p-3 ${t.card}`}>
      <p className={`${HEADING} ${t.muted}`}>Your rules, last {b.days} days</p>
      {b.items.length === 0 ? (
        <p className={`mt-2 text-xs ${t.muted}`}>No reminders, pauses or blocks, and no rule changes.</p>
      ) : (
        <ol className="mt-2 flex flex-col gap-2">
          {b.items.map((x, i) => (
            <ActivityRow key={i} x={x} t={t} now={now} />
          ))}
        </ol>
      )}
    </section>
  );
}

function ActivityRow({ x, t, now }: { x: ActivityItem; t: Tone; now: number }) {
  const dot = x.kind === "verdict" ? OUTCOME[x.verdict].dot : TONE.neutral.dot;
  const head = x.kind === "verdict" ? `${VERDICT[x.verdict]} · ${CHOICE[x.choice]}` : CHANGE[x.change];
  return (
    <li className="flex gap-2">
      <span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${dot}`} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[13px] font-medium">{head}</span>
          <span className={`shrink-0 text-[11px] ${t.muted}`}>{relativeAgo(x.at, now)}</span>
        </div>
        <p className={`line-clamp-2 text-xs ${t.muted}`}>{x.rule}</p>
      </div>
    </li>
  );
}

// ---------- flashcards (suggestions, the starter pack) ----------

/** Narrow: a row you swipe, snapping to each card. Wide: side by side. Needs an @container parent. */
export function FlashRow({ count, children }: { count: number; children: ReactNode }) {
  return (
    <ul className={`-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-1 @lg:grid @lg:overflow-visible ${count > 1 ? "@lg:grid-cols-2" : ""} ${count > 2 ? "@3xl:grid-cols-3" : ""}`}>
      {children}
    </ul>
  );
}
/** One card in a FlashRow: most of the width when there are several, so the next one peeks in. */
export const flashItem = (count: number) => `${count > 1 ? "w-[85%]" : "w-full"} shrink-0 snap-start @lg:w-auto`;
export const FLASHCARD = "flex h-full flex-col gap-1.5 rounded-xl border p-3";

// ---------- suggestions ----------

function Suggestions({ b, t, tone, renderCard, onDismiss }: BlockProps & { b: SuggestionsBlock }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  /** What is open under the cards: one suggestion's rule card or example, full width. */
  const [open, setOpen] = useState<{ id: string; what: "card" | "example" } | null>(null);
  const shown = b.items.filter((s) => !hidden.has(s.id));
  const opened = open ? shown.find((s) => s.id === open.id) : undefined;
  if (!shown.length) return null;
  return (
    <section data-block="suggestions" aria-label="Suggestions" className="@container flex w-full flex-col gap-2">
      <FlashRow count={shown.length}>
        {shown.map((s) => (
          <li key={s.id} className={flashItem(shown.length)}>
            <Flashcard
              s={s}
              t={t}
              open={open?.id === s.id ? open.what : null}
              onOpen={(what) => setOpen(open?.id === s.id && open.what === what ? null : { id: s.id, what })}
              onHide={() => {
                setHidden(new Set([...hidden, s.id]));
                if (open?.id === s.id) setOpen(null);
                if (s.card && (s.card.status ?? "pending") === "pending") onDismiss?.(s.card);
              }}
            />
          </li>
        ))}
      </FlashRow>
      {opened && open?.what === "card" && opened.card && renderCard(opened.card)}
      {opened && open?.what === "example" && opened.example && (
        <div className={`w-full rounded-xl border p-3 ${t.card}`}>
          <p className={`mb-1 ${HEADING} ${t.muted}`}>Example from your record</p>
          <ReplayChart chart={opened.example} tone={tone === "demo" ? "dark" : "auto"} />
        </div>
      )}
    </section>
  );
}

function Flashcard({ s, t, open, onOpen, onHide }: { s: Suggestion; t: Tone; open: "card" | "example" | null; onOpen: (w: "card" | "example") => void; onHide: () => void }) {
  const status = s.card?.status;
  return (
    <article data-suggestion={s.id} className={`${FLASHCARD} ${t.card}`}>
      <p className={`${HEADING} ${t.muted}`}>{s.kind === "keep_rule" ? "Keep doing" : "Suggestion"}</p>
      <h3 className="text-[15px] font-semibold leading-snug">{s.title}</h3>
      <p className={`text-xs leading-snug ${t.muted}`}>{s.reason}</p>
      <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
        {s.card && status === "confirmed" && <span className={`text-xs font-medium ${t.muted}`}>Saved as a rule.</span>}
        {s.card && (status === undefined || status === "pending") && (
          <button type="button" aria-expanded={open === "card"} onClick={() => onOpen("card")} className={`rounded-lg px-2.5 py-1 text-xs font-medium ${t.primary}`}>
            Make this a rule
          </button>
        )}
        {s.example && (
          <button type="button" aria-expanded={open === "example"} onClick={() => onOpen("example")} className={`rounded-lg border px-2.5 py-1 text-xs ${t.chip}`}>
            {open === "example" ? "Hide example" : "Show example"}
          </button>
        )}
        {status !== "confirmed" && (
          <button type="button" onClick={onHide} className={`rounded-lg px-2 py-1 text-xs ${t.muted}`}>
            Not now
          </button>
        )}
      </div>
    </article>
  );
}
