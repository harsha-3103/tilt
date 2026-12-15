// @vitest-environment happy-dom
// Renders the coach chat in its two real homes (the popup's Coach tab and the demo page's coach), with
// a past message carrying a trade replay and a rule card, then sends a message and closes it.
//
// Why: in Chrome 159 scrollIntoView returns a Promise. An effect written as `() => el.scrollIntoView()`
// handed that Promise to React as its "cleanup", and React called it on the next render: the popup
// crashed with "l is not a function". Here scrollIntoView returns a Promise too, as in that Chrome.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COACH_RESTING, type CoachCard, type CoachMessage, type CoachTurn } from "@tilt/core/coach-types";
import { backtestRule, type PastTrade, type ReplayChart } from "@tilt/core";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import HISTORY from "@tilt/core/demo/history.json";

// The popup talks to the background through wxt/browser: answer like the background does.
const sendMessage = vi.fn();
vi.mock("wxt/browser", () => ({ browser: { runtime: { sendMessage: (m: unknown) => sendMessage(m) } } }));

const { Coach } = await import("../entrypoints/popup/Coach");
const { DemoCoach } = await import("../ui/demo/DemoCoach");

// React only runs act() cleanly when told it's a test environment.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cooldown = DEMO_PAGE_RULES.find((r) => r.id === "demo-cooldown")!;
const REPLAY = HISTORY.replays.find((c) => c.tradeId === HISTORY.examples.T1![0]) as ReplayChart;
const CARD: CoachCard = {
  id: "card-1",
  kind: "new",
  rule: { when: cooldown.when, if: cooldown.if, then: "remind", traderWords: cooldown.traderWords },
  options: ["remind", "pause"],
  selected: "remind",
  ceiling: "pause",
  capped: false,
  readbacks: { remind: "Remind me if I open a trade within 15 minutes of a loss.", pause: "Pause me if I open a trade within 15 minutes of a loss." },
  why: "13 of your 17 quick re-entries ended in a severe loss.",
  backtest: backtestRule(cooldown, HISTORY.trades as PastTrade[], { marketSource: "synthetic" }),
};
const PAST: CoachMessage[] = [
  { role: "user", text: "Why does Tilt flag my cooldown?", cards: [], at: 1 },
  { role: "coach", text: "Here is your clearest example.", cards: [], replay: REPLAY, at: 2 },
  { role: "coach", text: "A rule for it:", cards: [CARD], at: 3 },
];
const TURN: CoachTurn = { reply: "Here it is again.", cards: [CARD], replay: REPLAY };

let root: Root;
let host: HTMLElement;
let errors: unknown[];
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);

beforeEach(() => {
  errors = [];
  // As in Chrome 159: scrolling returns a Promise.
  Element.prototype.scrollIntoView = function () {
    return Promise.resolve() as unknown as void;
  };
  vi.spyOn(console, "error").mockImplementation((...a) => void errors.push(a.join(" ")));
  window.addEventListener("error", onError);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  window.removeEventListener("error", onError);
  vi.restoreAllMocks();
  host.remove();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
async function sendChip(label: RegExp) {
  const chip = [...host.querySelectorAll("button")].find((b) => label.test(b.textContent ?? ""));
  expect(chip, `chip ${label}`).toBeTruthy();
  await act(async () => chip!.click());
  await settle();
}

describe("CoachChat renders without errors in both homes", () => {
  it("popup Coach tab: history with a replay and a rule card, then a new turn, then close", async () => {
    sendMessage.mockImplementation(async (m: { type: string; call: { kind: string } }) => {
      if (m.type !== "coach") return { ok: false, error: "unexpected" };
      if (m.call.kind === "history") return { ok: true, data: { messages: PAST } };
      if (m.call.kind === "send") return { ok: true, data: TURN };
      return { ok: true, data: {} };
    });
    await act(async () => root.render(createElement(Coach)));
    await settle();

    expect(host.textContent).toContain("Here is your clearest example.");
    expect(host.querySelectorAll("figure")).toHaveLength(1); // the replay
    expect(host.textContent).toContain("Synthetic prices (demo)");
    expect(host.textContent).toContain("Remind me if I open a trade within 15 minutes of a loss.");
    expect(host.textContent).toContain("Would have fired on 17"); // the card's backtest

    await sendChip(/cooldown/i);
    expect(host.textContent).toContain("Here it is again.");
    expect(host.querySelectorAll("figure")).toHaveLength(2);

    await act(async () => root.unmount());
    expect(errors).toEqual([]);
  });

  it("demo page coach: a turn with a replay and a rule card, then close", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(TURN), { status: 200, headers: { "content-type": "application/json" } })));
    await act(async () => root.render(createElement(DemoCoach, { coachUrl: "http://demo.invalid/v1/demo/coach" })));
    await settle();

    await sendChip(/cooldown/i);
    expect(host.textContent).toContain("Here it is again.");
    expect(host.querySelectorAll("figure")).toHaveLength(1);
    expect(host.textContent).toContain("Would have fired on 17");

    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    expect(errors).toEqual([]);
  });
});

describe("CoachChat states", () => {
  it("shows a clear 'Thinking…' while waiting, gone when the reply lands", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (answer = r))));
    await act(async () => root.render(createElement(DemoCoach, { coachUrl: "http://demo.invalid/v1/demo/coach" })));
    await sendChip(/cooldown/i);
    const thinking = host.querySelector("[data-testid=coach-thinking]");
    expect(thinking?.getAttribute("role")).toBe("status");
    expect(thinking?.textContent).toContain("Thinking…");
    await act(async () => answer(new Response(JSON.stringify(TURN), { status: 200 })));
    await settle();
    expect(host.querySelector("[data-testid=coach-thinking]")).toBeNull();
    expect(host.textContent).toContain("Here it is again.");
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it("server down: a calm 'Coach is resting' bubble, never an error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    await act(async () => root.render(createElement(DemoCoach, { coachUrl: "http://demo.invalid/v1/demo/coach" })));
    await sendChip(/cooldown/i);
    expect(host.querySelector("[data-testid=coach-resting]")?.textContent).toContain(COACH_RESTING);
    expect(host.textContent).not.toMatch(/error|503/i);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    expect(errors).toEqual([]);
  });
});
