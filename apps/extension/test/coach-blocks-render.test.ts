// @vitest-environment happy-dom
// The coach's visual blocks in the chat: snapshot, findings tiles, rule activity, suggestion cards.
// The turns below are built from the bundled demo record exactly as the server fills them
// (apps/server/test/coach-visual.test.ts checks the server side), so every number on screen is
// checked against the stored findings, never against something the model said.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COACH_CHIPS, type CoachBlock, type CoachCard, type CoachMessage, type CoachTurn } from "@tilt/core/coach-types";
import { findingBadge, type Findings, type ReplayChart } from "@tilt/core";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import DEMO from "@tilt/core/demo/findings.json";
import HISTORY from "@tilt/core/demo/history.json";

const sendMessage = vi.fn();
vi.mock("wxt/browser", () => ({ browser: { runtime: { sendMessage: (m: unknown) => sendMessage(m) } } }));
const { Coach } = await import("../entrypoints/popup/Coach");
const { DemoCoach } = await import("../ui/demo/DemoCoach");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const F = DEMO.findings as unknown as Findings;
const EXAMPLE = HISTORY.replays.find((c) => c.tradeId === HISTORY.examples.T1![0]) as ReplayChart;
const T1 = F.tests.find((t) => t.id === "T1")!;

const SNAPSHOT: CoachBlock = { type: "snapshot", closedTrades: F.record.closedWithOutcome, severeLosses: F.record.severeLoss, liquidations: F.record.liquidated, sessions: F.record.sessions, from: F.history.from, to: F.history.to };
const FINDINGS: CoachBlock = {
  type: "findings",
  focus: "T1",
  tiles: F.tests.map((t) => ({ id: t.id, name: t.name, badge: findingBadge(t), severeIn: t.severe_loss_in, nIn: t.n_in, severeOut: t.severe_loss_out, nOut: t.n_out, sentence: t.sentence })),
};
const KEEP: CoachBlock = {
  type: "suggestions",
  items: [{ id: "s1", kind: "keep_rule", title: "Keep your cooldown rule", reason: `Pattern: severe loss in ${T1.severe_loss_in} of ${T1.n_in} trades opened within 15 min of a losing close, vs ${T1.severe_loss_out} of ${T1.n_out} otherwise.`, exampleId: EXAMPLE.tradeId, example: EXAMPLE }],
};
/** The demo's "Explain my record" reply, as the server returns it for the scripted model. */
const EXPLAIN: CoachTurn = { reply: "Your quick re-entries after a loss stand out.\n\nAn observation from your history, not proof.", cards: [], blocks: [SNAPSHOT, FINDINGS, KEEP] };

const chase = DEMO_PAGE_RULES[0]!;
const CARD: CoachCard = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "new",
  rule: { when: ["open", "add"], if: [{ fact: "chase_z", op: ">", value: 2 }], then: "remind", traderWords: "" },
  options: ["remind", "pause"],
  selected: "remind",
  ceiling: "pause",
  capped: false,
  readbacks: { remind: "Remind me if my chase score is above 2 when I open a position or add to a position.", pause: "Make me pause if my chase score is above 2." },
  why: "Early sign: ...",
};
const NOW = Date.now();
const SUGGEST_TURN: CoachTurn = {
  reply: "Two ideas from your record.",
  cards: [],
  blocks: [
    {
      type: "suggestions",
      items: [
        { id: "a", kind: "add_rule", title: "Don't chase strong moves", reason: "Early sign: severe loss in 3 of 14 trades ...", card: CARD },
        { id: "b", kind: "add_rule", title: "Set a stop before you open", reason: "Observation only: ...", card: { ...CARD, id: "22222222-2222-4222-8222-222222222222" } },
      ],
    },
    {
      type: "rule_activity",
      days: 30,
      items: [
        { kind: "verdict", at: NOW - 2 * 86_400_000, verdict: "pause", rule: "Make me pause if the time since my last losing trade closed is below 15 min.", choice: "proceeded" },
        { kind: "change", at: NOW - 47 * 60_000, change: "tighten", rule: chase.traderWords },
      ],
    },
  ],
};

let root: Root;
let host: HTMLElement;
let errors: unknown[];
let reduce = false;
beforeEach(() => {
  errors = [];
  reduce = false;
  vi.spyOn(console, "error").mockImplementation((...a) => void errors.push(a.join(" ")));
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  host.remove();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const button = (label: RegExp, within: ParentNode = host) => [...within.querySelectorAll("button")].find((b) => label.test(b.textContent ?? ""));
async function click(el: Element | undefined) {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
}
async function demoTurn(turn: CoachTurn) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(turn), { status: 200 })));
  await act(async () => root.render(createElement(DemoCoach, { coachUrl: "http://demo.invalid/coach" })));
  await settle();
  await click(button(/^Ideas$/));
  await click([...host.querySelectorAll("[role=menuitem]")].find((b) => /Explain my record/.test(b.textContent ?? "")) as HTMLElement);
}

describe("demo: 'Explain my record'", () => {
  it("short text, then snapshot + findings (cooldown highlighted, pattern) + 'Keep your cooldown rule' → Show example → replay", async () => {
    await demoTurn(EXPLAIN);
    expect(host.textContent).toContain("Your quick re-entries after a loss stand out.");

    const snap = host.querySelector("[data-block=snapshot]")!;
    expect([...snap.querySelectorAll("dd")].map((d) => d.textContent)).toEqual(["234", "38", "3", "100"]);
    expect(snap.textContent).toMatch(/Closed trades.*Severe losses.*Liquidations.*Sessions/);

    const tiles = host.querySelectorAll("[data-block=findings] [data-tile]");
    expect(tiles).toHaveLength(8);
    const t1 = host.querySelector("[data-tile=T1]")!;
    expect(t1.getAttribute("data-focus")).toBe("true");
    expect(t1.textContent).toContain("pattern");
    expect(t1.textContent).toContain("13 of 17 vs 25 of 217");
    expect(t1.getAttribute("aria-expanded")).toBe("true"); // the focused tile opens with its sentence
    expect(t1.textContent).toContain(T1.sentence);
    // The other tiles carry their own numbers from the findings.
    for (const t of F.tests) expect(host.querySelector(`[data-tile=${t.id}]`)!.textContent).toContain(`${t.severe_loss_in} of ${t.n_in} vs ${t.severe_loss_out} of ${t.n_out}`);

    const sug = host.querySelector("[data-block=suggestions]")!;
    expect(sug.textContent).toContain("Keep your cooldown rule");
    expect(sug.textContent).toContain("13 of 17");
    expect(button(/Make this a rule/, sug)).toBeUndefined(); // already a rule
    expect(host.querySelectorAll("figure")).toHaveLength(0);
    await click(button(/Show example/, sug));
    expect(host.querySelectorAll("figure")).toHaveLength(1);
    expect(host.textContent).toContain("Example from your record");

    await act(async () => root.unmount());
    expect(errors).toEqual([]);
  });

  it("tapping a tile opens its sentence (and closes the other)", async () => {
    await demoTurn(EXPLAIN);
    const t3 = host.querySelector("[data-tile=T3]")!;
    expect(t3.getAttribute("aria-expanded")).toBe("false");
    await click(t3);
    expect(t3.getAttribute("aria-expanded")).toBe("true");
    expect(t3.textContent).toContain(F.tests.find((t) => t.id === "T3")!.sentence);
    expect(host.querySelector("[data-tile=T1]")!.getAttribute("aria-expanded")).toBe("false");
    await act(async () => root.unmount());
  });

  it("badges use the design system's pattern colour (dark on the demo page via .tilt-dark)", async () => {
    await demoTurn(EXPLAIN);
    const pill = [...host.querySelectorAll("[data-tile=T1] span")].find((s) => s.textContent === "pattern")!;
    // One class string for light and dark: `dark:` also covers the always-dark demo (theme.css).
    expect(pill.className).toContain("dark:text-violet-300");
    await act(async () => root.unmount());
  });
});

describe("suggestions in the popup", () => {
  async function popup(turn: CoachTurn) {
    sendMessage.mockImplementation(async (m: { type: string; call: { kind: string } }) => {
      if (m.call.kind === "history") return { ok: true, data: { messages: [] as CoachMessage[] } };
      if (m.call.kind === "send") return { ok: true, data: turn };
      return { ok: true, data: {} };
    });
    await act(async () => root.render(createElement(Coach)));
    await settle();
    await click(button(/^Ideas$/));
    await click([...host.querySelectorAll("[role=menuitem]")].find((b) => b.textContent === COACH_CHIPS[0]) as HTMLElement);
  }

  it("'Make this a rule' opens the existing rule card (Confirm saves it); 'Not now' dismisses the other", async () => {
    await popup(SUGGEST_TURN);
    const [a, b] = [...host.querySelectorAll("[data-suggestion]")];
    expect(a!.textContent).toContain("Don't chase strong moves");
    await click(button(/Make this a rule/, a!));
    expect(host.textContent).toContain(CARD.readbacks.remind!);
    await click(button(/^Confirm$/));
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ call: { kind: "confirm", id: CARD.id, outcome: "remind" } }));
    expect(a!.textContent).toContain("Saved as a rule.");

    await click(button(/Not now/, b!));
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ call: { kind: "dismiss", id: "22222222-2222-4222-8222-222222222222" } }));
    expect(host.querySelectorAll("[data-suggestion]")).toHaveLength(1);
    await act(async () => root.unmount());
    expect(errors).toEqual([]);
  });

  it("narrow: a swipeable row (snap); wide: side by side (container query); light/dark classes in the popup", async () => {
    await popup(SUGGEST_TURN);
    const row = host.querySelector("[data-block=suggestions] ul")!;
    expect(row.className).toMatch(/snap-x/);
    expect(row.className).toMatch(/overflow-x-auto/);
    expect(row.className).toMatch(/@lg:grid-cols-2/);
    // Semantic tokens: one class works in light and dark.
    expect(host.querySelector("[data-suggestion]")!.className).toMatch(/bg-surface/);
    await act(async () => root.unmount());
  });

  it("rule activity: relative times, never minute counts", async () => {
    await popup(SUGGEST_TURN);
    const act_ = host.querySelector("[data-block=rule_activity]")!;
    expect(act_.textContent).toContain("Paused you · you traded anyway");
    expect(act_.textContent).toContain("about 2 days ago");
    expect(act_.textContent).toContain("within the last hour");
    expect(act_.textContent).not.toMatch(/\d+ ?min(ute)?s? ago/);
    await act(async () => root.unmount());
  });
});

describe("motion", () => {
  it("blocks fade in after the text reveal, one after another", async () => {
    await demoTurn(EXPLAIN);
    const wrappers = [...host.querySelectorAll("[data-block]")].map((b) => b.parentElement as HTMLElement);
    expect(wrappers.every((w) => w.className.includes("tilt-fade"))).toBe(true);
    const delays = wrappers.map((w) => parseInt(w.style.animationDelay));
    expect(delays[0]).toBeGreaterThan(0);
    expect(delays).toEqual([...delays].sort((x, y) => x - y));
    await act(async () => root.unmount());
  });

  it("reduced motion: no fade, everything at once", async () => {
    reduce = true;
    await demoTurn(EXPLAIN);
    const wrappers = [...host.querySelectorAll("[data-block]")].map((b) => b.parentElement as HTMLElement);
    expect(wrappers.some((w) => w.className.includes("tilt-fade"))).toBe(false);
    await act(async () => root.unmount());
  });
});
