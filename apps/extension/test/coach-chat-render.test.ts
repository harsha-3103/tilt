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
import { COACH_CHIPS, COACH_IDEAS, COACH_RESTING, type CoachCard, type CoachMessage, type CoachTurn } from "@tilt/core/coach-types";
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
  { role: "user", text: COACH_CHIPS[1]!, cards: [], at: 1 },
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
/** Opens the "Ideas" drop-up and taps the idea matching `label`. */
async function sendChip(label: RegExp) {
  const ideas = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Ideas");
  expect(ideas, "Ideas button").toBeTruthy();
  await act(async () => ideas!.click());
  const chip = [...host.querySelectorAll("[role=menuitem]")].find((b) => label.test(b.textContent ?? "")) as HTMLElement | undefined;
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

    await sendChip(/Explain my record/i); // from the Ideas drop-up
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
  it("shows a calm status line while waiting, gone when the reply lands", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (answer = r))));
    await act(async () => root.render(createElement(DemoCoach, { coachUrl: "http://demo.invalid/v1/demo/coach" })));
    await sendChip(/cooldown/i);
    const thinking = host.querySelector("[data-testid=coach-thinking]");
    expect(thinking?.getAttribute("role")).toBe("status");
    expect(thinking?.textContent).toContain("Reading your record…");
    await act(async () => answer(new Response(JSON.stringify(TURN), { status: 200 })));
    await settle();
    expect(host.querySelector("[data-testid=coach-thinking]")).toBeNull();
    expect(host.textContent).toContain("Here it is again.");
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it("server down: a calm 'Coach is resting' note, never an error", async () => {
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

// --- The chat window's behaviour: keys, thinking line, reveal, follow-ups ---------------------------

const DEMO_URL = "http://demo.invalid/v1/demo/coach";
const okFetch = () => vi.fn(async () => new Response(JSON.stringify(TURN), { status: 200, headers: { "content-type": "application/json" } }));
const field = () => host.querySelector("textarea") as HTMLTextAreaElement;
function type(value: string) {
  // React tracks the value itself, so set it through the native setter, then fire "input".
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  set.call(field(), value);
  field().dispatchEvent(new Event("input", { bubbles: true }));
}
const press = (key: string, shiftKey = false) => {
  const e = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  field().dispatchEvent(e);
  return e;
};
const mountDemo = async () => {
  await act(async () => root.render(createElement(DemoCoach, { coachUrl: DEMO_URL })));
  await settle();
};

describe("CoachChat input", () => {
  it("Enter sends; Shift+Enter makes a new line and sends nothing", async () => {
    const f = okFetch();
    vi.stubGlobal("fetch", f);
    await mountDemo();
    await act(async () => type("hello coach"));

    let e!: KeyboardEvent;
    await act(async () => void (e = press("Enter", true)));
    expect(e.defaultPrevented).toBe(false); // the browser inserts the line break
    expect(f).not.toHaveBeenCalled();

    await act(async () => void (e = press("Enter")));
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    expect(field().value).toBe(""); // cleared after sending
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it("send button is disabled while the coach is thinking, and Enter does nothing then", async () => {
    let answer!: (r: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal("fetch", f);
    await mountDemo();
    await act(async () => type("first"));
    await act(async () => void press("Enter"));
    expect(host.querySelector("[data-testid=coach-thinking]")).toBeTruthy();
    await act(async () => type("second"));
    expect((host.querySelector("button[aria-label=Send]") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => void press("Enter"));
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => answer(new Response(JSON.stringify(TURN), { status: 200 })));
    await settle();
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});

describe("CoachChat thinking line", () => {
  afterEach(() => vi.useRealTimers());
  const status = () => host.querySelector("[data-testid=coach-thinking]")?.textContent ?? "";
  async function start(question: string) {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    await mountDemo();
    vi.useFakeTimers(); // after mounting: settle() needs real timers
    await act(async () => type(question));
    await act(async () => void press("Enter"));
  }

  it("moves calmly from 'Reading your record…' to 'Checking the numbers…' and stays there when no rule was asked for", async () => {
    await start("Explain my record");
    expect(status()).toBe("Reading your record…");
    await act(async () => void vi.advanceTimersByTime(2700));
    expect(status()).toBe("Checking the numbers…");
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(status()).toBe("Checking the numbers…"); // never promises a card that isn't coming
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it("reaches 'Drafting a rule card…' when a rule was asked for", async () => {
    await start("Block me above 10x leverage");
    await act(async () => void vi.advanceTimersByTime(6000));
    expect(status()).toBe("Drafting a rule card…");
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});

describe("CoachChat reveal and reduced motion", () => {
  const motion = (reduce: boolean) =>
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: reduce && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
  afterEach(() => vi.unstubAllGlobals());

  it("a fresh reply is revealed word by word (a growing delay per word), capped at 1.5 s", async () => {
    motion(false);
    const long = Array.from({ length: 400 }, (_, i) => `w${i}`).join(" ");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ reply: long, cards: [] }), { status: 200 })));
    await mountDemo();
    await sendChip(/cooldown/i);
    const words = [...host.querySelectorAll(".tilt-word")] as HTMLElement[];
    expect(words).toHaveLength(400);
    expect(parseFloat(words[1]!.style.animationDelay)).toBeGreaterThan(0);
    expect(parseFloat(words[399]!.style.animationDelay)).toBeLessThanOrEqual(1500);
    await act(async () => root.unmount());
  });

  it("cards fade in after the words", async () => {
    motion(false);
    vi.stubGlobal("fetch", okFetch());
    await mountDemo();
    await sendChip(/cooldown/i);
    const wrap = host.querySelector(".tilt-fade") as HTMLElement;
    expect(wrap).toBeTruthy();
    expect(parseFloat(wrap.style.animationDelay)).toBeGreaterThan(0);
    await act(async () => root.unmount());
  });

  it("reduced motion: the reply is there at once, with no animation classes at all", async () => {
    motion(true);
    vi.stubGlobal("fetch", okFetch());
    await mountDemo();
    await sendChip(/cooldown/i);
    expect(host.textContent).toContain("Here it is again.");
    expect(host.querySelector(".tilt-word, .tilt-fade, .tilt-pulse, .tilt-shimmer")).toBeNull();
    await act(async () => root.unmount());
  });
});

describe("CoachChat ideas", () => {
  it("no chips in the chat: the Ideas drop-up offers 4 questions, and closes after one is asked", async () => {
    vi.stubGlobal("fetch", okFetch());
    await mountDemo();
    expect(host.querySelectorAll("[role=menuitem]")).toHaveLength(0); // closed: nothing in the chat area
    const ideas = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Ideas")!;
    await act(async () => ideas.click());
    expect([...host.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual([...COACH_IDEAS]);
    await act(async () => ([...host.querySelectorAll("[role=menuitem]")].find((b) => /cooldown/i.test(b.textContent ?? "")) as HTMLElement).click());
    await settle();
    expect(host.querySelectorAll("[role=menuitem]")).toHaveLength(0);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it("a rule card is short: one sentence, strength picker, Confirm; Details opens the rest", async () => {
    vi.stubGlobal("fetch", okFetch());
    await mountDemo();
    await sendChip(/cooldown/i);
    const details = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Details")!;
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[role=radiogroup]")).toBeTruthy();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Confirm")).toBe(true);
    await act(async () => details.click());
    expect(details.getAttribute("aria-expanded")).toBe("true");
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});

describe("markdown", () => {
  it("renders bold and lists as elements, and never as HTML", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ reply: "You **lose more** on *Fridays*:\n- one\n- two <b>x</b>\n\n1. first\n2. second", cards: [] }), { status: 200 })));
    await mountDemo();
    await sendChip(/cooldown/i);
    expect(host.querySelector("strong")?.textContent).toBe("lose more");
    expect(host.querySelector("em")?.textContent).toBe("Fridays");
    expect(host.querySelectorAll("ul li")).toHaveLength(2);
    expect(host.querySelectorAll("ol li")).toHaveLength(2);
    expect(host.querySelector("li b")).toBeNull(); // the <b> stays literal text
    expect(host.textContent).toContain("<b>x</b>");
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});
