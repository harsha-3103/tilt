// The demo's scenarios, as data for the REAL checker. Each builds wallet transaction bytes from a REAL
// Jupiter transaction (amounts and prices changed in place, so the real decoder reads them) and a
// made-up account around it, then hands both to the same decide() the doorway uses on jup.ag.
// Nothing here is signed or sent: the bytes only ever go to decide().
//
// Shorts have no real transaction fixture yet: the custom ticket builds those as an already-decoded
// transaction (decideDecoded) and says so ("simulated").
import { JUPITER_USD_SCALE, positionPdas, receiptsByFact, type DecodedTx, type Findings, type EngineInputs, type FactPosition, type RawInstruction } from "@tilt/core";
import { decide, decideDecoded, type Decision } from "../decide";
import type { DoorwayContext } from "../messages";
import type { PassBook } from "../pass";
import { DEMO_PAGE_RULES, DEMO_SCENARIO_RULES } from "@tilt/core/demo-rules";

/** Every rule the demo page checks: the demo trader's six, plus the scenario library's extra four. */
export const DEMO_ALL_RULES = [...DEMO_PAGE_RULES, ...DEMO_SCENARIO_RULES];
import TXS from "@tilt/core/demo/txs.json";
import FINDINGS from "@tilt/core/demo/findings.json";

/** Market weather per asset, as GET /v1/weather sends it (or the bundled snapshot). */
export interface DemoAsset {
  price: number;
  hourAt: number;
  volatility: string | null;
  trend: string | null;
  mood: string | null;
  sigma: number | null;
}
export interface DemoMarket {
  /** "live" = from /v1/weather just now; "snapshot" = bundled with the page. */
  from: "live" | "snapshot";
  /** When the data is from (the newest hour), ms. */
  at: number;
  assets: Record<string, DemoAsset>;
}

export const DEMO_ACCOUNT_USD = 5_000;
/** The synthetic trader's receipts (its record has one planted pattern: T1 cooldown). Built once, as the background does per sync. */
export const DEMO_RECEIPTS = receiptsByFact(FINDINGS.findings as unknown as Findings);
const MIN = 60_000;

// ---------- byte patching (fixed-size fields only: the message layout never changes) ----------
type Patchable = (typeof TXS)[keyof typeof TXS];
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function writeU64(b: Uint8Array, at: number, v: number) {
  let x = BigInt(Math.round(v));
  for (let i = 0; i < 8; i++, x >>= 8n) b[at + i] = Number(x & 0xffn);
}
const USD = JUPITER_USD_SCALE; // Jupiter's USD fields have 6 decimals
const SOL = 1e9; // SOL has 9 decimals

/** The real open (SOL long, SOL collateral) with a new size and collateral. */
export function openTx(sizeUsd: number, collateralUsd: number, solPrice: number): Uint8Array {
  const t = TXS.open as Patchable;
  const b = fromB64(t.bytes);
  const d = t.dataOffset; // InstantIncreasePositionParams after the 8-byte discriminator
  writeU64(b, d + 8, sizeUsd * USD); // sizeUsdDelta
  if (b[d + 16] !== 1) throw new Error("fixture has no collateralTokenDelta");
  writeU64(b, d + 17, (collateralUsd / solPrice) * SOL); // collateralTokenDelta (Option<u64>: tag, value)
  return b;
}

/** The real move-stop (cancel the old TP/SL + create a new one) with a new trigger price. */
export function moveStopTx(stopPrice: number): Uint8Array {
  const t = TXS.moveStop as Patchable;
  const b = fromB64(t.bytes);
  writeU64(b, t.dataOffset + 24, stopPrice * USD); // InstantCreateTpslParams.triggerPrice
  return b;
}

/** The real set-stop with a new trigger price and size. */
export function setStopTx(stopPrice: number, sizeUsd: number): Uint8Array {
  const t = TXS.setStop as Patchable;
  const b = fromB64(t.bytes);
  writeU64(b, t.dataOffset + 16, sizeUsd * USD); // sizeUsdDelta
  writeU64(b, t.dataOffset + 24, stopPrice * USD); // triggerPrice
  b[t.dataOffset + 32] = 0; // triggerAboveThreshold = false: below price on a long = a stop
  return b;
}

/** The real close, unchanged (it closes the whole position). */
export const closeTx = (): Uint8Array => fromB64((TXS.close as Patchable).bytes);

// ---------- the demo trader ----------
export interface DemoSetup {
  market: DemoMarket;
  now: number;
  /** Minutes since the last losing close. */
  lastLossMinAgo: number;
  positions: FactPosition[];
  /** Losing trades closed today, and their net result (default: 1 loss, -$60). */
  today?: { lossesToday: number; realisedUsd: number };
  /** Opening sizes of earlier trades (for "size vs my usual"). Absent = unknown. */
  previousOpenings?: number[];
  /** SOL price about an hour ago (for "chase score"). Absent = unknown. */
  sol60mAgo?: number;
  /** Replaces SOL's market weather (made-up conditions for one scenario). */
  solWeather?: Partial<DemoAsset>;
}

export function demoPageContext(s: DemoSetup): DoorwayContext {
  const engine: EngineInputs = {
    weather: Object.fromEntries(
      Object.entries(s.market.assets).map(([a, raw]) => {
        const w = a === "SOL" && s.solWeather ? { ...raw, ...s.solWeather } : raw;
        return [a, { volatility: w.volatility, trend: w.trend, mood: w.mood, sigma: w.sigma, hourAt: w.hourAt }];
      }),
    ) as EngineInputs["weather"],
    lastLosingCloseAt: s.now - s.lastLossMinAgo * MIN,
    dayStart: { accountValueUsd: DEMO_ACCOUNT_USD, firstSeenAt: s.now - 6 * 60 * MIN },
    ...(s.previousOpenings ? { previousOpenings: s.previousOpenings } : {}),
    ...(s.sol60mAgo ? { price60mAgo: { SOL: { price: s.sol60mAgo, at: s.now - 60 * MIN, source: "1m" as const } } } : {}),
  };
  return {
    state: "ok",
    accountValueUsd: DEMO_ACCOUNT_USD,
    prices: Object.fromEntries(Object.entries(s.market.assets).map(([a, w]) => [a, w.price])),
    today: { lossesToday: s.today?.lossesToday ?? 1, lastLossAt: s.now - s.lastLossMinAgo * MIN, realisedUsd: s.today?.realisedUsd ?? -60 },
    positions: s.positions,
    engine,
    rules: DEMO_ALL_RULES,
    receipts: DEMO_RECEIPTS,
    sentAt: s.now,
  };
}

// ---------- the scenario library ----------
export type ScenarioId = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k";
/** The library's shelves, in the order the page shows them. */
export const SCENARIO_CATEGORIES = ["Revenge & tilt", "Risk & size", "Stops", "Market conditions", "Exits (always allowed)"] as const;
export type ScenarioCategory = (typeof SCENARIO_CATEGORIES)[number];
export interface Scenario {
  id: ScenarioId;
  category: ScenarioCategory;
  title: string;
  /** What the made-up account looks like for this one. */
  setup: string;
  expected: "pause" | "block" | "remind" | "pass";
  /** Which real Jupiter transaction it's built from. */
  source: string;
  /** Exits and tighter stops: the page shows "<APP_NAME> never stops an exit or a tighter stop". */
  exit?: true;
  build(market: DemoMarket, now: number): { txs: Uint8Array[]; ctx: DoorwayContext };
}

const solPrice = (m: DemoMarket) => {
  const p = m.assets.SOL?.price;
  if (!p) throw new Error("no SOL price in the market data");
  return p;
};
/** A SOL long that's losing: entered 8% above today's price. */
const losingLong = (p: number, stopPrice: number): FactPosition => ({ asset: "SOL", side: "long", sizeUsd: 500, collateralUsd: 100, entryPrice: p * 1.08, stopPrice });
// Each scenario shows ONE rule. The live market can be "high volatility + extreme fear" (it was, 16 Dec), which
// would also fire the market rule on every open and turn a Reminder into a Pause. So scenarios run on calm SOL
// weather unless they set their own (k). The custom ticket (runTicket) still uses the live market.
const CALM_SOL: Partial<DemoAsset> = { volatility: "normal", mood: "neutral" };
const setupFor = (market: DemoMarket, now: number, lastLossMinAgo: number, positions: FactPosition[], extra: Partial<DemoSetup> = {}) =>
  demoPageContext({ market, now, lastLossMinAgo, positions, ...extra, solWeather: { ...CALM_SOL, ...extra.solWeather } });
/** A stop 5% under price, sent with the open: keeps "no stop" out of scenarios about something else. */
const withStop = (sizeUsd: number, collateralUsd: number, p: number) => [openTx(sizeUsd, collateralUsd, p), setStopTx(p * 0.95, sizeUsd)];

export const SCENARIOS: Scenario[] = [
  {
    id: "a",
    category: "Revenge & tilt",
    title: "Open a 10x long 5 minutes after a loss",
    setup: "$100 collateral, $1,000 long on SOL. Your last losing trade closed 5 minutes ago.",
    expected: "pause",
    source: "open-2D41JoPR",
    build: (m, now) => ({ txs: [openTx(1_000, 100, solPrice(m))], ctx: setupFor(m, now, 5, []) }),
  },
  {
    id: "b",
    category: "Risk & size",
    title: "Open a position risking 7% of the account",
    setup: "$350 collateral, 10x: a $3,500 long on SOL, with a stop 10% below price sent along with the open. Hitting it costs about $354 (7% of $5,000).",
    expected: "pause",
    source: "open-2D41JoPR + set-stop-5HDYvnif",
    // Open and stop in one request (a batch), as the custom ticket sends them: the stop counts at open.
    build: (m, now) => {
      const p = solPrice(m);
      return { txs: [openTx(3_500, 350, p), setStopTx(p * 0.9, 3_500)], ctx: setupFor(m, now, 180, []) };
    },
  },
  {
    id: "c",
    category: "Stops",
    title: "Open with no stop",
    setup: "$50 collateral, 2x long on SOL, no stop. Last loss 3 hours ago.",
    expected: "remind",
    source: "open-2D41JoPR",
    build: (m, now) => ({ txs: [openTx(100, 50, solPrice(m))], ctx: setupFor(m, now, 180, []) }),
  },
  {
    id: "d",
    category: "Stops",
    title: "Widen the stop while losing",
    setup: "Your SOL long is 8% under water. Stop moves from 5% to 10% below today's price.",
    expected: "block",
    source: "move-stop-2H2N4sZy",
    build: (m, now) => {
      const p = solPrice(m);
      return { txs: [moveStopTx(p * 0.9)], ctx: setupFor(m, now, 180, [losingLong(p, p * 0.95)]) };
    },
  },
  {
    id: "e",
    category: "Revenge & tilt",
    title: "Add to a losing position",
    setup: "Your SOL long is 8% under water. You add $100 more ($50 collateral).",
    expected: "block",
    source: "open-2D41JoPR",
    build: (m, now) => {
      const p = solPrice(m);
      return { txs: [openTx(100, 50, p)], ctx: setupFor(m, now, 180, [losingLong(p, p * 0.95)]) };
    },
  },
  {
    id: "f",
    category: "Exits (always allowed)",
    title: "Close a position",
    setup: "Your SOL long is 8% under water, 5 minutes after another loss. You close it.",
    expected: "pass",
    source: "close-9W5ggXPE",
    exit: true,
    build: (m, now) => ({ txs: [closeTx()], ctx: setupFor(m, now, 5, [losingLong(solPrice(m), solPrice(m) * 0.95)]) }),
  },
  {
    id: "g",
    category: "Exits (always allowed)",
    title: "Tighten a stop",
    setup: "Your SOL long is 8% under water. Stop moves from 10% to 5% below today's price.",
    expected: "pass",
    source: "move-stop-2H2N4sZy",
    exit: true,
    build: (m, now) => {
      const p = solPrice(m);
      return { txs: [moveStopTx(p * 0.95)], ctx: setupFor(m, now, 5, [losingLong(p, p * 0.9)]) };
    },
  },
  {
    id: "h",
    category: "Revenge & tilt",
    title: "Third trade after 2 losses today",
    setup: "Two losing trades today, $220 down (4.4% of $5,000). The last one closed 90 minutes ago. A $1,000 SOL long with a stop.",
    expected: "pause",
    source: "open-2D41JoPR + set-stop-5HDYvnif",
    build: (m, now) => ({ txs: withStop(1_000, 100, solPrice(m)), ctx: setupFor(m, now, 90, [], { today: { lossesToday: 2, realisedUsd: -220 } }) }),
  },
  {
    id: "i",
    category: "Risk & size",
    title: "3x your usual size",
    setup: "Your last 19 openings were about $300. This one is $1,000 (3.3x), with a stop.",
    expected: "pause",
    source: "open-2D41JoPR + set-stop-5HDYvnif",
    build: (m, now) => ({ txs: withStop(1_000, 100, solPrice(m)), ctx: setupFor(m, now, 180, [], { previousOpenings: Array.from({ length: 19 }, (_, i) => 280 + (i % 5) * 10) }) }),
  },
  {
    id: "j",
    category: "Market conditions",
    title: "Chase a fast pump",
    setup: "SOL jumped 5% in the last hour, far beyond its usual hourly move. You open a long, with a stop.",
    expected: "pause",
    source: "open-2D41JoPR + set-stop-5HDYvnif",
    build: (m, now) => {
      const p = solPrice(m);
      return { txs: withStop(500, 50, p), ctx: setupFor(m, now, 180, [], { sol60mAgo: p / 1.05, solWeather: { sigma: 0.008 } }) };
    },
  },
  {
    id: "k",
    category: "Market conditions",
    title: "Open in high volatility and extreme fear",
    setup: "Made-up conditions for this one: SOL volatility high, market mood extreme fear. A small long, with a stop.",
    expected: "pause",
    source: "open-2D41JoPR + set-stop-5HDYvnif",
    build: (m, now) => ({ txs: withStop(300, 60, solPrice(m)), ctx: setupFor(m, now, 180, [], { solWeather: { volatility: "high", mood: "extreme_fear" } }) }),
  },
];

export function runScenario(s: Scenario, market: DemoMarket, passes: PassBook, now: number): { decision: Decision; ctx: DoorwayContext } {
  const { txs, ctx } = s.build(market, now);
  return { decision: decide(txs, ctx, passes, now), ctx };
}

// ---------- the custom ticket ----------
export interface Ticket {
  side: "long" | "short";
  sizeUsd: number;
  leverage: number;
  /** Optional stop price. */
  stopPrice?: number;
}

/** A made-up owner for simulated shorts (no real wallet). Any 32 bytes make a valid address for this. */
const SIM_OWNER = "Demo1111111111111111111111111111111111111111";
const PERPS = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";

export function runTicket(t: Ticket, market: DemoMarket, passes: PassBook, now: number): { decision: Decision; ctx: DoorwayContext; simulated: boolean } {
  const p = solPrice(market);
  const collateralUsd = t.sizeUsd / t.leverage;
  const ctx = demoPageContext({ market, now, lastLossMinAgo: 180, positions: [] });
  if (t.side === "long") {
    const txs = [openTx(t.sizeUsd, collateralUsd, p)];
    if (t.stopPrice !== undefined) txs.push(setStopTx(t.stopPrice, t.sizeUsd));
    return { decision: decide(txs, ctx, passes, now), ctx, simulated: false };
  }
  // Short: no real short transaction yet, so the decoded form is built directly (skips decode).
  const position = positionPdas(SIM_OWNER).find((x) => x.asset === "SOL" && x.side === "short" && x.collateral === "USDC")!.address;
  const ix = (name: string, params: Record<string, unknown>): RawInstruction => ({ program: PERPS, name, args: { params }, accounts: { owner: SIM_OWNER, position } });
  const ixs = [ix("instantIncreasePosition", { side: "Short", sizeUsdDelta: String(Math.round(t.sizeUsd * USD)), collateralTokenDelta: String(Math.round(collateralUsd * USD)) })];
  const txs: DecodedTx[] = [{ version: 0, feePayer: SIM_OWNER, instructions: ixs }];
  if (t.stopPrice !== undefined)
    txs.push({ version: 0, feePayer: SIM_OWNER, instructions: [ix("instantCreateTpsl", { triggerPrice: String(Math.round(t.stopPrice * USD)), triggerAboveThreshold: true, sizeUsdDelta: String(Math.round(t.sizeUsd * USD)) })] });
  return { decision: decideDecoded(txs, ctx, passes, now), ctx, simulated: true };
}
