// A wallet's Jupiter Perps history for the record job (Layer 3), read the way the math lab reads it:
// every one of the wallet's 24 Position accounts, all its signatures, each transaction parsed by
// core's parseTx (the lab's parser, parity-checked on 4,526 transactions).
//
// Cap (owner's decision, 12 Dec): the newest 5,000 transactions. Episodes fully inside that window
// are complete; anything older is excluded and the record says "based on the most recent N
// transactions" (episodes that may have started earlier are marked incomplete by buildEpisodes).
//
// Parsed transactions are cached in perps_txs forever: a confirmed transaction never changes, so a
// re-run only fetches what's new. Helius credits: signature pages + one getTransaction per new tx.
import { and, eq, inArray } from "drizzle-orm";
import { MAX_HISTORY_TXS, parseTx, positionPdas, type engine, type HistoryInfo, type RawTx } from "@tilt/core";
import type { Db } from "../db/client";
import { perpsTxs } from "../db/schema";
import type { Rpc } from "./helius";

const PAGE = 1000;
/** Parallel getTransaction calls. Helius's plan allows more; this keeps bursts polite. */
const PARALLEL = 8;

interface SigInfo {
  signature: string;
  slot: number;
  blockTime?: number | null;
}

export interface LoadedHistory {
  txs: engine.InTx[];
  meta: engine.HistoryMeta;
  history: HistoryInfo;
  notes: string[];
}

/**
 * Keep the newest `cap` signatures across all accounts. Returns them oldest first, and the time
 * before which nothing is loaded (null = nothing was cut).
 */
export function capNewest(sigs: SigInfo[], cap: number): { kept: SigInfo[]; truncatedBefore: number | null } {
  const unique = [...new Map(sigs.map((s) => [s.signature, s])).values()].sort((a, b) => a.slot - b.slot);
  if (unique.length <= cap) return { kept: unique, truncatedBefore: null };
  const kept = unique.slice(-cap);
  return { kept, truncatedBefore: (kept[0]!.blockTime ?? 0) * 1000 };
}

export function createWalletHistory(db: Db, rpc: Rpc, cap = MAX_HISTORY_TXS) {
  /** Newest first, until the account's history ends or `cap` signatures are read. */
  async function signatures(address: string): Promise<{ sigs: SigInfo[]; complete: boolean }> {
    const sigs: SigInfo[] = [];
    let before: string | undefined;
    while (sigs.length < cap) {
      const page = await rpc<SigInfo[]>("getSignaturesForAddress", [address, { limit: PAGE, ...(before ? { before } : {}) }]);
      sigs.push(...page);
      if (page.length < PAGE) return { sigs, complete: true };
      before = page.at(-1)!.signature;
    }
    return { sigs, complete: false };
  }

  async function fetchTx(signature: string): Promise<RawTx | null> {
    // Same request as the lab (base64, so core's own decoder reads it).
    return rpc<RawTx | null>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
  }

  return {
    async load(wallet: string): Promise<LoadedHistory> {
      const notes: string[] = [];
      const pdas = positionPdas(wallet);
      const lists = [];
      for (const p of pdas) lists.push({ pda: p, ...(await signatures(p.address)) });
      const { kept, truncatedBefore } = capNewest(lists.flatMap((l) => l.sigs), cap);
      if (truncatedBefore !== null) notes.push(`history capped at the newest ${cap} transactions`);

      const cached = new Map<string, engine.InTx>();
      const names = kept.map((s) => s.signature);
      for (let i = 0; i < names.length; i += 1000) {
        const rows = await db.select({ signature: perpsTxs.signature, tx: perpsTxs.tx }).from(perpsTxs).where(and(eq(perpsTxs.wallet, wallet), inArray(perpsTxs.signature, names.slice(i, i + 1000))));
        for (const r of rows) cached.set(r.signature, r.tx);
      }
      const todo = names.filter((s) => !cached.has(s));
      let missing = 0;
      for (let i = 0; i < todo.length; i += PARALLEL) {
        const batch = todo.slice(i, i + PARALLEL);
        const raws = await Promise.all(batch.map(fetchTx));
        const rows = [];
        for (let j = 0; j < batch.length; j++) {
          const raw = raws[j];
          if (!raw) {
            missing++; // not found yet: not cached, so the next run tries again
            continue;
          }
          const tx = parseTx(batch[j]!, raw);
          cached.set(tx.signature, tx);
          rows.push({ signature: tx.signature, wallet, slot: tx.slot, blockTime: raw.blockTime ? new Date(raw.blockTime * 1000) : null, tx });
        }
        if (rows.length) await db.insert(perpsTxs).values(rows).onConflictDoNothing();
      }
      if (missing) notes.push(`${missing} transactions could not be fetched yet`);

      // Chain order: slot, then the transaction's position in its block.
      const txs = [...cached.values()].sort((a, b) => a.slot - b.slot || a.index - b.index);
      // As in the lab: "complete" = the signature list reached the account's first transaction.
      const positions = lists.map((l) => ({ ...l.pda, complete: l.complete }));
      return {
        txs,
        meta: { wallet, positions, truncatedBefore },
        history: { transactions: txs.length, truncated: truncatedBefore !== null, from: txs[0]?.time ?? null, to: txs.at(-1)?.time ?? null },
        notes,
      };
    },
  };
}

export type WalletHistory = ReturnType<typeof createWalletHistory>;
