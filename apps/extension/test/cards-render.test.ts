// @vitest-environment happy-dom
// The cards as the trader sees them: header names (Paused / Blocked / Reminder), the reading order
// (rule → Now → receipt → reason box → buttons), the Proceed wording, and no "pass" jargon.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_NAME } from "@tilt/core/name";
import { Card, CardPlace, EXIT_NOTE, PROCEED_LABEL, PROCEED_REASON_CHARS, type CardSpec, type FiredView } from "../ui/cards";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEM: FiredView = {
  ruleId: "cooldown",
  rule: "Pause me if I open a trade within 15 minutes of a loss.",
  traderWords: "I revenge trade after losses",
  reason: "your last loss closed 5 minutes ago",
};
const RECEIPT = "Your record: 13 of 17 quick re-entries ended in a severe loss. An observation, not proof.";

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(spec: CardSpec, place: "jup" | "demo" = "jup", onClose = () => {}) {
  act(() => root.render(createElement(CardPlace.Provider, { value: place }, createElement(Card, { spec, onClose }))));
  return host.textContent ?? "";
}
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
function type(el: HTMLTextAreaElement, value: string) {
  // React listens for the native setter + an input event.
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Paused card", () => {
  it("reads in order: header, rule, Now, receipt, reason box, buttons", () => {
    const text = render({ kind: "pause", items: [ITEM], receipt: RECEIPT, onProceed: () => {}, onCancel: () => {} });
    const order = ["Paused", ITEM.rule, `Now: ${ITEM.reason}`, RECEIPT, "Why take this trade anyway?", "Don't trade", PROCEED_LABEL];
    const at = order.map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("'Proceed with this trade' unlocks after the reason, and hands the reason over", () => {
    const onProceed = vi.fn();
    render({ kind: "pause", items: [ITEM], onProceed, onCancel: () => {} });
    expect(button(PROCEED_LABEL).disabled).toBe(true);
    act(() => type(host.querySelector("textarea")!, "x".repeat(PROCEED_REASON_CHARS)));
    expect(button(PROCEED_LABEL).disabled).toBe(false);
    act(() => button(PROCEED_LABEL).click());
    expect(onProceed).toHaveBeenCalledWith("x".repeat(PROCEED_REASON_CHARS));
  });

  it("says how long Proceed unlocks the trade, on jup.ag and on the demo page", () => {
    expect(render({ kind: "pause", items: [ITEM], onProceed: () => {}, onCancel: () => {} })).toContain("Proceeding unlocks this trade for 60 seconds. Then click again on Jupiter.");
    expect(render({ kind: "pause", items: [ITEM], onProceed: () => {}, onCancel: () => {} }, "demo")).toContain("Proceeding unlocks this trade for 60 seconds. Then run it again.");
  });

  it("'Don't trade' cancels and closes", () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();
    render({ kind: "pause", items: [ITEM], onProceed: () => {}, onCancel }, "jup", onClose);
    act(() => button("Don't trade").click());
    expect(onCancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("is a corner panel, not a screen-covering overlay", () => {
    render({ kind: "pause", items: [ITEM], onProceed: () => {}, onCancel: () => {} });
    expect(host.querySelector(".inset-0")).toBeNull();
    expect(host.querySelector("[role=alertdialog]")?.className).toContain("w-[360px]");
  });
});

describe("Blocked and Reminder cards", () => {
  it("Blocked: red header, rule, Now, receipt, OK", () => {
    const text = render({ kind: "block", items: [ITEM], receipt: RECEIPT });
    expect(text.startsWith("Blocked")).toBe(true);
    expect(text).toContain(`Now: ${ITEM.reason}`);
    expect(text).toContain(RECEIPT);
    expect(button("OK")).toBeTruthy();
    expect(host.querySelector(".dark\\:text-red-400")?.textContent).toBe("Blocked");
  });

  it("Reminder: sky header, and says the trade goes ahead", () => {
    const text = render({ kind: "remind", at: { x: 100, y: 100 }, items: [ITEM] });
    expect(text.startsWith("Reminder")).toBe(true);
    expect(text).toContain("A reminder only: the trade goes ahead.");
  });

  it("every card credits CoinGecko", () => {
    for (const spec of [{ kind: "block", items: [ITEM] }, { kind: "remind", at: { x: 0, y: 0 }, items: [ITEM] }] as CardSpec[]) expect(render(spec)).toContain("Data by Coingecko API");
  });
});

describe("no 'pass' jargon on any card", () => {
  it.each([
    ["pause", { kind: "pause", items: [ITEM], receipt: RECEIPT, onProceed: () => {}, onCancel: () => {} }],
    ["block", { kind: "block", items: [ITEM], receipt: RECEIPT }],
    ["remind", { kind: "remind", at: { x: 0, y: 0 }, items: [ITEM], receipt: RECEIPT }],
    ["exit note", { kind: "toast", text: EXIT_NOTE, tone: "ok" }],
  ] as [string, CardSpec][])("%s", (_n, spec) => {
    for (const place of ["jup", "demo"] as const) expect(render(spec, place)).not.toMatch(/\bpass(es)?\b|one-time/i);
  });

  it("the exit note is a small line, not a card", () => {
    expect(render({ kind: "toast", text: EXIT_NOTE, tone: "ok" })).toContain(`${APP_NAME} never stops an exit`);
    expect(host.querySelector("[role=alertdialog]")).toBeNull();
  });
});

describe("keyboard and contrast", () => {
  it("Escape closes a Paused card (as 'Don't trade') and a Blocked card", () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();
    render({ kind: "pause", items: [ITEM], onProceed: () => {}, onCancel }, "jup", onClose);
    act(() => host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onCancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    const onClose2 = vi.fn();
    render({ kind: "block", items: [ITEM] }, "jup", onClose2);
    act(() => button("OK").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose2).toHaveBeenCalled();
  });

  it("the close button is labelled, and the focus ring is never switched off", () => {
    render({ kind: "pause", items: [ITEM], onProceed: () => {}, onCancel: () => {} });
    expect(host.querySelector("button[aria-label=Close]")).toBeTruthy();
    expect(host.innerHTML).not.toContain("outline-none");
  });

  it("no low-contrast grey text on the dark card (zinc-500 on zinc-900 is 3.7:1)", () => {
    render({ kind: "pause", items: [ITEM], receipt: RECEIPT, onProceed: () => {}, onCancel: () => {} });
    expect(host.innerHTML).not.toMatch(/(?<![:\w-])text-zinc-500\b/);
  });
});
