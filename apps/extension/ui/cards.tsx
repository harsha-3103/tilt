// The cards the trader sees. Plain styling for now; polish comes later.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { APP_NAME } from "@tilt/core/name";
import { TOAST_MS } from "../lib/config";

/** Hackathon rule: every screen that shows market data carries this exact text. */
export const COINGECKO_CREDIT = "Data by Coingecko API";

/**
 * Where the cards are shown. On jup.ag (the default) they talk about Jupiter; on the demo page
 * nothing goes to a wallet, so the Jupiter lines are replaced.
 */
export const CardPlace = createContext<"jup" | "demo">("jup");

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
  | { kind: "toast"; text: string };

/** Characters the trader must write before Proceed unlocks. */
export const PROCEED_REASON_CHARS = 120;

export function Card({ spec, onClose }: { spec: CardSpec; onClose: () => void }) {
  switch (spec.kind) {
    case "remind":
      return <Remind spec={spec} onClose={onClose} />;
    case "pause":
      return <SlowDown spec={spec} onClose={onClose} />;
    case "block":
      return <Blocked items={spec.items} receipt={spec.receipt} onClose={onClose} />;
    case "toast":
      return <Toast text={spec.text} onClose={onClose} />;
  }
}

function Rules({ items }: { items: FiredView[] }) {
  return (
    <div className="flex flex-col gap-3">
      {items.map((f) => (
        <div key={f.ruleId} className="rounded-lg bg-zinc-800 p-3">
          <div className="font-medium text-zinc-100">{f.rule}</div>
          {f.traderWords && <div className="mt-1 italic text-zinc-300">“{f.traderWords}”</div>}
          <div className="mt-1 text-zinc-400">Now: {f.reason}</div>
        </div>
      ))}
    </div>
  );
}

/** The receipt: counts from the trader's record, the record panel's label, "not proof". Built by code, never AI. */
function Receipt({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <div data-testid="receipt" className="mt-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300">
      {text}
    </div>
  );
}

/** The rules' numbers can come from CoinGecko market data: credit it on every card that shows them. */
function Credit() {
  return <div className="mt-1 text-[11px] text-zinc-500">{COINGECKO_CREDIT}</div>;
}

function Modal({ title, tone, children }: { title: string; tone: "amber" | "red"; children: ReactNode }) {
  const place = useContext(CardPlace);
  return (
    <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/60 p-4">
      <div className="w-[420px] max-w-full rounded-xl bg-zinc-900 p-5 text-sm leading-relaxed text-zinc-200 shadow-2xl">
        <div className={`mb-3 text-base font-semibold ${tone === "red" ? "text-red-400" : "text-amber-300"}`}>
          {APP_NAME} · {title}
        </div>
        {children}
        {/* We reject with the same error a wallet uses, so jup.ag shows its usual message. */}
        <div className="mt-3 text-xs text-zinc-500">
          {place === "demo" ? "Demo: nothing is signed or sent." : `Jupiter will show 'User rejected the request'. That was ${APP_NAME}, not an error.`}
        </div>
        <Credit />
      </div>
    </div>
  );
}

function SlowDown({ spec, onClose }: { spec: Extract<CardSpec, { kind: "pause" }>; onClose: () => void }) {
  const place = useContext(CardPlace);
  const [reason, setReason] = useState("");
  const length = reason.trim().length;
  const ready = length >= PROCEED_REASON_CHARS;
  return (
    <Modal title="Slow down" tone="amber">
      <Rules items={spec.items} />
      <Receipt text={spec.receipt} />
      <label className="mt-4 block text-zinc-300">Why are you taking this trade anyway?</label>
      <textarea
        autoFocus
        rows={4}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="mt-1 w-full resize-none rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-zinc-100 outline-none focus:border-zinc-500"
      />
      <div className={`mt-1 text-xs ${ready ? "text-emerald-400" : "text-zinc-500"}`}>
        {length} / {PROCEED_REASON_CHARS} characters
      </div>
      <div className="mt-4 flex gap-2">
        <button
          onClick={() => {
            spec.onCancel();
            onClose();
          }}
          className="flex-1 rounded-lg bg-zinc-700 px-3 py-2 font-medium text-zinc-100 hover:bg-zinc-600"
        >
          Don't trade
        </button>
        <button
          disabled={!ready}
          onClick={() => spec.onProceed(reason.trim())}
          className="flex-1 rounded-lg bg-amber-300 px-3 py-2 font-medium text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Proceed
        </button>
      </div>
      <div className="mt-2 text-xs text-zinc-500">
        {place === "demo" ? "Proceed gives you a one-time pass. Then run the trade again." : "Proceed gives you a one-time pass. Then click the button on Jupiter again."}
      </div>
    </Modal>
  );
}

function Blocked({ items, receipt, onClose }: { items: FiredView[]; receipt?: string; onClose: () => void }) {
  return (
    <Modal title="Blocked" tone="red">
      <Rules items={items} />
      <Receipt text={receipt} />
      <button onClick={onClose} className="mt-4 w-full rounded-lg bg-zinc-700 px-3 py-2 font-medium text-zinc-100 hover:bg-zinc-600">
        Close
      </button>
    </Modal>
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

function Remind({ spec, onClose }: { spec: Extract<CardSpec, { kind: "remind" }>; onClose: () => void }) {
  useCloseOnAnyClick(onClose);
  // Near the click, kept inside the window.
  const left = Math.max(8, Math.min(spec.at.x - 160, window.innerWidth - 340));
  const h = spec.receipt ? 280 : 200; // rough card height; a receipt adds a few lines
  const top = spec.at.y + 16 + h > window.innerHeight ? Math.max(8, spec.at.y - h - 16) : spec.at.y + 16;
  return (
    <div
      style={{ left, top }}
      className="fixed z-[2147483647] w-[320px] rounded-xl bg-zinc-900 p-3 text-sm leading-relaxed text-zinc-200 shadow-2xl ring-1 ring-sky-400/40"
    >
      <div className="mb-2 font-semibold text-sky-300">{APP_NAME} · Reminder</div>
      <Rules items={spec.items} />
      <Receipt text={spec.receipt} />
      <Credit />
    </div>
  );
}

function Toast({ text, onClose }: { text: string; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(t);
  }, [onClose]);
  return (
    <div
      onClick={onClose}
      className="fixed bottom-5 right-5 z-[2147483647] max-w-[360px] cursor-pointer rounded-lg bg-zinc-900 px-4 py-3 text-sm text-zinc-200 shadow-2xl"
    >
      {text}
    </div>
  );
}
