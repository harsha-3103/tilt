// @vitest-environment happy-dom
// The coach's rule card when the rule is redundant: amber REDUNDANT pill, one reason line (written by code),
// muted title, Skip leads. Changing the strength re-checks it live: not redundant -> "New rule", Confirm leads.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachCard } from "@tilt/core/coach-types";

const { CoachChat } = await import("../ui/coach/CoachChat");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Remind is covered by an active "block above 5x" (rule #2); Pause and Block are not (a ladder step above it).
const CARD: CoachCard = {
  id: "c1",
  kind: "new",
  rule: { when: ["open"], if: [{ fact: "leverage", op: ">", value: 6 }], then: "remind", traderWords: "" },
  options: ["remind", "pause"],
  selected: "remind",
  ceiling: "pause",
  capped: false,
  readbacks: { remind: "Remind me if leverage is above 6x.", pause: "Make me pause if leverage is above 6x." },
  why: "",
  coveredBy: { remind: { ruleId: "b5", number: 2, readback: "Stop me above 5x.", reason: "Rule #2 already blocks above 5x, so this would never fire." } },
} as CoachCard;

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
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const api = {
  loadHistory: async () => [{ role: "coach" as const, text: "This is already covered by one of your rules.", cards: [CARD], at: 1 }],
  send: vi.fn(),
  confirm: vi.fn(),
  dismiss: vi.fn(),
};

describe("redundant coach card", () => {
  it("badge, one reason line, muted title, Skip primary / Confirm secondary; strength change re-checks live", async () => {
    await act(async () => root.render(createElement(CoachChat, { api: api as never })));
    await settle();
    expect(host.textContent).toContain("Redundant");
    expect(host.textContent).not.toContain("New rule");
    expect(host.querySelector("[data-testid=redundant-reason]")?.textContent).toBe("Rule #2 already blocks above 5x, so this would never fire.");
    expect(host.textContent).not.toContain("Already covered by");
    const title = [...host.querySelectorAll("p")].find((p) => p.textContent === CARD.readbacks.remind)!;
    expect(title.className).toContain("text-muted");
    const skip = button("Skip")!;
    const confirm = button("Confirm")!;
    expect(skip.className).not.toBe(confirm.className); // Skip leads (accent), Confirm is the quiet one
    expect(skip.className).toContain("bg-accent");
    expect(confirm.className).not.toContain("bg-accent-600");

    // Pause is NOT covered: the badge and reason go, "New rule" is back, Confirm leads.
    await act(async () => ([...host.querySelectorAll("[role=radio]")].find((r) => r.textContent === "Pause") as HTMLElement).click());
    await settle();
    expect(host.textContent).not.toContain("Redundant");
    expect(host.querySelector("[data-testid=redundant-reason]")).toBeNull();
    expect(host.textContent).toContain("New rule");
    expect(button("Skip")).toBeUndefined();
    expect(button("Confirm")!.className).toContain("bg-accent");
    const t2 = [...host.querySelectorAll("p")].find((p) => p.textContent === CARD.readbacks.pause)!;
    expect(t2.className).toContain("text-ink");

    // And back: Remind is redundant again.
    await act(async () => ([...host.querySelectorAll("[role=radio]")].find((r) => r.textContent === "Remind") as HTMLElement).click());
    await settle();
    expect(host.textContent).toContain("Redundant");
  });

  it("an OLD card (no stored reason) works the line out from the current rules; without rules it still shows a line", async () => {
    const old = { ...CARD, coveredBy: { remind: { ruleId: "b5", number: 2, readback: "Stop me above 5x." } } } as CoachCard;
    const T = "2026-12-01T00:00:00.000Z";
    const rules = [
      { id: "x", when: ["open"], if: [{ fact: "leverage", op: ">", value: 50 }], then: "remind", traderWords: "", createdAt: T, updatedAt: T },
      { id: "b5", when: ["open"], if: [{ fact: "leverage", op: ">", value: 5 }], then: "block", traderWords: "", createdAt: T, updatedAt: T },
    ];
    const hist = async () => [{ role: "coach" as const, text: "x", cards: [old], at: 1 }];
    await act(async () => root.render(createElement(CoachChat, { api: { ...api, loadHistory: hist, rules: async () => rules } as never })));
    await settle();
    expect(host.querySelector("[data-testid=redundant-reason]")?.textContent).toBe("Rule #2 already blocks above 5x, so this would never fire.");
    // The rule was since removed: no longer redundant, so no badge.
    await act(async () => root.render(createElement(CoachChat, { api: { ...api, loadHistory: hist, rules: async () => [] } as never, key: "k2" } as never)));
    await settle();
    expect(host.textContent).not.toContain("Redundant");
  });

  it("a fresh card from an older server (pill but no reason) still shows a reason line", async () => {
    const fresh = { ...CARD, coveredBy: { remind: { ruleId: "b5", number: 2, readback: "Stop me above 5x." } } } as CoachCard;
    const hist = async () => [{ role: "coach" as const, text: "x", cards: [fresh], at: 1 }];
    await act(async () => root.render(createElement(CoachChat, { api: { ...api, loadHistory: hist } as never, key: "k3" } as never)));
    await settle();
    expect(host.querySelector("[data-testid=redundant-reason]")?.textContent).toBe("Rule #2 already covers this.");
  });
});
