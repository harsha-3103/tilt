// The cards the trader sees, on jup.ag and on the demo page (same component). Two shapes, by strength:
//   Reminder        → a small toast in the top-right corner that fades on its own; the trade goes ahead.
//   Paused / Blocked → centred over a soft dim: one heading, ONE fact (the strictest rule), a bar of
//                     value vs limit, an optional receipt line, then "Details" for everything else.
// Always dark: jup.ag and the demo page are both dark.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { APP_NAME } from "@tilt/core/name";
import type { FactId, Outcome, VerdictKind } from "@tilt/core";
import { TOAST_MS } from "../lib/config";
import { PASS_TTL_MS } from "../lib/pass";
import { splitStrictest } from "../lib/strictest";
import { REASON_HINT, reasonIssue } from "../lib/reason-quality";
import { Mark, Wordmark } from "./brand";
import { Button, Chevron, Collapse, CloseButton, TONE, VERDICT } from "./kit";

/** Hackathon rule: every screen that shows market data carries this exact text. */
export const COINGECKO_CREDIT = "Data by Coingecko API";

/** Shown on jup.ag when the extension was reloaded under an open tab (lib/stale.ts). */
export const REFRESH_TEXT = `${APP_NAME} was updated. Refresh this page.`;
export const REFRESH_TOAST_MS = 10_000;

/**
 * Where the cards are shown. On jup.ag (the default) they talk about Jupiter; on the demo page
 * nothing goes to a wallet, so the Jupiter lines are replaced.
 */
export const CardPlace = createContext<"jup" | "demo">("jup");

/** The one name and colour per outcome, used by the cards, the demo badges and results. */
/** (Built from the design system's tones, kit/tone.ts.) */
export const OUTCOME: Record<VerdictKind, { label: string; text: string; dot: string; ring: string; badge: string }> = Object.fromEntries(
  (Object.keys(VERDICT) as VerdictKind[]).map((k) => {
    const t = TONE[VERDICT[k].tone];
    return [k, { label: VERDICT[k].label, text: t.text, dot: t.dot, ring: t.ring, badge: t.pill }];
  }),
) as Record<VerdictKind, { label: string; text: string; dot: string; ring: string; badge: string }>;

/** The friendly line for exits and tighter stops: a small note, never a card. */
export const EXIT_NOTE = `${APP_NAME} never stops an exit or a tighter stop.`;

/** How long Proceed unlocks a trade, in words ("60 seconds"). From the pass rules, never typed twice. */
export const UNLOCK_SECONDS = `${Math.round(PASS_TTL_MS / 1000)} seconds`;
export const PROCEED_LABEL = "Proceed with this trade";

/** One rule that fired, ready to show. */
export interface FiredView {
  ruleId: string;
  /** The rule read back as a sentence: "Stop me if I move my stop further away." */
  rule: string;
  traderWords: string;
  /** The checker's reason in numbers. */
  reason: string;
  /** What the rule does (remind / pause / block). Decides which rule leads when several fired. */
  strength?: Outcome;
  /** The short heading for a toast: "Leverage above your 2x limit". */
  title?: string;
  /** The one fact line on a modal: "Leverage 4x · your limit 2x". */
  fact?: string;
  /** The trade's number against the rule's own limit. Missing = no bar. */
  meter?: { fact: FactId; value: number; limit: number; over: boolean; valueText: string; limitText: string };
  /** The rule uses market data from CoinGecko, so the card carries the credit. */
  market?: boolean;
}

/** `receipt`: one line from the trader's own record (lib/fired.ts cardReceipt). Display only. */
export type CardSpec =
  /** `note`: rules this trade couldn't be checked against (lib/unchecked.ts), shown under the reminder. */
  | { kind: "remind"; items: FiredView[]; receipt?: string; note?: string }
  | { kind: "pause"; items: FiredView[]; receipt?: string; recentReasons?: string[]; onProceed: (reason: string) => void; onCancel: () => void }
  | { kind: "block"; items: FiredView[]; receipt?: string }
  /** A short line in the corner. `tone: "ok"` for good news (exits, unlocked, allowed). `ms` = how long it stays. */
  | { kind: "toast"; text: string; tone?: "ok" | "info"; ms?: number };

/** Characters the trader must write before Proceed unlocks. */
export const PROCEED_REASON_CHARS = 120;
/** Seconds the Paused card must be open before Proceed unlocks, on top of the reason. */
export const PROCEED_WAIT_SECONDS = 10;

/** Which shape a card takes: only Paused and Blocked take over the screen. */
export const isModal = (k: CardSpec["kind"]) => k === "pause" || k === "block";

export function Card({ spec, onClose }: { spec: CardSpec; onClose: () => void }) {
  switch (spec.kind) {
    case "remind":
      return <Remind spec={spec} onClose={onClose} />;
    case "pause":
      return <Paused spec={spec} onClose={onClose} />;
    case "block":
      return <Blocked items={spec.items} receipt={spec.receipt} onClose={onClose} />;
    case "toast":
      return <Toast text={spec.text} tone={spec.tone} ms={spec.ms} onClose={onClose} />;
  }
}

/** The receipt: counts from the trader's record. Built by code, never AI. */
function Receipt({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p data-testid="receipt" className="mt-4 text-xs text-faint">
      {text}
    </p>
  );
}

/** Value against limit: a thin bar, the limit marked with a tick. Hidden when either number is missing. */
function Meter({ meter, tone }: { meter?: FiredView["meter"]; tone: "pause" | "block" }) {
  if (!meter || !(meter.value >= 0) || !(meter.limit > 0)) return null;
  const scale = Math.max(meter.value, meter.limit) * 1.15;
  const pct = (n: number) => `${Math.min(100, (n / scale) * 100)}%`;
  return (
    <div data-testid="meter" role="img" aria-label={`${meter.valueText} against your limit of ${meter.limitText}`} className="relative mt-4 h-1.5 w-full rounded-full bg-sunken">
      <div className={`h-full rounded-full ${TONE[tone].dot}`} style={{ width: pct(meter.value) }} />
      <div className="absolute -top-1 h-3.5 w-0.5 rounded-full bg-ink" style={{ left: pct(meter.limit) }} />
    </div>
  );
}

/** Every rule that fired, in full: the rule in words, the trader's own words, the numbers. */
function RuleList({ items }: { items: FiredView[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((f) => (
        <li key={f.ruleId}>
          <p className="font-semibold text-ink">{f.rule}</p>
          {f.traderWords && <p className="mt-0.5 italic text-muted">“{f.traderWords}”</p>}
          <p className="mt-0.5 text-muted">
            <span className="text-faint">Now: </span>
            {f.reason}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** One line of small print: the Jupiter footnote (jup.ag) or the demo note, then the CoinGecko credit if a market fact is involved. */
function Footnote({ market, children }: { market: boolean; children?: ReactNode }) {
  return (
    <div className="mt-5 flex flex-col gap-0.5 text-[11px] leading-snug text-faint">
      {children}
      {market && <p>{COINGECKO_CREDIT}</p>}
    </div>
  );
}

function PlaceLine() {
  const place = useContext(CardPlace);
  return <p>{place === "demo" ? "Demo: nothing is signed or sent." : `Jupiter will show 'request rejected'. That was ${APP_NAME}.`}</p>;
}

/** Escape is a cancel. Listens on the window (capture) so it works wherever the focus is, even when the page has it. */
function useEscape(onEscape: () => void) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      latest.current();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
}

const ICON: Record<"pause" | "block", ReactNode> = {
  pause: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M10 9v6M14 9v6" />
    </>
  ),
  block: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M5.6 5.6l12.8 12.8" />
    </>
  ),
};

/**
 * The centred card for Paused and Blocked, over a soft dim. The strictest rule leads; the rest
 * wait under "+N more rules" / "Details" (closed). `children` = the part that differs (reason box, buttons).
 */
function Modal({ kind, items, receipt, onEscape, children }: { kind: "pause" | "block"; items: FiredView[]; receipt?: string; onEscape: () => void; children: ReactNode }) {
  const { lead, others } = splitStrictest(items);
  const [open, setOpen] = useState(false);
  useEscape(onEscape);
  const o = OUTCOME[kind];
  if (!lead) return null;
  return (
    <div className="tilt-fade-fast fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[3px]">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={`${APP_NAME}: ${o.label}`}
        className={`tilt-dark tilt-pop max-h-[calc(100vh-2rem)] w-[400px] max-w-full overflow-y-auto rounded-2xl border border-line bg-surface p-6 font-sans text-body text-muted shadow-2xl shadow-black/60 ring-1 ${o.ring}`}
      >
        <div className="flex items-center gap-3">
          <svg viewBox="0 0 24 24" aria-hidden="true" className={`size-9 shrink-0 fill-none stroke-2 [stroke-linecap:round] ${TONE[kind].stroke}`}>
            {ICON[kind]}
          </svg>
          <div>
            <h2 className={`text-3xl font-semibold leading-none tracking-tight ${o.text}`}>{o.label}</h2>
            {kind === "pause" && <p className="mt-1.5 text-sm text-muted">Take a breath.</p>}
          </div>
        </div>

        <p data-testid="fact" className="mt-5 text-base font-medium text-ink">
          {lead.fact ?? lead.reason}
        </p>
        <Meter meter={lead.meter} tone={kind} />
        <Receipt text={receipt} />

        <div className="mt-4 flex items-center justify-between gap-3 text-xs">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 rounded text-muted hover:text-ink">
            Details
            <Chevron open={open} />
          </button>
          {others.length > 0 && (
            <button type="button" onClick={() => setOpen(true)} className="rounded text-muted hover:text-ink">
              +{others.length} more {others.length === 1 ? "rule" : "rules"}
            </button>
          )}
        </div>
        <Collapse open={open}>
          <div className="pt-3">
            <RuleList items={[lead, ...others]} />
          </div>
        </Collapse>

        {children}
        <Footnote market={items.some((i) => i.market)}>
          <PlaceLine />
        </Footnote>
      </div>
    </div>
  );
}

function Paused({ spec, onClose }: { spec: Extract<CardSpec, { kind: "pause" }>; onClose: () => void }) {
  const place = useContext(CardPlace);
  const [reason, setReason] = useState("");
  const [wait, setWait] = useState(PROCEED_WAIT_SECONDS);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  const length = reason.trim().length;
  const long = length >= PROCEED_REASON_CHARS;
  // Checked only once the length is there, so the hint doesn't nag while they're still typing.
  const issue = long ? reasonIssue(reason, spec.recentReasons) : undefined;
  const ready = long && !issue && wait <= 0;
  const status = !long
    ? `${length} / ${PROCEED_REASON_CHARS} characters to unlock`
    : issue
      ? REASON_HINT[issue]
      : wait > 0
        ? `Thanks. Proceed unlocks in ${wait} s.`
        : "Thanks. You can proceed.";
  const cancel = () => {
    spec.onCancel();
    onClose();
  };
  return (
    <Modal kind="pause" items={spec.items} receipt={spec.receipt} onEscape={cancel}>
      <label className="mt-5 block font-semibold text-ink" htmlFor="tilt-reason">
        Why take this trade anyway?
      </label>
      <textarea
        id="tilt-reason"
        rows={3}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        aria-describedby="tilt-reason-count"
        className="mt-1.5 w-full resize-none rounded-lg border border-line-strong bg-sunken p-2 text-ink placeholder:text-faint focus:border-accent-500"
        placeholder="In your own words…"
      />
      <p id="tilt-reason-count" aria-live="polite" className={`mt-1 text-xs tabular-nums ${ready ? TONE.pass.text : issue ? "text-muted" : "text-faint"}`}>
        {status}
      </p>
      {/* "Don't trade" is the filled, focused button: the calm choice should be the obvious one. */}
      <div className="mt-3 flex flex-col gap-2">
        <Button kind="primary" block autoFocus onClick={cancel}>
          Don't trade
        </Button>
        <Button kind="secondary" block disabled={!ready} onClick={() => spec.onProceed(reason.trim())}>
          {PROCEED_LABEL}
          {wait > 0 && <span className="tabular-nums"> ({wait} s)</span>}
        </Button>
      </div>
      <p className="mt-2 text-xs text-faint">
        Proceeding unlocks this trade for {UNLOCK_SECONDS}. {place === "demo" ? "Then run it again." : "Then click again on Jupiter."}
      </p>
    </Modal>
  );
}

function Blocked({ items, receipt, onClose }: { items: FiredView[]; receipt?: string; onClose: () => void }) {
  return (
    <Modal kind="block" items={items} receipt={receipt} onEscape={onClose}>
      <Button kind="primary" block autoFocus onClick={onClose} className="mt-5">
        OK
      </Button>
    </Modal>
  );
}

/** A reminder never stops the trade: a small toast in the top-right corner that fades on its own. */
function Remind({ spec, onClose }: { spec: Extract<CardSpec, { kind: "remind" }>; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(t);
  }, [onClose]);
  const { lead, others } = splitStrictest(spec.items);
  if (!lead) return null;
  const market = spec.items.some((i) => i.market);
  return (
    <div
      role="status"
      aria-label={`${APP_NAME}: ${OUTCOME.remind.label}`}
      className="tilt-dark tilt-pop fixed right-4 top-4 z-[2147483647] flex w-[320px] max-w-[calc(100vw-2rem)] items-start gap-3 rounded-xl border border-line bg-surface p-3 font-sans text-body text-muted shadow-xl shadow-black/50"
    >
      <Mark className="mt-0.5 size-5" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold leading-snug text-ink">{lead.title ?? lead.reason}</p>
        {lead.meter && <p className="mt-0.5 text-xs">This trade: {lead.meter.valueText}</p>}
        {others.length > 0 && <p className="mt-0.5 text-xs text-faint">+{others.length} more {others.length === 1 ? "rule" : "rules"}</p>}
        {spec.note && <p className="mt-1 text-xs text-faint">{spec.note}</p>}
        {market && <p className="mt-1 text-[11px] text-faint">{COINGECKO_CREDIT}</p>}
      </div>
      <CloseButton onClick={onClose} />
    </div>
  );
}

/** A short line in the bottom-right corner that closes itself. */
function Toast({ text, tone = "info", ms = TOAST_MS, onClose }: { text: string; tone?: "ok" | "info"; ms?: number; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, ms);
    return () => clearTimeout(t);
  }, [onClose, ms]);
  return (
    <div
      role="status"
      onClick={onClose}
      className="tilt-dark tilt-pop fixed bottom-4 right-4 z-[2147483647] flex max-w-[min(380px,calc(100vw-2rem))] cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-surface px-4 py-3 font-sans text-body text-ink shadow-2xl shadow-black/60"
    >
      <span aria-hidden="true" className={`mt-0.5 ${tone === "ok" ? TONE.pass.text : "text-faint"}`}>
        {tone === "ok" ? "✓" : "●"}
      </span>
      <span>{text}</span>
    </div>
  );
}
