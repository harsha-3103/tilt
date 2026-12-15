// Background service worker. It holds the session token (the page never sees it) and:
//   - takes the session from the Connect page (onMessageExternal, our server's origin only)
//   - syncs GET /v1/context when it starts, every 60 s, when a jup.ag tab loads, and when the popup
//     opens with nothing fresh. The sync needs ONLY /v1/context: newer endpoints (the coach, the
//     Record tab) are called on demand by their own tab, so an older server that lacks them can
//     never stop rules, positions or market data from syncing.
//   - hands the context to every jup.ag tab (through the bridge)
//   - POSTs every verdict the doorway reports to /v1/verdicts
//   - in Demo mode, serves the made-up demo context instead (lib/demo.ts) and sends nothing
import { defineBackground } from "wxt/utils/define-background";
import { browser } from "wxt/browser";
import { APP_NAME, type FactPosition } from "@tilt/core";
import { CONNECT_PATH, SERVER_URL } from "@tilt/core/config";
import { demoContext } from "../lib/demo";
import { JUP_MATCHES, type CoachAnswer, type CoachCall, type DoorwayContext, type RecordCall, type ExternalMessage, type RuntimeMessage, type Status } from "../lib/messages";
import { coachCall, recordCall, fetchContext, fetchMe, fetchWeather, postVerdict, ServerError, SignedOutError, signOutOnServer } from "../lib/server";
import { timeZone, toDoorwayContext, withLocalPositions, type LocalPositions } from "../lib/sync";
import type { VerdictReport } from "../lib/verdict-report";
import type { Conditions } from "../lib/conditions";
import { DEMO_ACTIVITY } from "../lib/demo";
import { CONTEXT_ALARM_MINUTES, DEMO_MARKET_REFRESH_MS, DEMO_WEATHER_TIMEOUT_MS, MAX_CONTEXT_AGE_MS, MAX_QUEUED_VERDICTS, MIN_REFRESH_GAP_MS } from "../lib/config";

const ALARM = "sync-context";

// ---- storage ----
// local   = survives browser restarts: the session, the Demo switch, verdicts not sent yet.
// session = cleared on browser restart / extension reload: caches.
interface Session {
  token: string;
  wallet: string;
}
interface ServerCache {
  context: DoorwayContext;
  /** When the fetch started: decides whether a local position update is newer (lib/sync.ts). */
  fetchStartedAt: number;
  lastSyncAt: number;
  activeRules: number;
  freshness?: Status["freshness"];
}
interface DemoMarketCache {
  /** When we asked (success or not): limits how often we ask. */
  askedAt: number;
  freshness?: Status["freshness"];
  prices?: Record<string, number>;
  conditions?: Conditions;
}
interface DemoState {
  startedAt: number;
  positions: FactPosition[];
}
interface Stored {
  session?: Session;
  demoMode?: boolean;
  verdictQueue?: VerdictReport[];
  /** Whose verdicts are queued: kept across a sign-out/reconnect of the SAME wallet, dropped for another. */
  queueWallet?: string;
}
interface Cached {
  server?: ServerCache;
  /** Why the last sync failed; cleared by the next one that works. Kept even before any sync worked. */
  syncError?: string;
  /** Demo mode: the last answer from the public GET /v1/weather, for the popup's market rows. */
  demoMarket?: DemoMarketCache;
  local?: LocalPositions;
  demo?: DemoState;
}

const getLocal = () => browser.storage.local.get(null) as Promise<Stored>;
const getCached = () => browser.storage.session.get(null) as Promise<Cached>;

async function demoState(): Promise<DemoState> {
  const { demo } = await getCached();
  if (demo) return demo;
  const fresh: DemoState = { startedAt: Date.now(), positions: [] }; // demo: no open positions at start
  await browser.storage.session.set({ demo: fresh });
  return fresh;
}

// ---- the context every jup.ag tab gets ----
async function currentContext(): Promise<DoorwayContext> {
  const now = Date.now();
  const { session, demoMode } = await getLocal();
  if (demoMode) {
    const s = await demoState();
    return demoContext(s.positions, s.startedAt, now);
  }
  const { server, local } = await getCached();
  // Signed out, or the first sync hasn't answered yet: no rules, so nothing is held up.
  // Signed out, or the first sync hasn't answered yet: no rules. The doorway lets trades through
  // and SAYS it didn't check them (lib/unchecked.ts), never silently.
  if (!session) return { state: "signed-out", rules: [], sentAt: now };
  if (!server) return { state: "syncing", rules: [], sentAt: now };

  let ctx = withLocalPositions(server.context, server.fetchStartedAt, local).context;
  if (now - server.lastSyncAt > MAX_CONTEXT_AGE_MS) {
    // Server unreachable for a while: keep rules and positions, drop the fast-moving numbers,
    // so rules needing them are skipped instead of judged on old prices.
    ctx = { ...ctx, prices: undefined, tokenPrices: undefined, market: undefined, accountValueUsd: undefined };
  }
  return ctx;
}

async function pushToAllTabs() {
  const msg: RuntimeMessage = { type: "context", context: await currentContext() };
  for (const tab of await browser.tabs.query({ url: JUP_MATCHES })) {
    if (tab.id !== undefined) browser.tabs.sendMessage(tab.id, msg).catch(() => {}); // tab without our bridge yet
  }
}

// ---- sync with the server ----
let inFlight: Promise<void> | undefined;
let lastStart = 0;

/** Fetch /v1/context (at most one at a time), store it, push it to the tabs. */
function refresh(force = true): Promise<void> {
  if (inFlight) return inFlight;
  if (!force && Date.now() - lastStart < MIN_REFRESH_GAP_MS) return Promise.resolve();
  lastStart = Date.now();
  inFlight = doRefresh().finally(() => (inFlight = undefined));
  return inFlight;
}

async function doRefresh() {
  const { session, demoMode } = await getLocal();
  if (demoMode || !session) return pushToAllTabs();
  const started = Date.now();
  try {
    const body = await fetchContext(session.token, timeZone());
    const fetched = Date.now();
    const context = toDoorwayContext(body, fetched);
    const { local } = await getCached();
    const server: ServerCache = { context, fetchStartedAt: started, lastSyncAt: fetched, activeRules: body.rules.length, freshness: body.freshness };
    await browser.storage.session.set({ server });
    await browser.storage.session.remove("syncError");
    // The server has caught up with the last signed trade: its positions are the truth now.
    if (local && !withLocalPositions(context, started, local).keepLocal) await browser.storage.session.remove("local");
  } catch (e) {
    if (e instanceof SignedOutError) {
      await forgetSession();
    } else {
      const error = e instanceof ServerError ? e.message : "server unreachable";
      console.warn(`[${APP_NAME}] sync failed: ${error}`);
      // Stored on its own, not on the cache: the FIRST sync failing must show too, not "…" forever.
      await browser.storage.session.set({ syncError: error });
    }
  }
  await pushToAllTabs();
  void flushVerdicts();
}

async function forgetSession() {
  // The verdict queue stays (with queueWallet): reconnecting the same wallet sends it. 15 Dec: a
  // reconnect wiped the queue, so the record of two trades was lost.
  await browser.storage.local.remove(["session"]);
  await browser.storage.session.remove(["server", "local", "syncError"]);
}

// ---- verdicts ----
// Queued in storage first, so a verdict made while the server is down (or the worker goes to
// sleep mid-request) is sent on the next sync instead of lost. One flush at a time.
let queueLock: Promise<unknown> = Promise.resolve();
const withQueue = <T>(fn: () => Promise<T>) => (queueLock = queueLock.then(fn, fn)) as Promise<T>;

async function reportVerdict(report: VerdictReport) {
  const { session, demoMode } = await getLocal();
  if (demoMode || !session) {
    // Demo verdicts are judged on made-up numbers: they'd only mislead the coach.
    console.log(`[${APP_NAME}] verdict not sent (${demoMode ? "demo mode" : "signed out"}):`, report.verdict, report.choice);
    return;
  }
  await withQueue(async () => {
    const { verdictQueue = [] } = await getLocal();
    await browser.storage.local.set({ verdictQueue: [...verdictQueue, report].slice(-MAX_QUEUED_VERDICTS), queueWallet: session.wallet });
  });
  await flushVerdicts();
}

function flushVerdicts() {
  return withQueue(async () => {
    const { session, verdictQueue = [] } = await getLocal();
    if (!session) return;
    let sent = 0;
    for (const report of verdictQueue) {
      try {
        await postVerdict(session.token, report);
      } catch (e) {
        if (e instanceof SignedOutError) return forgetSession();
        // The server refused this one as invalid: retrying won't help, so drop it and say why.
        if (e instanceof ServerError && e.status >= 400 && e.status < 500) console.warn(`[${APP_NAME}] verdict refused: ${e.message}`);
        else break; // network or server error: keep it and the rest for the next sync
      }
      sent++;
    }
    if (sent) await browser.storage.local.set({ verdictQueue: verdictQueue.slice(sent) });
  });
}

// ---- popup ----
// Demo mode still shows REAL market data in the popup: the public GET /v1/weather (no token, no user
// data), asked at most every DEMO_MARKET_REFRESH_MS. A failure leaves the rows as they were ("never").
let marketInFlight: Promise<DemoMarketCache> | undefined;
function demoMarket(): Promise<DemoMarketCache> {
  return (marketInFlight ??= (async () => {
    const { demoMarket: cached } = await getCached();
    if (cached && Date.now() - cached.askedAt < DEMO_MARKET_REFRESH_MS) return cached;
    let next: DemoMarketCache = { ...cached, askedAt: Date.now() };
    try {
      const w = await fetchWeather(DEMO_WEATHER_TIMEOUT_MS);
      next = {
        askedAt: next.askedAt,
        freshness: w.freshness,
        prices: Object.fromEntries(Object.entries(w.assets ?? {}).map(([a, v]) => [a, v.price])),
        conditions: { assets: Object.fromEntries(Object.entries(w.assets ?? {}).map(([a, v]) => [a, { volatility: v.volatility ?? null, trend: v.trend ?? null, mood: v.mood ?? null }])) },
      };
    } catch (e) {
      console.warn(`[${APP_NAME}] demo market data: ${e instanceof Error ? e.message : "server unreachable"}`);
    }
    await browser.storage.session.set({ demoMarket: next });
    return next;
  })().finally(() => (marketInFlight = undefined)));
}

async function status(): Promise<Status> {
  const { session, demoMode } = await getLocal();
  const { server, syncError } = await getCached();
  // Only when the rows are shown (signed in); signed out, the popup has no market rows.
  const market = demoMode && session ? await demoMarket() : undefined;
  // The popup is open and has nothing fresh to show (e.g. right after the extension was reloaded,
  // which empties the cache): sync now instead of waiting for the alarm. refresh() limits how often.
  if (session && !demoMode && (!server || Date.now() - server.lastSyncAt > MAX_CONTEXT_AGE_MS)) void refresh(false);
  return {
    wallet: session?.wallet,
    demo: demoMode === true,
    activeRules: session ? server?.activeRules : undefined,
    lastSyncAt: session ? server?.lastSyncAt : undefined,
    error: session ? syncError : undefined,
    freshness: demoMode ? market?.freshness : session ? server?.freshness : undefined,
    ...(demoMode && market?.prices ? { prices: market.prices } : {}),
    conditions: demoMode ? market?.conditions : session ? serverConditions(server?.context) : undefined,
  };
}

/** The Status tab's market line, from the weather and fear & greed the last sync brought. */
function serverConditions(ctx: DoorwayContext | undefined): Conditions | undefined {
  const weather = ctx?.engine?.weather;
  if (!weather && !ctx?.market?.fearGreed) return undefined;
  return {
    fearGreed: ctx?.market?.fearGreed?.label,
    assets: Object.fromEntries(Object.entries(weather ?? {}).map(([a, w]) => [a, { volatility: w.volatility, trend: w.trend, mood: w.mood }])),
  };
}

async function signOut() {
  const { session } = await getLocal();
  if (session) await signOutOnServer(session.token).catch(() => {}); // offline: the token still expires in 7 days
  await forgetSession();
  await pushToAllTabs();
}

// ---- the coach and the Record tab: the popup asks, the background adds the token ----
const coach = async (c: CoachCall) => {
  const r = await authed("Connect your wallet to use the coach.", (token) => coachCall(token, c, timeZone()));
  // A rule was just saved: sync now, so jup.ag checks it on the very next trade (and the popup's count updates).
  if (r.ok && (c.kind === "confirm" || c.kind === "starter-pack-add")) void refresh();
  return r;
};
const record = async (c: RecordCall): Promise<CoachAnswer> => {
  // Demo mode: the Status tab's activity is made up (and says so), like the rest of Demo mode.
  if (c.kind === "activity" && (await getLocal()).demoMode) return { ok: true, data: DEMO_ACTIVITY(Date.now()) };
  const r = await authed("Connect your wallet to see your record.", (token) => recordCall(token, c));
  // A rule was turned off, back on, or deleted: sync now, so jup.ag follows on the very next trade.
  if (r.ok && c.kind.startsWith("rule-")) void refresh();
  return r;
};

async function authed(signedOut: string, run: (token: string) => Promise<unknown>): Promise<CoachAnswer> {
  const { session } = await getLocal();
  if (!session) return { ok: false, error: signedOut };
  try {
    return { ok: true, data: await run(session.token) };
  } catch (e) {
    if (e instanceof SignedOutError) {
      await forgetSession();
      return { ok: false, error: "Your session ended. Connect again." };
    }
    return { ok: false, error: e instanceof ServerError ? e.message : "Couldn't reach the server." };
  }
}

// ---- the Connect page hands over a session ----
const SERVER_ORIGIN = new URL(SERVER_URL).origin;

async function acceptSession(token: string): Promise<{ ok: true; wallet: string } | { ok: false; error: string }> {
  try {
    // Ask the server whose token this is, rather than trusting what the page says.
    const { wallet } = await fetchMe(token);
    // Same wallet as the queued verdicts: keep them (sent on the next sync). Another wallet: drop them.
    const { queueWallet } = await getLocal();
    await browser.storage.local.set({ session: { token, wallet } satisfies Session, ...(queueWallet === wallet ? {} : { verdictQueue: [], queueWallet: wallet }) });
    await browser.storage.session.remove(["server", "local", "syncError"]); // the previous wallet's data
    void refresh();
    return { ok: true, wallet };
  } catch (e) {
    return { ok: false, error: e instanceof SignedOutError ? "The server didn't accept this session." : "Couldn't reach the server." };
  }
}

export default defineBackground(() => {
  // Only when missing: create() replaces an existing alarm and restarts its clock, so a worker that
  // keeps restarting would otherwise push the next sync back every time.
  void browser.alarms.get(ALARM).then(async (a) => {
    if (!a) await browser.alarms.create(ALARM, { periodInMinutes: CONTEXT_ALARM_MINUTES });
  });
  browser.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) void refresh();
  });
  // A (re)started worker syncs right away: reloading the extension empties the session cache.
  void refresh(false);

  browser.runtime.onMessageExternal.addListener((raw, sender, sendResponse) => {
    // The manifest lets only our server's pages reach us; check the exact origin and page anyway.
    const fromConnect = sender.origin === SERVER_ORIGIN && sender.url?.startsWith(`${SERVER_ORIGIN}${CONNECT_PATH}`);
    const msg = raw as ExternalMessage;
    if (!fromConnect || msg?.type !== "session" || typeof msg.token !== "string") return false;
    acceptSession(msg.token).then(sendResponse);
    return true; // keeps the channel open for the async answer
  });

  browser.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const msg = raw as RuntimeMessage;
    switch (msg.type) {
      case "get-context":
        // A jup.ag tab just loaded: answer with what we have now, and fetch fresh data for it.
        currentContext().then(sendResponse);
        void refresh(false);
        return true;
      case "positions":
        // After a signed trade: use the doorway's positions until the server has caught up.
        (async () => {
          if ((await getLocal()).demoMode) {
            const s = await demoState();
            await browser.storage.session.set({ demo: { ...s, positions: msg.positions } });
          } else {
            await browser.storage.session.set({ local: { positions: msg.positions, at: Date.now() } satisfies LocalPositions });
          }
          await pushToAllTabs();
        })();
        return false;
      case "verdict":
        void reportVerdict(msg.report);
        return false;
      case "status":
        status().then(sendResponse);
        return true;
      case "set-demo":
        browser.storage.local
          .set({ demoMode: msg.demo })
          .then(() => refresh())
          .then(status)
          .then(sendResponse);
        return true;
      case "sign-out":
        signOut().then(status).then(sendResponse);
        return true;
      case "coach":
        coach(msg.call).then(sendResponse);
        return true;
      case "record":
        record(msg.call).then(sendResponse);
        return true;
      default:
        return false;
    }
  });
});
