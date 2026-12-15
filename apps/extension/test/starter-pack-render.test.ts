// @vitest-environment happy-dom
// The new-trader starter pack in the popup (Status and Coach tabs) and on the demo page's "New trader"
// view. The cards are the SERVER's own (starterCards(), built by code), so the screen is checked
// against exactly what a trader would be offered.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachCard } from "@tilt/core/coach-types";
import { starterCard, starterCards } from "../../server/src/coach/starter-pack";

const sendMessage = vi.fn();
vi.mock("wxt/browser", () => ({ browser: { runtime: { sendMessage: (m: unknown) => sendMessage(m), getURL: (p: string) => p }, tabs: { create: () => {} } } }));
const { Popup } = await import("../entrypoints/popup/Popup");
const { Coach } = await import("../entrypoints/popup/Coach");
const { DemoNewTrader, demoSaveLine } = await import("../ui/demo/DemoNewTrader");
const { StarterPack } = await import("../ui/coach/StarterPack");
const { TONES } = await import("../ui/coach/CoachChat");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CARDS = starterCards();
const WALLET = "So11111111111111111111111111111111111111112";
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  sendMessage.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const buttons = (within: ParentNode = host) => [...within.querySelectorAll("button")];
const button = (text: string | RegExp, within: ParentNode = host) =>
  buttons(within).find((b) => (typeof text === "string" ? b.textContent?.trim() === text : text.test(b.textContent ?? "")));
async function click(el: Element | undefined) {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
}
const pack = () => host.querySelector("[data-block=starter-pack]");
const card = (key: string) => host.querySelector(`[data-starter=${key}]`)!;

/** The background, answering like the server: `rules` active rules. */
function background(rules: number, history: unknown[] = []) {
  sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string; items?: { key: string }[] } }) => {
    if (m.type === "status") return { wallet: WALLET, demo: false, activeRules: rules, lastSyncAt: Date.now() };
    if (m.call?.kind === "starter-pack") return { ok: true, data: { cards: CARDS } };
    if (m.call?.kind === "starter-pack-add") return { ok: true, data: { saved: m.call.items!.map((i) => ({ key: i.key })), failed: [] } };
    if (m.call?.kind === "history") return { ok: true, data: { messages: history } };
    return { ok: true, data: {} };
  });
}
const packCalls = () => sendMessage.mock.calls.filter(([m]) => m.call?.kind === "starter-pack").length;
const addCalls = () => sendMessage.mock.calls.filter(([m]) => m.call?.kind === "starter-pack-add").map(([m]) => m.call.items);

const Q = "What should my first rules be?";
const chip = () => buttons().find((b) => b.textContent?.trim() === Q && !b.closest("[role=menu]"));
const menuItems = () => [...host.querySelectorAll("[role=menuitem]")].map((e) => e.textContent?.trim());
const openIdeas = () => click(button("Ideas"));
const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "coach" : "user", text: "hi", cards: [], at: i + 1 }));

describe("popup Status tab", () => {
  it("0 rules: a hero 'Set up your first rules'; the pack itself is not on the Status tab", async () => {
    background(0);
    await act(async () => root.render(createElement(Popup)));
    await settle();
    expect(button("Set up your first rules")).toBeTruthy();
    expect(pack()).toBeNull();
    expect(packCalls()).toBe(0);
  });

  it("'Set up your first rules' opens the Coach tab and asks by itself: 5 cards, nothing saved", async () => {
    background(0);
    await act(async () => root.render(createElement(Popup)));
    await settle();
    await click(button("Set up your first rules"));
    await settle();
    expect(host.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("Coach");
    expect(host.textContent).toContain(Q); // the trader's side of the exchange
    expect(host.querySelectorAll("[data-starter]")).toHaveLength(5);
    for (const c of CARDS) {
      const el = card(c.id.replace("starter-", ""));
      expect(el.textContent).toContain(c.readbacks[c.selected]);
      expect(el.querySelector("[role=radio][aria-checked=true]")!.textContent!.toLowerCase()).toBe(c.selected);
    }
    expect(button("Add these 5 rules")).toBeTruthy();
    expect(addCalls()).toEqual([]); // shown, never saved without the tap
  });

  it("1 or more rules: no hero", async () => {
    background(1);
    await act(async () => root.render(createElement(Popup)));
    await settle();
    expect(button("Set up your first rules")).toBeUndefined();
  });
});

describe("popup Coach tab: where the starter question shows", () => {
  it("0 rules and no coach messages ever: a chip above the input, NOT inside Ideas", async () => {
    background(0);
    await act(async () => root.render(createElement(Coach)));
    await settle();
    expect(chip()).toBeTruthy();
    await openIdeas();
    expect(menuItems()).not.toContain(Q);
    expect(menuItems()[0]).toBe("Suggest ideas based on my track record");
  });

  it("0 rules but the trader has chatted before: only inside Ideas", async () => {
    background(0, msgs(2));
    await act(async () => root.render(createElement(Coach)));
    await settle();
    expect(chip()).toBeUndefined();
    await openIdeas();
    expect(menuItems()).toContain(Q);
  });

  it("has rules and never chatted: only inside Ideas", async () => {
    background(2);
    await act(async () => root.render(createElement(Coach)));
    await settle();
    expect(chip()).toBeUndefined();
    await openIdeas();
    expect(menuItems()).toContain(Q);
    expect(menuItems()[0]).toBe("Suggest ideas based on my track record");
  });

  it("tapping the chip: 5 cards in the chat; remove one, change a strength, 'Add these 4 rules' sends exactly that set", async () => {
    background(0);
    await act(async () => root.render(createElement(Coach)));
    await settle();
    await click(chip());
    await settle();
    expect(host.querySelectorAll("[data-starter]")).toHaveLength(5);
    expect(chip()).toBeUndefined(); // the chat has started
    await click(button(/^×$/, card("no-adding-to-losers")));
    expect(card("no-adding-to-losers")).toBeNull();
    await click(button("Remind", card("cooldown")));
    expect(card("cooldown").textContent).toContain(CARDS[2]!.readbacks.remind!);
    await click(button("Add these 4 rules"));
    expect(addCalls()).toEqual([
      [
        { key: "no-widening", outcome: "block" },
        { key: "cooldown", outcome: "remind" },
        { key: "stop-at-open", outcome: "remind" },
        { key: "risk-2pct", outcome: "remind" },
      ],
    ]);
    expect(host.querySelector("[data-testid=starter-pack-done]")?.textContent).toBe("Saved 4 rules. They protect your next trade.");
  });

  it("the pack's 'Customise with the coach' opens the starter-plan questions", async () => {
    background(0);
    await act(async () => root.render(createElement(Coach)));
    await settle();
    await click(chip());
    await click(button("Customise with the coach"));
    expect(host.textContent).toContain("Starter plan: 4 quick questions");
  });
});

describe("cards the policy capped", () => {
  it("a market fact offers no Block, and says why", async () => {
    const capped: CoachCard = starterCard({ key: "vol", rule: { when: ["open"], if: [{ fact: "volatility", op: "=", value: "high" }] }, strength: "block", why: "test" });
    await act(async () => root.render(createElement(StarterPack, { cards: [capped], t: TONES.popup, onAdd: async () => ({ ok: true as const, note: "" }) })));
    expect(button("Block")).toBeUndefined();
    expect(card("vol").querySelector("[aria-checked=true]")!.textContent).toBe("Pause");
    expect(card("vol").textContent).toContain("never block");
  });
});

describe("demo page: New trader view", () => {
  it("the same 5 cards from the public endpoint; 'Add these rules' saves nothing", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ cards: CARDS }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    await act(async () => root.render(createElement(DemoNewTrader, { packUrl: "/demo-api/coach/starter-pack" })));
    await settle();
    expect(host.querySelectorAll("[data-starter]")).toHaveLength(5);
    expect(button("Customise with the coach")).toBeUndefined();
    await click(button(/^×$/, card("risk-2pct")));
    await click(button("Add these 4 rules"));
    expect(host.textContent).toContain(demoSaveLine(4));
    expect(f).toHaveBeenCalledTimes(1); // only the GET for the cards
  });

  it("the demo page has a 'New trader' tab next to the coach", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string) => (String(u).endsWith("/starter-pack") ? new Response(JSON.stringify({ cards: CARDS })) : new Response("", { status: 503 }))));
    Element.prototype.scrollIntoView = () => {};
    const { DemoApp } = await import("../ui/demo/DemoApp");
    await act(async () => root.render(createElement(DemoApp, { weatherUrl: "/v1/weather", coachUrl: "/demo-api/coach" })));
    await settle();
    await click(button("New trader"));
    expect(host.querySelectorAll("[data-starter]")).toHaveLength(5);
  });
});
