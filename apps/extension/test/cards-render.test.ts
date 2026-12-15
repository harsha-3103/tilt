// @vitest-environment happy-dom
// The cards as the trader sees them: a toast for a reminder, a centred modal for Paused / Blocked,
// the strictest rule leading, "+N more rules", the Proceed wording, and no "pass" jargon.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_NAME } from "@tilt/core/name";
import { Card, CardPlace, COINGECKO_CREDIT, EXIT_NOTE, PROCEED_LABEL, PROCEED_REASON_CHARS, PROCEED_WAIT_SECONDS, REFRESH_TEXT, REFRESH_TOAST_MS, isModal, type CardSpec, type FiredView } from "../ui/cards";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEM: FiredView = {
  ruleId: "cooldown",
  rule: "Pause me if I open a trade within 15 minutes of a loss.",
  details: "You asked for 15 minutes after a loss. Your last loss was 5 minutes ago.",
  reason: "your last loss closed 5 minutes ago",
  strength: "pause",
  title: "Time since last losing close below your 15 min limit",
  fact: "Time since last losing close 5 min · your limit 15 min",
  meter: { fact: "cooldown_min", value: 5, limit: 15, over: false, valueText: "5 min", limitText: "15 min" },
};
const LEVERAGE: FiredView = {
  ruleId: "lev",
  rule: "Remind me if my leverage goes above 2x.",
  details: "You asked Tilt to remind you about trades above 2x leverage. This one is 4x.",
  reason: "leverage for this trade is 4x",
  strength: "remind",
  title: "Leverage above your 2x limit",
  fact: "Leverage 4x · your limit 2x",
  meter: { fact: "leverage", value: 4, limit: 2, over: true, valueText: "4x", limitText: "2x" },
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
// startsWith: the Proceed button carries its countdown ("Proceed with this trade (7 s)").
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label))!;
function type(el: HTMLTextAreaElement, value: string) {
  // React listens for the native setter + an input event.
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const pause = (items = [ITEM], extra: Partial<Extract<CardSpec, { kind: "pause" }>> = {}): CardSpec => ({ kind: "pause", items, onProceed: () => {}, onCancel: () => {}, ...extra });
const press = (key: string) => act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

describe("toast vs modal, by strength", () => {
  it("a reminder is a small toast: no dialog, no backdrop, top-right, the trade continues", () => {
    render({ kind: "remind", items: [LEVERAGE] });
    expect(host.querySelector("[role=alertdialog]")).toBeNull();
    expect(host.querySelector(".inset-0")).toBeNull();
    expect(host.querySelector("[role=status]")?.className).toContain("right-4");
    expect(host.querySelector("[role=status]")?.className).toContain("top-4");
    expect(host.textContent).toContain("Leverage above your 2x limit");
    expect(host.textContent).toContain("This trade: 4x");
  });

  it("a reminder hides itself after about 6 s, and × closes it at once", () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      render({ kind: "remind", items: [LEVERAGE] }, "jup", onClose);
      act(() => void vi.advanceTimersByTime(5_000));
      expect(onClose).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(1_500));
      expect(onClose).toHaveBeenCalledTimes(1);
      const onClose2 = vi.fn();
      render({ kind: "remind", items: [LEVERAGE] }, "jup", onClose2);
      act(() => host.querySelector<HTMLButtonElement>("button[aria-label=Close]")!.click());
      expect(onClose2).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Paused and Blocked are centred modals over a dim backdrop; only they take over", () => {
    for (const spec of [pause(), { kind: "block", items: [ITEM] } as CardSpec]) {
      render(spec);
      expect(host.querySelector("[role=alertdialog]")).toBeTruthy();
      const backdrop = host.querySelector(".inset-0")!;
      expect(backdrop.className).toContain("items-center");
      expect(backdrop.className).toContain("justify-center");
      expect(backdrop.className).toContain("backdrop-blur");
      expect(backdrop.className).not.toContain("bg-black/90");
    }
    expect(["remind", "toast"].some((k) => isModal(k as CardSpec["kind"]))).toBe(false);
    expect(isModal("pause") && isModal("block")).toBe(true);
  });
});

describe("Paused modal", () => {
  it("says Paused (amber) with 'Take a breath.', the one fact, the bar, the receipt, then the reason box and buttons", () => {
    const text = render(pause([ITEM], { receipt: RECEIPT }));
    const order = ["Paused", "Take a breath.", ITEM.fact!, RECEIPT, "Details", "Why take this trade anyway?", "Don't trade", PROCEED_LABEL];
    const at = order.map((x) => text.indexOf(x));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(host.querySelector("h2")?.className).toContain("text-amber");
    expect(host.querySelector("[data-testid=meter]")).toBeTruthy();
  });

  it("no receipt line when there's no finding; no bar when value or limit is missing", () => {
    render(pause([{ ...ITEM, meter: undefined }]));
    expect(host.querySelector("[data-testid=receipt]")).toBeNull();
    expect(host.querySelector("[data-testid=meter]")).toBeNull();
    expect(host.textContent).toContain(ITEM.fact!);
  });

  // A real reason: 60+ characters, many different words (this one is longer than needed).
  const GOOD = "I planned this entry last night, the level held twice and my stop sits under the range low, so the size is half my usual on purpose.";

  it("'Proceed with this trade' unlocks after a real reason AND 10 seconds, with a visible countdown", () => {
    vi.useFakeTimers();
    try {
      const onProceed = vi.fn();
      render(pause([ITEM], { onProceed }));
      expect(button(PROCEED_LABEL).disabled).toBe(true);
      expect(button(PROCEED_LABEL).textContent).toBe(`${PROCEED_LABEL} (${PROCEED_WAIT_SECONDS} s)`);
      act(() => type(host.querySelector("textarea")!, GOOD));
      expect(GOOD.length).toBeGreaterThanOrEqual(PROCEED_REASON_CHARS);
      for (let i = 0; i < PROCEED_WAIT_SECONDS - 1; i++) act(() => vi.advanceTimersByTime(1000));
      // 9 s: still locked, a good reason doesn't skip the wait.
      expect(button(PROCEED_LABEL).disabled).toBe(true);
      expect(host.textContent).toContain("Proceed unlocks in 1 s");
      act(() => vi.advanceTimersByTime(1000));
      expect(button(PROCEED_LABEL).disabled).toBe(false);
      expect(button(PROCEED_LABEL).textContent).toBe(PROCEED_LABEL);
      act(() => button(PROCEED_LABEL).click());
      expect(onProceed).toHaveBeenCalledWith(GOOD);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a 60-character reason is enough; 59 is not", () => {
    expect(PROCEED_REASON_CHARS).toBe(60);
    vi.useFakeTimers();
    try {
      render(pause([ITEM]));
      for (let i = 0; i < PROCEED_WAIT_SECONDS; i++) act(() => vi.advanceTimersByTime(1000));
      const box = host.querySelector("textarea")!;
      const sixty = "Planned last night: level held twice, stop under the range low.".slice(0, PROCEED_REASON_CHARS);
      act(() => type(box, sixty.slice(0, -1)));
      expect(button(PROCEED_LABEL).disabled).toBe(true);
      act(() => type(box, sixty));
      expect(button(PROCEED_LABEL).disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a weak reason keeps Proceed locked and shows a calm hint, even after the wait", () => {
    vi.useFakeTimers();
    try {
      render(pause([ITEM], { recentReasons: [GOOD] }));
      for (let i = 0; i < PROCEED_WAIT_SECONDS; i++) act(() => vi.advanceTimersByTime(1000));
      const box = host.querySelector("textarea")!;
      act(() => type(box, "x".repeat(PROCEED_REASON_CHARS)));
      expect(button(PROCEED_LABEL).disabled).toBe(true);
      expect(host.textContent).toContain("key held down");
      act(() => type(box, "ok ".repeat(PROCEED_REASON_CHARS / 3 + 1)));
      expect(host.textContent).toContain("a few more of your own words");
      act(() => type(box, GOOD.toUpperCase()));
      expect(host.textContent).toContain("same as a recent reason");
      expect(button(PROCEED_LABEL).disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says how long Proceed unlocks the trade, on jup.ag and on the demo page", () => {
    expect(render(pause())).toContain("Proceeding unlocks this trade for 60 seconds. Then click again on Jupiter.");
    expect(render(pause(), "demo")).toContain("Proceeding unlocks this trade for 60 seconds. Then run it again.");
  });

  it("'Don't trade' is the focused primary button; it cancels and closes", () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();
    render(pause([ITEM], { onCancel }), "jup", onClose);
    expect(button("Don't trade").className).toContain("bg-accent-600");
    act(() => button("Don't trade").click());
    expect(onCancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("Blocked modal", () => {
  it("red 'Blocked', the fact, a bar, the receipt, one primary OK", () => {
    const text = render({ kind: "block", items: [ITEM], receipt: RECEIPT });
    expect(host.querySelector("h2")?.textContent).toBe("Blocked");
    expect(host.querySelector("h2")?.className).toContain("text-red");
    expect(text).toContain(ITEM.fact!);
    expect(text).toContain(RECEIPT);
    expect(text).not.toContain("Take a breath");
    expect(button("OK").className).toContain("bg-accent-600");
    expect(host.querySelectorAll("textarea").length).toBe(0);
  });
});

describe("strictest rule and '+N more rules'", () => {
  const BLOCK_ITEM: FiredView = { ...LEVERAGE, ruleId: "hard", strength: "block", fact: "Leverage 9x · your limit 5x", reason: "leverage is 9x" };
  const SMALL: FiredView = { ...LEVERAGE, ruleId: "small", strength: "pause", fact: "Leverage 2.2x · your limit 2x", meter: { ...LEVERAGE.meter!, value: 2.2 } };

  it("shows only the strictest rule up front; the others wait under '+N more rules'", () => {
    const text = render({ kind: "block", items: [SMALL, ITEM, BLOCK_ITEM] });
    expect(host.querySelector("[data-testid=fact]")?.textContent).toBe("Leverage 9x · your limit 5x");
    expect(text).toContain("+2 more rules");
    expect(host.querySelector(".tilt-collapse")?.getAttribute("data-open")).toBe("false");
  });

  it("'+N more rules' opens Details, which lists each rule's two sentences and nothing else", () => {
    render({ kind: "block", items: [BLOCK_ITEM, ITEM] });
    expect(host.textContent).toContain("+1 more rule");
    expect(host.textContent).not.toContain("+1 more rules");
    act(() => button("+1 more rule").click());
    expect(host.querySelector(".tilt-collapse")?.getAttribute("data-open")).toBe("true");
    const details = host.querySelector(".tilt-collapse")!.textContent!;
    for (const f of [BLOCK_ITEM, ITEM]) expect(details).toContain(f.details);
    // No readback sentence, no quoted words, no "Now:" line.
    for (const f of [BLOCK_ITEM, ITEM]) expect(details).not.toContain(f.rule);
    expect(details).not.toContain("Now:");
    expect(details).not.toContain("“");
    expect(host.querySelectorAll("[data-testid=detail]").length).toBe(2);
  });

  it("a single rule has no '+N more' link, and 'Details' still opens the full rule", () => {
    render({ kind: "block", items: [ITEM] });
    expect(host.textContent).not.toMatch(/more rule/);
    act(() => button("Details").click());
    expect(host.querySelector(".tilt-collapse")?.getAttribute("data-open")).toBe("true");
  });

  it("a reminder toast also shows one rule and counts the rest", () => {
    render({ kind: "remind", items: [LEVERAGE, { ...LEVERAGE, ruleId: "b", title: "Other" }] });
    expect(host.textContent).toContain("+1 more rule");
  });
});

describe("footnotes", () => {
  it("replaces the long Jupiter text with one small footnote", () => {
    const text = render({ kind: "block", items: [ITEM] });
    expect(text).toContain("Jupiter will show 'request rejected'. That was Tilt.".replace("Tilt", APP_NAME));
    expect(text).not.toContain("User rejected the request");
    expect(render({ kind: "block", items: [ITEM] }, "demo")).toContain("Demo: nothing is signed or sent.");
  });

  it("credits CoinGecko only when a market fact is involved", () => {
    expect(render({ kind: "block", items: [ITEM] })).not.toContain(COINGECKO_CREDIT);
    expect(render({ kind: "block", items: [{ ...ITEM, market: true }] })).toContain(COINGECKO_CREDIT);
    expect(render({ kind: "remind", items: [LEVERAGE] })).not.toContain(COINGECKO_CREDIT);
    expect(render({ kind: "remind", items: [{ ...LEVERAGE, market: true }] })).toContain(COINGECKO_CREDIT);
  });
});

describe("the refresh toast", () => {
  it("says the extension was updated, and stays about 10 s", () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      expect(render({ kind: "toast", text: REFRESH_TEXT, ms: REFRESH_TOAST_MS }, "jup", onClose)).toContain(`${APP_NAME} was updated. Refresh this page.`);
      act(() => void vi.advanceTimersByTime(9_000));
      expect(onClose).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(1_500));
      expect(onClose).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("no 'pass' jargon on any card", () => {
  it.each([
    ["pause", pause([ITEM], { receipt: RECEIPT })],
    ["block", { kind: "block", items: [ITEM], receipt: RECEIPT }],
    ["remind", { kind: "remind", items: [ITEM], receipt: RECEIPT }],
    ["exit note", { kind: "toast", text: EXIT_NOTE, tone: "ok" }],
  ] as [string, CardSpec][])("%s", (_n, spec) => {
    for (const place of ["jup", "demo"] as const) expect(render(spec, place)).not.toMatch(/\bpass(es)?\b|one-time/i);
  });

  it("the exit note is a small line, not a card", () => {
    expect(render({ kind: "toast", text: EXIT_NOTE, tone: "ok" })).toContain(`${APP_NAME} never stops an exit`);
    expect(host.querySelector("[role=alertdialog]")).toBeNull();
  });
});

describe("keyboard, motion and contrast", () => {
  it("Escape cancels a Paused card (as 'Don't trade') and closes a Blocked one, wherever the focus is", () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();
    render(pause([ITEM], { onCancel }), "jup", onClose);
    press("Escape");
    expect(onCancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    const onClose2 = vi.fn();
    render({ kind: "block", items: [ITEM] }, "jup", onClose2);
    press("Escape");
    expect(onClose2).toHaveBeenCalled();
  });

  it("Escape does nothing on a reminder toast (the trade already went ahead)", () => {
    const onClose = vi.fn();
    render({ kind: "remind", items: [LEVERAGE] }, "jup", onClose);
    press("Escape");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("every animation class is switched off under reduced motion (theme.css)", () => {
    const css = readFileSync(resolve(process.cwd(), "apps/extension/ui/theme.css"), "utf8");
    const reduced = css.slice(css.indexOf("prefers-reduced-motion: reduce) {\n  .tilt-word"));
    for (const c of [".tilt-pop", ".tilt-fade-fast"]) expect(reduced).toContain(c);
    expect(css).toMatch(/\.tilt-pop \{ animation: tilt-pop 1[5-9]\dms|\.tilt-pop \{ animation: tilt-pop 2[01]\dms/);
  });

  it("the close button is labelled, and the focus ring is never switched off", () => {
    render({ kind: "remind", items: [LEVERAGE] });
    expect(host.querySelector("button[aria-label=Close]")).toBeTruthy();
    expect(host.innerHTML).not.toContain("outline-none");
  });

  it("no low-contrast grey text on the dark card (zinc-500 on zinc-900 is 3.7:1)", () => {
    render(pause([ITEM], { receipt: RECEIPT }));
    expect(host.innerHTML).not.toMatch(/(?<![:\w-])text-zinc-500\b/);
  });
});
