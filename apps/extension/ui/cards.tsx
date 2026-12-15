// The cards the trader sees, on jup.ag and on the demo page (same component).
// Calm and compact: a panel in the corner, never a screen-covering overlay. Each card reads top to
// bottom in the same order: the rule in plain words → "Now: <fact>" → the receipt line → (Paused
// only) the reason box → buttons. Always dark: jup.ag and the demo page are both dark.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { APP_NAME } from "@tilt/core/name";
import type { VerdictKind } from "@tilt/core";
import { TOAST_MS } from "../lib/config";
import { PASS_TTL_MS } from "../lib/pass";
import { Wordmark } from "./brand";
import { Button, CloseButton, TONE, VERDICT } from "./kit";

/** Hackathon rule: every screen that shows market data carries this exact text. */
export const COINGECKO_CREDIT = "Data by Coingecko API";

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
}

/** `receipt`: one line from the trader's own record (lib/fired.ts cardReceipt). Display only. */
export type CardSpec =
  /** `note`: rules this trade couldn't be checked against (lib/unchecked.ts), shown under the reminder. */
  | { kind: "remind"; at: { x: number; y: number }; items: FiredView[]; receipt?: string; note?: string }
  | { kind: "pause"; items: FiredView[]; receipt?: string; onProceed: (reason: string) => void; onCancel: () => void }
  | { kind: "block"; items: FiredView[]; receipt?: string }
  /** A short line in the corner. `tone: "ok"` for good news (exits, unlocked, allowed). */
  | { kind: "toast"; text: string; tone?: "ok" | "info" };

/** Characters the trader must write before Proceed unlocks. */
export const PROCEED_REASON_CHARS = 120;

export function Card({ spec, onClose }: { spec: CardSpec; onClose: () => void }) {
  switch (spec.kind) {
    case "remind":
      return <Remind spec={spec} onClose={onClose} />;
    case "pause":
      return <Paused spec={spec} onClose={onClose} />;
    case "block":
      return <Blocked items={spec.items} receipt={spec.receipt} onClose={onClose} />;
    case "toast":
      return <Toast text={spec.text} tone={spec.tone} onClose={onClose} />;
  }
}

/** The rule in plain words (with the trader's own words, if any), then "Now: <fact>". */
function Rules({ items }: { items: FiredView[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((f) => (
        <li key={f.ruleId}>
          <p className="font-semibold text-ink">{f.rule}</p>
          {f.traderWords && <p className="mt-0.5 text-muted italic">“{f.traderWords}”</p>}
          <p className="mt-1 text-muted">
            <span className="text-faint">Now: </span>
            {f.reason}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The receipt: counts from the trader's record. Built by code, never AI. */
function Receipt({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p data-testid="receipt" className="mt-3 border-l-2 border-line-strong pl-2.5 text-xs text-muted">
      {text}
    </p>
  );
}

/** The card frame: coloured header (Paused / Blocked / Reminder), the wordmark, the body, the footer. */
function Panel({ kind, onClose, className = "", style, children }: { kind: "pause" | "block" | "remind"; onClose?: () => void; className?: string; style?: React.CSSProperties; children: ReactNode }) {
  const o = OUTCOME[kind];
  return (
    <div
      role={kind === "remind" ? "status" : "alertdialog"}
      aria-label={`${APP_NAME}: ${o.label}`}
      style={style}
      // Escape closes it, as with any dialog (the same as "Don't trade" on a Paused card).
      onKeyDown={onClose ? (e) => e.key === "Escape" && onClose() : undefined}
      // Always dark (.tilt-dark): jup.ag and the demo page are dark sites.
      className={`tilt-dark tilt-enter fixed z-[2147483647] w-[360px] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border border-line bg-surface p-4 font-sans text-body text-muted shadow-2xl shadow-black/60 ring-1 ${o.ring} ${className}`}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className={`flex items-center gap-2 text-sm font-semibold ${o.text}`}>
          <span className={`size-2 rounded-full ${o.dot}`} />
          {o.label}
        </span>
        <span className="flex items-center gap-2">
          <Wordmark className="text-xs text-faint" />
          {onClose && <CloseButton onClick={onClose} />}
        </span>
      </div>
      {children}
      <p className="mt-3 text-[11px] text-faint">{COINGECKO_CREDIT}</p>
    </div>
  );
}

/** Why the wallet didn't open. We reject with the same error a wallet uses, so jup.ag shows its usual message. */
function PlaceLine() {
  const place = useContext(CardPlace);
  return (
    <p className="mt-3 text-xs text-faint">
      {place === "demo" ? "Demo: nothing is signed or sent." : `Jupiter will say "User rejected the request". That was ${APP_NAME}, not an error.`}
    </p>
  );
}

/** Pause and Block sit in the top-right corner, clear of the trade form. */
const CORNER = "right-3 top-3 max-h-[calc(100vh-1.5rem)] sm:right-5 sm:top-5";

function Paused({ spec, onClose }: { spec: Extract<CardSpec, { kind: "pause" }>; onClose: () => void }) {
  const place = useContext(CardPlace);
  const [reason, setReason] = useState("");
  const length = reason.trim().length;
  const ready = length >= PROCEED_REASON_CHARS;
  const cancel = () => {
    spec.onCancel();
    onClose();
  };
  return (
    <Panel kind="pause" onClose={cancel} className={CORNER}>
      <Rules items={spec.items} />
      <Receipt text={spec.receipt} />
      <label className="mt-4 block font-semibold text-ink" htmlFor="tilt-reason">
        Why take this trade anyway?
      </label>
      <textarea
        id="tilt-reason"
        autoFocus
        rows={3}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        aria-describedby="tilt-reason-count"
        className="mt-1.5 w-full resize-none rounded-lg border border-line-strong bg-sunken p-2 text-ink placeholder:text-faint focus:border-accent-500"
        placeholder="In your own words…"
      />
      <p id="tilt-reason-count" className={`mt-1 text-xs tabular-nums ${ready ? TONE.pass.text : "text-faint"}`}>
        {ready ? "Thanks. You can proceed." : `${length} / ${PROCEED_REASON_CHARS} characters to unlock`}
      </p>
      {/* "Don't trade" is the easy, filled button: the calm choice should be the obvious one. */}
      <div className="mt-3 flex flex-col gap-2">
        <Button kind="primary" block onClick={cancel}>
          Don't trade
        </Button>
        <Button kind="secondary" block disabled={!ready} onClick={() => spec.onProceed(reason.trim())}>
          {PROCEED_LABEL}
        </Button>
      </div>
      <p className="mt-2 text-xs text-faint">
        Proceeding unlocks this trade for {UNLOCK_SECONDS}. {place === "demo" ? "Then run it again." : "Then click again on Jupiter."}
      </p>
      <PlaceLine />
    </Panel>
  );
}

function Blocked({ items, receipt, onClose }: { items: FiredView[]; receipt?: string; onClose: () => void }) {
  return (
    <Panel kind="block" onClose={onClose} className={CORNER}>
      <Rules items={items} />
      <Receipt text={receipt} />
      <Button kind="secondary" block autoFocus onClick={onClose} className="mt-4">
        OK
      </Button>
      <PlaceLine />
    </Panel>
  );
}

/** Closes on any click anywhere. Added a tick later so the click that caused it doesn't close it. */
function useCloseOnAnyClick(onClose: () => void) {
  useEffect(() => {
    const t = setTimeout(() => window.addEventListener("pointerdown", onClose, { capture: true, once: true }), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", onClose, { capture: true });
    };
  }, [onClose]);
}

/** A reminder never stops the trade: a small card near the click, gone on the next click. */
function Remind({ spec, onClose }: { spec: Extract<CardSpec, { kind: "remind" }>; onClose: () => void }) {
  useCloseOnAnyClick(onClose);
  // Near the click, kept inside the window.
  const width = Math.min(360, window.innerWidth - 24);
  const left = Math.max(12, Math.min(spec.at.x - width / 2, window.innerWidth - width - 12));
  const h = spec.receipt ? 240 : 180; // rough card height; a receipt adds a few lines
  const top = spec.at.y + 16 + h > window.innerHeight ? Math.max(12, spec.at.y - h - 16) : spec.at.y + 16;
  return (
    <Panel kind="remind" style={{ left, top }}>
      <Rules items={spec.items} />
      <Receipt text={spec.receipt} />
      {spec.note && <p className="mt-3 text-xs text-muted">{spec.note}</p>}
      <p className="mt-3 text-xs text-faint">A reminder only: the trade goes ahead.</p>
    </Panel>
  );
}

/** A short line in the bottom-right corner that closes itself. */
function Toast({ text, tone = "info", onClose }: { text: string; tone?: "ok" | "info"; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(t);
  }, [onClose]);
  return (
    <div
      role="status"
      onClick={onClose}
      className="tilt-dark tilt-enter fixed bottom-4 right-4 z-[2147483647] flex max-w-[min(380px,calc(100vw-2rem))] cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-surface px-4 py-3 font-sans text-body text-ink shadow-2xl shadow-black/60"
    >
      <span aria-hidden="true" className={`mt-0.5 ${tone === "ok" ? TONE.pass.text : "text-faint"}`}>
        {tone === "ok" ? "✓" : "●"}
      </span>
      <span>{text}</span>
    </div>
  );
}
