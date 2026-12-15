// @vitest-environment happy-dom
// "Make a rule stricter" in the chat: one match = one card (Remind → Block, Confirm / Cancel); several = pick first.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachCard } from "@tilt/core/coach-types";

const { CoachChat } = await import("../ui/coach/CoachChat");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (id: string, value: number, from: "remind" | "pause", number?: number): CoachCard =>
  ({
    id, kind: "strength", replacesRuleId: `r${value}`, oldReadback: `Rule above ${value}x`, from,
    rule: { when: ["open"], if: [{ fact: "leverage", op: ">", value }], then: "block", traderWords: "" },
    options: ["block"], selected: "block", ceiling: "block", capped: false, readbacks: { block: `Stop me if leverage is above ${value}x.` }, why: "",
    ...(number ? { number } : {}),
  }) as CoachCard;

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
const button = (re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent?.trim() ?? ""));
const show = async (cards: CoachCard[], confirm = vi.fn(async () => ({ ok: true as const, note: "Saved." }))) => {
  const api = { loadHistory: async () => [{ role: "coach" as const, text: "ok", cards, at: 1 }], send: vi.fn(), confirm, dismiss: vi.fn(async () => {}) };
  await act(async () => root.render(createElement(CoachChat, { api: api as never })));
  await settle();
  return api;
};

describe("strength cards", () => {
  it("one match: 'Remind → Block', Confirm and Cancel; nothing is saved until Confirm", async () => {
    const api = await show([card("c1", 5, "remind")]);
    expect(host.querySelector("[data-testid=strength-change]")?.textContent).toBe("Remind → Block");
    expect(host.textContent).toContain("Stop me if leverage is above 5x.");
    expect(button(/^Cancel$/)).toBeTruthy();
    expect(host.querySelector("[role=radiogroup]")).toBeNull(); // no way to pick a weaker level
    expect(api.confirm).not.toHaveBeenCalled();
    await act(async () => button(/^Confirm$/)!.click());
    await settle();
    expect(api.confirm).toHaveBeenCalledTimes(1);
  });

  it("several matches: small options first, no Confirm until one is picked", async () => {
    await show([card("c1", 5, "remind", 1), card("c2", 10, "pause", 2)]);
    expect(host.querySelectorAll("[data-testid=strength-pick] li")).toHaveLength(2);
    expect(button(/^Confirm$/)).toBeUndefined();
    await act(async () => button(/^2\./)!.click());
    await settle();
    expect(host.querySelector("[data-testid=strength-change]")?.textContent).toBe("Pause → Block");
    expect(host.textContent).toContain("Stop me if leverage is above 10x.");
    expect(button(/^Confirm$/)).toBeTruthy();
  });
});
