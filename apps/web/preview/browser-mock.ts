// DEV ONLY: a fake `browser` for the UI preview. Answers the popup's messages with the demo trader's
// made-up data (packages/core/demo), so every screen can be looked at without the extension.
import { backtestRule, readback, type Rule } from "@tilt/core";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import HISTORY from "@tilt/core/demo/history.json";
import type { ReplayChart } from "@tilt/core/trade-replay";

const q = new URLSearchParams(location.search);
const state = q.get("state");
const now = Date.now();
const replays = HISTORY.replays as unknown as ReplayChart[];
const fresh = (min: number) => ({
  updatedAt: now - min * 60_000,
  source: "CoinGecko" as const,
  status: "usable" as const,
  parts: { price: { at: now - min * 60_000, limitMs: 600_000, ok: true }, weather: { at: now - min * 60_000, limitMs: 7_200_000, ok: true } },
});

function answer(m: { type: string; call?: { kind: string; id?: string } }): unknown {
  if (m.type === "status") {
    if (state === "loading") return new Promise(() => {});
    if (state === "signedout") return { demo: false };
    return {
      wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      demo: false,
      activeRules: state === "norules" ? 0 : (DEMO_PAGE_RULES as Rule[]).length,
      lastSyncAt: now - 10_000,
      freshness: { SOL: fresh(1), ETH: fresh(2), BTC: fresh(1) },
      conditions: {
        fearGreed: "Extreme Fear",
        assets: {
          SOL: { volatility: "normal", trend: "down", mood: "fear" },
          ETH: { volatility: "normal", trend: "ranging", mood: "fear" },
          BTC: { volatility: "high", trend: "down", mood: "extreme_fear" },
        },
      },
    };
  }
  if (m.type === "record") {
    const c = m.call!;
    if (c.kind === "rules")
      return { ok: true, data: { note: null, rules: state === "norules" ? [] : (DEMO_PAGE_RULES as Rule[]).map((r) => ({ id: r.id, rule: r, readback: readback(r), backtest: backtestRule(r, HISTORY.trades as never) })) } };
    if (c.kind === "trades")
      return {
        ok: true,
        data: {
          note: null,
          trades: replays.map((r, i) => {
            const pts = r.prices.filter((p) => p.t >= r.openAt - 3_600_000 && p.t <= r.closeAt + 72 * 3_600_000);
            const exit = r.events.find((e) => e.kind === "exit")?.price ?? 1;
            const entry = r.events.find((e) => e.kind === "entry")?.price ?? 1;
            const last = pts.at(-1)?.p ?? exit;
            return {
              id: r.tradeId, asset: r.asset, side: r.side, openAt: r.openAt, closeAt: r.closeAt, severeLoss: i % 3 === 0, liquidated: false,
              netPnl: i % 2 ? 42.5 : -118.2,
              movePct: Math.round(((exit - entry) / entry) * 1000 * (r.side === "short" ? -1 : 1)) / 10,
              ...(i === 2 ? {} : { spark: { points: pts.filter((_, j) => j % 3 === 0), openAt: r.openAt, closeAt: r.closeAt, sinceExitPct: Math.round(((last - exit) / exit) * 1000) / 10 } }),
            };
          }),
        },
      };
    if (c.kind === "replay") return { ok: true, data: replays.find((r) => r.tradeId === c.id) };
    if (c.kind === "activity")
      return {
        ok: true,
        data: {
          today: { checked: 4, remind: 1, pause: 1, block: 1 },
          last: { verdict: "block", what: "a stop move on SOL", at: now - 2 * 24 * 3_600_000 },
          fired: Object.fromEntries((DEMO_PAGE_RULES as Rule[]).map((r, i) => [r.id, [3, 1, 0, 2, 5, 0][i % 6]])),
        },
      };
    return { ok: false, error: "unknown call" };
  }
  if (m.type === "coach") {
    const c = m.call!;
    if (c.kind === "history") return { ok: true, data: { messages: [] } };
    if (c.kind === "starter-pack") return { ok: true, data: { cards: [] } };
    if (c.kind === "send") {
      const rule = (DEMO_PAGE_RULES as Rule[])[0]!;
      const card = {
        id: "preview-card", kind: "new", rule, options: ["remind", "pause", "block"], selected: "remind", ceiling: "block", capped: false,
        readbacks: { remind: "Remind me if I open within 15 minutes of a losing close.", pause: "Pause me if I open within 15 minutes of a losing close.", block: "Block me if I open within 15 minutes of a losing close." },
        why: "13 of your 17 quick re-entries ended in a severe loss.",
        backtest: backtestRule(rule, HISTORY.trades as never),
      };
      return new Promise((res) => setTimeout(() => res({ ok: true, data: { reply: "Your quick re-entries after a loss stand out. A short **cooldown** would have skipped most of them.", cards: [card] } }), 600));
    }
    return { ok: true, data: {} };
  }
  return { demo: false };
}

export const browser = {
  runtime: {
    sendMessage: async (m: never) => answer(m),
    getURL: (p: string) => p,
  },
  tabs: { create: async () => {} },
  windows: { getCurrent: async () => ({ id: 1 }) },
  storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
};
