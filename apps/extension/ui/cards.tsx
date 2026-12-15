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

/** Hackathon rule: every screen that shows market data carries this exact text. */
export const COINGECKO_CREDIT = "Data by Coingecko API";

/**
 * Where the cards are shown. On jup.ag (the default) they talk about Jupiter; on the demo page
 * nothing goes to a wallet, so the Jupiter lines are replaced.
 */
export const CardPlace = createContext<"jup" | "demo">("jup");

/** The one name and colour per outcome, used by the cards, the demo badges and results. */
export const OUTCOME: Record<VerdictKind, { label: string; text: string; dot: string; ring: string; badge: string }> = {
  pause: { label: "Paused", text: "text-amber-300", dot: "bg-amber-400", ring: "ring-amber-400/40", badge: "bg-amber-400/15 text-amber-300 ring-amber-400/30" },
  block: { label: "Blocked", text: "text-red-400", dot: "bg-red-500", ring: "ring-red-500/40", badge: "bg-red-500/15 text-red-300 ring-red-500/30" },
  remind: { label: "Reminder", text: "text-sky-300", dot: "bg-sky-400", ring: "ring-sky-400/40", badge: "bg-sky-400/15 text-sky-300 ring-sky-400/30" },
  pass: { label: "Allowed", text: "text-emerald-400", dot: "bg-emerald-400", ring: "ring-emerald-400/40", badge: "bg-emerald-400/15 text-emerald-300 ring-emerald-400/30" },
  unreadable: { label: "Couldn't read this trade", text: "text-zinc-300", dot: "bg-zinc-400", ring: "ring-zinc-500/40", badge: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30" },
};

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
  | { kind: "remind"; at: { x: number; y: number }; items: FiredView[]; receipt?: string }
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
          <p className="font-medium text-zinc-50">{f.rule}</p>
          {f.traderWords && <p className="mt-0.5 text-zinc-400 italic">“{f.traderWords}”</p>}
          <p className="mt-1 text-zinc-300">
            <span className="text-zinc-400">Now: </span>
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
    <p data-testid="receipt" className="mt-3 border-l-2 border-zinc-700 pl-2.5 text-xs text-zinc-400">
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
      className={`fixed z-[2147483647] w-[360px] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-4 font-sans text-[13px] leading-relaxed text-zinc-300 shadow-2xl shadow-black/60 ring-1 ${o.ring} ${className}`}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className={`flex items-center gap-2 text-sm font-semibold ${o.text}`}>
          <span className={`size-2 rounded-full ${o.dot}`} />
          {o.label}
        </span>
        <span className="flex items-center gap-1">
          <Wordmark className="text-xs text-zinc-400" />
          {onClose && (
            <button onClick={onClose} aria-label="Close" className="-mr-1 ml-1 rounded-md px-1.5 text-base leading-none text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200">
              ×
            </button>
          )}
        </span>
      </div>
      {children}
      <p className="mt-3 text-[11px] text-zinc-400">{COINGECKO_CREDIT}</p>
    </div>
  );
}

/** Why the wallet didn't open. We reject with the same error a wallet uses, so jup.ag shows its usual message. */
function PlaceLine() {
  const place = useContext(CardPlace);
  return (
    <p className="mt-3 text-xs text-zinc-400">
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
      <label className="mt-4 block text-zinc-200" htmlFor="tilt-reason">
        Why take this trade anyway?
      </label>
      <textarea
        id="tilt-reason"
        autoFocus
        rows={3}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        aria-describedby="tilt-reason-count"
        className="mt-1.5 w-full resize-none rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500"
        placeholder="In your own words…"
      />
      <p id="tilt-reason-count" className={`mt-1 text-xs tabular-nums ${ready ? "text-emerald-400" : "text-zinc-400"}`}>
        {ready ? "Thanks. You can proceed." : `${length} / ${PROCEED_REASON_CHARS} characters to unlock`}
      </p>
      {/* "Don't trade" is the easy, filled button: the calm choice should be the obvious one. */}
      <div className="mt-3 flex flex-col gap-2">
        <button onClick={cancel} className="flex-1 rounded-lg bg-accent-600 px-3 py-2 font-medium text-white hover:bg-accent-700">
          Don't trade
        </button>
        <button
          disabled={!ready}
          onClick={() => spec.onProceed(reason.trim())}
          className="flex-1 rounded-lg border border-zinc-700 px-3 py-2 font-medium text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {PROCEED_LABEL}
        </button>
      </div>
      <p className="mt-2 text-xs text-zinc-400">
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
      <button autoFocus onClick={onClose} className="mt-4 w-full rounded-lg bg-zinc-800 px-3 py-2 font-medium text-zinc-100 hover:bg-zinc-700">
        OK
      </button>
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
      <p className="mt-3 text-xs text-zinc-400">A reminder only: the trade goes ahead.</p>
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
      className="fixed bottom-4 right-4 z-[2147483647] flex max-w-[min(380px,calc(100vw-2rem))] cursor-pointer items-start gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3 font-sans text-[13px] leading-snug text-zinc-100 shadow-2xl shadow-black/60"
    >
      <span aria-hidden="true" className={`mt-0.5 ${tone === "ok" ? "text-emerald-400" : "text-zinc-400"}`}>
        {tone === "ok" ? "✓" : "●"}
      </span>
      <span>{text}</span>
    </div>
  );
}
