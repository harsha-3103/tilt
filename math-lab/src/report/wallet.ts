// Stage 2 result for one wallet: history, episodes, checks (reconciliation, entry price, stops), facts.
import { decodePosition } from "../../../packages/core/src/adapters/jupiter/accounts";
import { buildEpisodes, type Episode } from "../core/episodes/episodes";
import { episodeFacts, type EpisodeFacts, type PriceAt } from "../core/facts/episode-facts";
import type { HourRow } from "../core/market/replay";
import { readJson, writeJson } from "../data/cache";
import type { CoinGecko } from "../data/coingecko";
import { minuteCandles, priceAtMinute, type Candle } from "../data/geckoterminal";
import { loadWalletHistory, positionPdas, type Helius, type WalletHistory } from "../data/jupiter";

export const OWNER_WALLET = "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
/** Spec v3 T3: SOL only, Orca SOL/USDC (the deepest pool in the Stage 2 check). */
export const SOL_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
/** The pool's 1-minute history starts about here (probe: data at 180 d back, none at 270 d). */
export const SOL_CANDLES_FROM = Date.UTC(2026, 4, 1);

export interface WalletChecks {
  reconciliation: { episodes: number; maxAbsResidual: number; sumNet: number; sumJupiter: number };
  entryPrice: { compared: number; maxRelDiff: number };
  collateralOnly: { actions: number; lotsCreated: number };
  sideFlips: { count: number; examples: string[] };
  stopOps: Record<string, number>;
  completeness: { episodes: number; complete: number; reasons: Record<string, number> };
  crossCheck?: { walletSignatures: number; perpsInWalletList: number; missingFromPositions: number; note: string };
}

export interface AccountValue {
  walletUsd: number | null;
  perpsEquityUsd: number | null;
  totalUsd: number | null;
  at: number;
  why: string;
}

export interface WalletResult {
  label: string;
  wallet: string;
  isOwner: boolean;
  tz: string;
  tzLabel: string;
  history: Omit<WalletHistory, "txs"> & { txCount: number; failed: number; unreadable: number; firstTx: number | null; lastTx: number | null };
  episodes: Episode[];
  facts: Record<string, EpisodeFacts>;
  checks: WalletChecks;
  accountValue: AccountValue;
  candleCalls: number;
}

/** 1-minute SOL prices, fetched in ~16 h windows and reused. */
export function makeSolPrices(cg: CoinGecko) {
  const windows: Candle[][] = [];
  const need = new Set<number>();
  return {
    want(t: number) {
      if (t >= SOL_CANDLES_FROM) need.add(t);
    },
    async load() {
      for (const t of [...need].sort((a, b) => a - b)) {
        if (windows.some((w) => w.length && w[0]!.t <= t - 3 * 60_000 && w.at(-1)!.t >= t + 3 * 60_000)) continue;
        // Anchor the window on a whole hour after t, so nearby needs share one cached request.
        const before = Math.ceil((t + 4 * 3_600_000) / 3_600_000) * 3600;
        windows.push(await minuteCandles(cg, SOL_POOL, before, "base"));
      }
    },
    at(asset: string, t: number): PriceAt | null {
      if (asset !== "SOL" || t < SOL_CANDLES_FROM) return null;
      for (const w of windows) {
        if (!w.length || t < w[0]!.t - 3 * 60_000 || t > w.at(-1)!.t + 4 * 60_000) continue;
        const p = priceAtMinute(w, t);
        if (p) return { price: p.price, offMs: p.offMs };
      }
      return null;
    },
  };
}

function checks(eps: Episode[], hist: WalletHistory): WalletChecks {
  const closed = eps.filter((e) => e.reconcileResidual !== null);
  const entryDiffs: number[] = [];
  for (const e of eps) for (const a of e.actions) if (a.jupiterEntry && a.entryBefore) entryDiffs.push(Math.abs(a.entryBefore / a.jupiterEntry - 1));
  const collateralOnly = eps.flatMap((e) => e.actions.filter((a) => a.type === "collateral_in" || a.type === "collateral_out"));
  // A side flip: a close on one position account and an open on another in the same transaction.
  const flips: string[] = [];
  const bySig = new Map<string, { closes: Episode[]; opens: Episode[] }>();
  for (const e of eps) {
    const last = e.actions.at(-1);
    const first = e.actions[0];
    if (first?.type === "open") bySig.set(first.signature, { ...(bySig.get(first.signature) ?? { closes: [], opens: [] }), opens: [...(bySig.get(first.signature)?.opens ?? []), e] });
    if (last && (last.type === "close" || last.type === "liquidation")) {
      const cur = bySig.get(last.signature) ?? { closes: [], opens: [] };
      bySig.set(last.signature, { ...cur, closes: [...cur.closes, e] });
    }
  }
  for (const [sig, v] of bySig) if (v.closes.some((c) => v.opens.some((o) => o.asset === c.asset && o.side !== c.side))) flips.push(sig.slice(0, 8));
  const stopOps: Record<string, number> = {};
  for (const e of eps) for (const s of e.stops) stopOps[`${s.op} ${s.kind}`] = (stopOps[`${s.op} ${s.kind}`] ?? 0) + 1;
  const reasons: Record<string, number> = {};
  for (const e of eps) for (const r of e.incompleteWhy) reasons[r] = (reasons[r] ?? 0) + 1;
  return {
    reconciliation: {
      episodes: closed.length,
      maxAbsResidual: closed.reduce((m, e) => Math.max(m, Math.abs(e.reconcileResidual!)), 0),
      sumNet: closed.reduce((s, e) => s + e.netPnl!, 0),
      sumJupiter: closed.reduce((s, e) => s + e.jupiterPnl!, 0),
    },
    entryPrice: { compared: entryDiffs.length, maxRelDiff: entryDiffs.length ? Math.max(...entryDiffs) : 0 },
    collateralOnly: { actions: collateralOnly.length, lotsCreated: 0 },
    sideFlips: { count: flips.length, examples: flips.slice(0, 5) },
    stopOps,
    completeness: { episodes: eps.length, complete: eps.filter((e) => e.complete).length, reasons },
  };
}

/** Live account value = onchain wallet balances (CoinGecko) + perps equity (open positions). */
async function accountValue(cg: CoinGecko, h: Helius, wallet: string, prices: Record<string, number>): Promise<AccountValue> {
  let at = Date.now();
  let walletUsd: number | null = null;
  let why = "";
  try {
    const r = await cg.get<{ data: { attributes: { total_value_usd: string | number } } }>(`/onchain/wallets/${wallet}/balances?networks=solana`);
    walletUsd = Number(r.data.attributes.total_value_usd);
    if (!Number.isFinite(walletUsd)) walletUsd = null;
  } catch (e) {
    why = `wallet balances unavailable: ${String(e).slice(0, 120)}`;
  }
  let perps: number | null = null;
  try {
    const cached = readJson<{ at: number; accounts: ({ data: [string, string] } | null)[] }>(`helius-accounts/${wallet}.json`);
    const pdas = positionPdas(wallet);
    const res = cached ?? { at, accounts: (await h.rpc<{ value: ({ data: [string, string] } | null)[] }>("getMultipleAccounts", [pdas.map((p) => p.address), { encoding: "base64" }])).value };
    if (!cached) writeJson(`helius-accounts/${wallet}.json`, res);
    at = res.at; // positions as of the (cached) fetch, not as of this build
    perps = 0;
    res.accounts.forEach((a, i) => {
      if (!a) return;
      const pos = decodePosition(pdas[i]!.address, Buffer.from(a.data[0], "base64"));
      if (pos.sizeUsd <= 0) return;
      const mark = prices[pos.asset];
      if (!mark) throw new Error(`no price for ${pos.asset}`);
      const pnl = pos.sizeUsd * (pos.side === "long" ? mark / pos.entryPrice - 1 : 1 - mark / pos.entryPrice);
      perps! += pos.collateralUsd + pnl;
    });
  } catch (e) {
    perps = null;
    why += ` perps equity unavailable: ${String(e).slice(0, 120)}`;
  }
  return { walletUsd, perpsEquityUsd: perps, totalUsd: walletUsd !== null && perps !== null ? walletUsd + perps : null, at, why: why.trim() || "ok" };
}

export async function buildWalletResult(
  cg: CoinGecko,
  h: Helius,
  wallet: string,
  label: string,
  market: Record<string, Map<number, HourRow>>,
  prices: Record<string, number>,
  log: (s: string) => void = () => {},
): Promise<WalletResult> {
  const hist = await loadWalletHistory(h, wallet, { log });
  const isOwner = wallet === OWNER_WALLET;
  const eps = buildEpisodes(hist.txs, hist);
  const sol = makeSolPrices(cg);
  const before = cg.stats.real;
  for (const e of eps) {
    sol.want(e.openAt);
    sol.want(e.openAt - 3_600_000);
    for (const w of e.stopWidenings) sol.want(w.t);
  }
  await sol.load();
  const tz = isOwner ? "Asia/Kolkata" : "UTC";
  const historyStart = hist.truncatedBefore;
  const facts: Record<string, EpisodeFacts> = {};
  for (const e of eps) facts[e.id] = episodeFacts(e, eps, { market, priceAt: sol.at, priceFrom: { SOL: SOL_CANDLES_FROM }, tz, historyStart });
  const { txs, ...rest } = hist;
  return {
    label,
    wallet,
    isOwner,
    tz,
    tzLabel: isOwner ? "Asia/Kolkata (owner's timezone)" : "UTC (public wallet: timezone unknown)",
    history: {
      ...rest,
      txCount: txs.length,
      failed: txs.filter((t) => t.failed).length,
      unreadable: txs.filter((t) => t.unreadable).length,
      firstTx: txs[0]?.time ?? null,
      lastTx: txs.at(-1)?.time ?? null,
    },
    episodes: eps,
    facts,
    checks: checks(eps, hist),
    accountValue: await accountValue(cg, h, wallet, prices),
    candleCalls: cg.stats.real - before,
  };
}
