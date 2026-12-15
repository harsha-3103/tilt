// @vitest-environment happy-dom
// The popup's states: loading skeletons (never "…"), signed out, no rules yet, a sync error, and the
// Record tab's empty and error states with a way forward.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMessage = vi.fn();
vi.mock("wxt/browser", () => ({ browser: { runtime: { sendMessage: (m: unknown) => sendMessage(m), getURL: (p: string) => p }, tabs: { create: () => {} } } }));
const { Popup, SYNC_FAILED } = await import("../entrypoints/popup/Popup");
const { NO_RULES, UNREACHABLE } = await import("../entrypoints/popup/Record");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const render = async () => {
  await act(async () => root.render(createElement(Popup)));
  await settle();
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

describe("popup states", () => {
  it("while the background hasn't answered: skeleton bars, no '…'", async () => {
    sendMessage.mockReturnValue(new Promise(() => {}));
    await render();
    expect(host.querySelector("[aria-busy=true]")).toBeTruthy();
    expect(host.textContent).not.toContain("…");
  });

  it("signed in, first sync not done: skeletons in the rows, not '…'", async () => {
    sendMessage.mockResolvedValue({ wallet: WALLET, demo: false });
    await render();
    expect(host.textContent).toContain("Checking your rules");
    expect(host.textContent).not.toMatch(/rules active…|Synced…/);
    expect(host.querySelectorAll(".animate-pulse").length).toBeGreaterThanOrEqual(2);
  });

  it("signed out: one clear Connect button and the demo", async () => {
    sendMessage.mockResolvedValue({ demo: false });
    await render();
    expect(button("Connect wallet")).toBeTruthy();
    expect(button("Try the demo")).toBeTruthy();
    expect(host.querySelector("[role=tablist]")).toBeNull();
  });

  it("My rules: 'Remove all starter rules' shows only with starter rules, asks to confirm, then calls the server once", async () => {
    const rule = { id: "r1", when: ["open"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause", traderWords: "", starter: true, createdAt: "", updatedAt: "" };
    const calls: string[] = [];
    sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string } }) => {
      if (m.type === "status") return { wallet: WALLET, demo: false, activeRules: 1, lastSyncAt: Date.now() };
      const k = m.call?.kind;
      if (k) calls.push(k);
      if (k === "rules") return { ok: true, data: { note: null, rules: [{ id: "r1", rule, readback: "Pause me.", backtest: null }] } };
      if (k === "activity") return { ok: true, data: { today: { checked: 0, remind: 0, pause: 0, block: 0 }, last: null, fired: {} } };
      return { ok: true, data: {} };
    });
    await render();
    await act(async () => button("Record")!.click());
    await settle();
    await act(async () => button("Remove all starter rules")!.click());
    expect(calls).not.toContain("rule-starter-remove"); // one click only asks
    expect(host.querySelector("[role=alertdialog]")).toBeTruthy();
    await act(async () => button("Remove them")!.click());
    await settle();
    expect(calls.filter((c) => c === "rule-starter-remove")).toHaveLength(1);
  });

  it("no rules yet: says where to get some, and opens the coach", async () => {
    sendMessage.mockImplementation(async (m: { type: string }) => (m.type === "status" ? { wallet: WALLET, demo: false, activeRules: 0, lastSyncAt: Date.now() } : { ok: true, data: { messages: [] } }));
    await render();
    expect(host.textContent).toContain(NO_RULES);
    expect(NO_RULES).toBe("No rules yet: ask the coach or try the starter plan.");
    await act(async () => button("Set up your first rules")!.click());
    expect(host.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("Coach");
  });

  it("a failed sync: a clear, calm alert", async () => {
    sendMessage.mockResolvedValue({ wallet: WALLET, demo: false, activeRules: 2, lastSyncAt: Date.now() - 300_000, error: "server answered 502" });
    await render();
    const alert = host.querySelector("[role=alert]")!;
    expect(alert.textContent).toBe(SYNC_FAILED);
    expect(alert.getAttribute("title")).toBe("server answered 502"); // the detail, on hover only
  });

  it("Today strip: nothing checked = 'No trades today' (no zeros, no empty 'last action' row); activity shows the counts", async () => {
    let today = { checked: 0, remind: 0, pause: 0, block: 0 };
    sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string } }) =>
      m.type === "status" ? { wallet: WALLET, demo: false, activeRules: 2, lastSyncAt: Date.now() } : { ok: true, data: { today, last: null, fired: {} } },
    );
    await render();
    expect(host.textContent).toContain("No trades today");
    expect(host.textContent).not.toContain("Nothing flagged");
    expect(host.textContent).not.toContain("Reminded");
    await act(async () => root.unmount());
    root = createRoot(host);
    today = { checked: 4, remind: 1, pause: 0, block: 0 };
    await render();
    expect(host.textContent).not.toContain("No trades today");
    expect(host.textContent).toContain("Reminded");
  });

  it("tabs are labelled for screen readers", async () => {
    sendMessage.mockResolvedValue({ wallet: WALLET, demo: false, activeRules: 2, lastSyncAt: Date.now() });
    await render();
    expect([...host.querySelectorAll("[role=tab]")].map((t) => t.textContent)).toEqual(["Status", "Coach", "Record"]);
  });
});

describe("Record tab", () => {
  const status = { wallet: WALLET, demo: false, activeRules: 0, lastSyncAt: Date.now() };

  it("no rules and no trades: friendly empty states", async () => {
    sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string } }) =>
      m.type === "status" ? status : { ok: true, data: m.call?.kind === "rules" ? { note: null, rules: [] } : { note: null, trades: [] } },
    );
    await render();
    await act(async () => button("Record")!.click());
    await settle();
    expect(host.textContent).toContain(NO_RULES);
    await act(async () => button("My trades")!.click());
    await settle();
    expect(host.textContent).toContain("No closed trades yet.");
  });

  it("server unreachable: a calm line and 'Try again', which asks again", async () => {
    let fail = true;
    sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string } }) =>
      m.type === "status" ? status : fail ? { ok: false, error: "down" } : { ok: true, data: m.call?.kind === "rules" ? { note: null, rules: [] } : { note: null, trades: [] } },
    );
    await render();
    await act(async () => button("Record")!.click());
    await settle();
    expect(host.querySelector("[role=alert]")?.textContent).toContain(UNREACHABLE);
    fail = false;
    await act(async () => button("Try again")!.click());
    await settle();
    expect(host.querySelector("[role=alert]")).toBeNull();
    await act(async () => button("My trades")!.click());
    await settle();
    expect(host.textContent).toContain("No closed trades yet.");
  });

  it("rows: strength pill, short title, 30-day fires; trades with result %, severe badge, sparkline and 'since you left'", async () => {
    const rule = { id: "r1", when: ["open"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause", traderWords: "", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
    const H = 3_600_000;
    const spark = { points: [0, 1, 2, 3, 4].map((i) => ({ t: i * H, p: 100 + i })), openAt: 0, closeAt: 2 * H, sinceExitPct: 2 };
    sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string } }) => {
      if (m.type === "status") return status;
      const k = m.call?.kind;
      if (k === "rules") return { ok: true, data: { note: null, rules: [{ id: "r1", rule, readback: "Pause me if I open within 15 minutes of a losing close.", backtest: null }] } };
      if (k === "activity") return { ok: true, data: { today: { checked: 0, remind: 0, pause: 0, block: 0 }, last: null, fired: { r1: 3 } } };
      return { ok: true, data: { note: null, trades: [{ id: "t1", asset: "SOL", side: "long", openAt: 0, closeAt: 2 * H, severeLoss: true, liquidated: false, netPnl: -12, movePct: -1.5, spark }] } };
    });
    await render();
    await act(async () => button("Record")!.click());
    await settle();
    expect(host.textContent).toContain("1 rule · 1 pause");
    expect(host.textContent).toContain("Cooldown 15 min after a loss");
    expect(host.textContent).toContain("3× · 30 d");
    // Hover tooltip + aria-label spell it out; the label is plain text, not a button.
    const label = [...host.querySelectorAll("span")].find((e) => e.textContent === "3× · 30 d")!;
    expect(label.getAttribute("title")).toBe("Fired 3 times in the last 30 days");
    expect(label.getAttribute("aria-label")).toBe("Fired 3 times in the last 30 days");
    await act(async () => button("My trades")!.click());
    await settle();
    expect(host.textContent).toContain("severe loss");
    expect(host.textContent).toContain("−1.5%");
    // Same wording and colour logic as the replay: a long, price +2% after the exit = it would have helped (amber).
    const note = [...host.querySelectorAll("span")].find((e) => e.textContent === "Price +2.0% after you left · you'd have gained")!;
    expect(note).toBeTruthy();
    expect(note.className).toContain("text-amber-700");
    expect(host.querySelector("polyline")).toBeTruthy();
  });

  it("a rule's detail shows the trader's own words under 'Why I set this' (the only place they appear)", async () => {
    const rule = { id: "r1", when: ["open"], if: [{ fact: "cooldown_min", op: "<", value: 15 }], then: "pause", traderWords: "I revenge trade after losses", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" };
    sendMessage.mockImplementation(async (m: { type: string; call?: { kind: string } }) => {
      if (m.type === "status") return status;
      if (m.call?.kind === "rules") return { ok: true, data: { note: null, rules: [{ id: "r1", rule, readback: "Make me pause if the time since my last losing trade closed is below 15 min.", backtest: null }] } };
      if (m.call?.kind === "activity") return { ok: true, data: { today: { checked: 0, remind: 0, pause: 0, block: 0 }, last: null, fired: {} } };
      return { ok: true, data: { note: null, trades: [] } };
    });
    await render();
    await act(async () => button("Record")!.click());
    await settle();
    const why = host.querySelector("[data-testid=why-i-set-this]");
    expect(why?.textContent).toContain("Why I set this");
    expect(why?.textContent).toContain("“I revenge trade after losses”");
  });
});
