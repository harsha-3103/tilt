// Jupiter Perps history for ANY wallet, via Helius. Reuses Tilt's decoders read-only.
//
// Method (why it is complete):
//  1. Every Jupiter position account is a PDA of (owner, pool, market custody, collateral custody, side).
//     We derive all 24 for the wallet (3 markets × 4 collaterals × 2 sides).
//  2. Every Perps instruction that changes a position OR one of its stop/target requests takes the
//     position account (checked against the IDL: all 21 such instructions list `position`). So the
//     position account's full signature history contains every open, add, reduce, close, liquidation,
//     collateral change, and every stop create / update / cancel / execution.
//  3. We page each position's signatures back to the very first one, and fetch every transaction.
// Transactions are immutable: cached forever by signature. Signature lists are cached per wallet and
// refreshed only on request.
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { decodeEventPrefix } from "./legacy-events";
import { anchorTag, decodeStruct, decodeTransaction } from "../../../packages/core/src/adapters/jupiter/decode";
import { CUSTODIES, JLP_POOL, PERPS_PROGRAM } from "../../../packages/core/src/adapters/jupiter/markets";
import type { RawInstruction } from "../../../packages/core/src/action";
import idl from "../../../packages/core/src/adapters/jupiter/idl.json";
import { readCache, readJson, writeCache, writeJson } from "./cache";
import { secret } from "./env";

const RPC = "https://mainnet.helius-rpc.com/?api-key=";
/** Helius free tier: stay near 8 requests a second. */
const MIN_GAP_MS = 125;

export function createHelius() {
  const stats = { real: 0, cached: 0 };
  let last = 0;
  let key: string | undefined;
  async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    key ??= secret("HELIUS_API_KEY");
    const scrub = (s: string) => s.split(key!).join("***");
    for (let attempt = 0; attempt < 5; attempt++) {
      const wait = last + MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      stats.real++;
      try {
        const res = await fetch(RPC + key, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
        if (res.status === 429 || res.status >= 500) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        const j = (await res.json()) as { result?: T; error?: { message?: string } };
        if (j.error) throw new Error(scrub(`${method}: ${j.error.message}`));
        return j.result as T;
      } catch (e) {
        if (String(e).includes(`${method}:`)) throw e;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
    throw new Error(`${method}: gave up after retries`);
  }
  return { rpc, stats };
}
export type Helius = ReturnType<typeof createHelius>;

// ---------- position accounts ----------

export interface PositionPda {
  address: string;
  asset: string;
  side: "long" | "short";
  collateral: string;
}

export function positionPdas(wallet: string): PositionPda[] {
  const out: PositionPda[] = [];
  const owner = new PublicKey(wallet);
  for (const market of CUSTODIES.filter((c) => !c.stable)) {
    for (const collateral of [market, ...CUSTODIES.filter((c) => c.stable)]) {
      for (const side of ["long", "short"] as const) {
        const [pda] = PublicKey.findProgramAddressSync(
          [
            new TextEncoder().encode("position"),
            owner.toBytes(),
            new PublicKey(JLP_POOL).toBytes(),
            new PublicKey(market.custody).toBytes(),
            new PublicKey(collateral.custody).toBytes(),
            Uint8Array.of(side === "long" ? 1 : 2),
          ],
          new PublicKey(PERPS_PROGRAM),
        );
        out.push({ address: pda.toBase58(), asset: market.symbol, side, collateral: collateral.symbol });
      }
    }
  }
  return out;
}

// ---------- signatures ----------

interface SigInfo {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: unknown;
}

/** Every signature that ever touched `address`, newest first, paging back to the first one. */
async function allSignatures(h: Helius, address: string, maxPages = 50): Promise<{ sigs: SigInfo[]; complete: boolean }> {
  const sigs: SigInfo[] = [];
  let before: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const r = await h.rpc<SigInfo[]>("getSignaturesForAddress", [address, { limit: 1000, ...(before ? { before } : {}) }]);
    sigs.push(...r);
    if (r.length < 1000) return { sigs, complete: true };
    before = r.at(-1)!.signature;
  }
  return { sigs, complete: false };
}

// ---------- transactions ----------

export interface PerpsEvent {
  name: string;
  fields: Record<string, unknown>;
  error?: string;
  /** Older, shorter layout: these trailing fields didn't exist yet (absent, not zero). */
  missing?: string[];
}

export interface TxRecord {
  signature: string;
  slot: number;
  /** Position inside the block: orders transactions that share a slot. */
  index: number;
  /** ms */
  time: number;
  failed: boolean;
  feePayer: string;
  /** Top-level Jupiter Perps instructions, decoded with Tilt's IDL decoder. */
  instructions: RawInstruction[];
  /** Jupiter Perps events (Anchor event CPIs), in order. */
  events: PerpsEvent[];
  /** Perps instructions invoked by ANOTHER program (CPI): their arguments aren't decoded here. */
  cpiInstructions: number;
  /** Set when the transaction couldn't be parsed (e.g. a newer transaction format): its episode is incomplete. */
  unreadable?: string;
}

const EVENT_IX = "e445a52e51cb9a1d";
const EVENT_BY_TAG = new Map((idl as { events: { name: string }[] }).events.map((e) => [anchorTag("event", e.name), e.name]));
const hex = (u8: Uint8Array) => Buffer.from(u8).toString("hex");

interface RawTx {
  slot: number;
  transactionIndex?: number;
  blockTime: number | null;
  transaction: [string, "base64"];
  meta: {
    err: unknown;
    innerInstructions?: { index: number; instructions: { programIdIndex: number; data: string }[] }[] | null;
    loadedAddresses?: { writable: string[]; readonly: string[] };
  } | null;
}

/** Parses a transaction; never throws: anything it can't read comes back marked `unreadable`. */
export function parseTx(signature: string, raw: RawTx): TxRecord {
  try {
    return parseTxStrict(signature, raw);
  } catch (e) {
    return {
      signature,
      slot: raw.slot,
      index: raw.transactionIndex ?? 0,
      time: (raw.blockTime ?? 0) * 1000,
      failed: raw.meta?.err != null,
      feePayer: "",
      instructions: [],
      events: [],
      cpiInstructions: 0,
      unreadable: String(e).slice(0, 200),
    };
  }
}

function parseTxStrict(signature: string, raw: RawTx): TxRecord {
  const bytes = Buffer.from(raw.transaction[0], "base64");
  const vtx = VersionedTransaction.deserialize(bytes);
  const loaded = raw.meta?.loadedAddresses ?? { writable: [], readonly: [] };
  const keys = [...vtx.message.staticAccountKeys.map((k) => k.toBase58()), ...loaded.writable, ...loaded.readonly];
  const decoded = decodeTransaction(vtx, { lookupAddresses: loaded });
  const events: PerpsEvent[] = [];
  let cpi = 0;
  const failed = raw.meta?.err != null;
  if (!failed) {
    for (const g of raw.meta?.innerInstructions ?? []) {
      for (const ix of g.instructions) {
        if (keys[ix.programIdIndex] !== PERPS_PROGRAM) continue;
        const data = bs58.decode(ix.data);
        if (hex(data.subarray(0, 8)) !== EVENT_IX) {
          cpi++;
          continue;
        }
        const name = EVENT_BY_TAG.get(hex(data.subarray(8, 16)));
        if (!name) {
          events.push({ name: `unknown(${hex(data.subarray(8, 16))})`, fields: {}, error: "unknown event" });
          continue;
        }
        try {
          events.push({ name, fields: decodeStruct(name, data, 16) });
        } catch (e) {
          // Older events are a clean prefix of today's layout (fields were appended over time).
          const old = decodeEventPrefix(name, data, 16);
          events.push(old ? { name, fields: old.fields, missing: old.missing } : { name, fields: {}, error: String(e) });
        }
      }
    }
  }
  return {
    signature,
    slot: raw.slot,
    index: raw.transactionIndex ?? 0,
    time: (raw.blockTime ?? 0) * 1000,
    failed,
    feePayer: keys[0] ?? "",
    instructions: failed ? [] : decoded.instructions,
    events,
    cpiInstructions: cpi,
  };
}

async function getTx(h: Helius, signature: string): Promise<RawTx | null> {
  const hit = readCache<RawTx | null>("helius-tx", signature);
  if (hit !== undefined) {
    h.stats.cached++;
    return hit;
  }
  const r = await h.rpc<RawTx | null>("getTransaction", [signature, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
  if (r) writeCache("helius-tx", signature, r); // never cache a "not found"
  return r;
}

// ---------- a wallet's whole history ----------

export interface WalletHistory {
  wallet: string;
  fetchedAt: number;
  positions: (PositionPda & { signatures: number; complete: boolean; firstTime: number | null; lastTime: number | null })[];
  /** Oldest first. Failed transactions are kept (marked) but carry no instructions or events. */
  txs: TxRecord[];
  /** True if every position's signature list was paged back to its first signature AND every tx was fetched. */
  complete: boolean;
  /** If the transaction cap cut history, everything before this time is not loaded. */
  truncatedBefore: number | null;
  notes: string[];
}

export async function loadWalletHistory(
  h: Helius,
  wallet: string,
  opts: { refresh?: boolean; maxTx?: number; log?: (s: string) => void } = {},
): Promise<WalletHistory> {
  const log = opts.log ?? (() => {});
  const maxTx = opts.maxTx ?? 4000;
  const sigFile = `helius-sigs/${wallet}.json`;
  type SigCache = { fetchedAt: number; lists: Record<string, { sigs: SigInfo[]; complete: boolean }> };
  let cached = opts.refresh ? undefined : readJson<SigCache>(sigFile);
  const pdas = positionPdas(wallet);
  if (!cached) {
    const lists: SigCache["lists"] = {};
    for (const p of pdas) {
      lists[p.address] = await allSignatures(h, p.address);
      if (lists[p.address]!.sigs.length) log(`  ${p.asset} ${p.side} (${p.collateral} collateral): ${lists[p.address]!.sigs.length} signatures`);
    }
    cached = { fetchedAt: Date.now(), lists };
    writeJson(sigFile, cached);
  }
  const notes: string[] = [];
  const bySig = new Map<string, SigInfo>();
  for (const l of Object.values(cached.lists)) for (const s of l.sigs) bySig.set(s.signature, s);
  let sigs = [...bySig.values()].sort((a, b) => a.slot - b.slot);
  let truncatedBefore: number | null = null;
  if (sigs.length > maxTx) {
    sigs = sigs.slice(-maxTx);
    truncatedBefore = (sigs[0]!.blockTime ?? 0) * 1000;
    notes.push(`history capped at the latest ${maxTx} transactions; anything before ${new Date(truncatedBefore).toISOString()} is not loaded`);
  }
  const txs: TxRecord[] = [];
  let missing = 0;
  for (let i = 0; i < sigs.length; i++) {
    const s = sigs[i]!;
    const raw = await getTx(h, s.signature);
    if (!raw) {
      missing++;
      continue;
    }
    txs.push(parseTx(s.signature, raw));
    if (i % 200 === 199) log(`  fetched ${i + 1}/${sigs.length} transactions`);
  }
  if (missing) notes.push(`${missing} transactions could not be fetched`);
  const listsComplete = Object.values(cached.lists).every((l) => l.complete);
  if (!listsComplete) notes.push("a signature list hit the page cap");
  const positions = pdas.map((p) => {
    const l = cached!.lists[p.address]!;
    const times = l.sigs.map((s) => (s.blockTime ?? 0) * 1000);
    return { ...p, signatures: l.sigs.length, complete: l.complete, firstTime: times.length ? Math.min(...times) : null, lastTime: times.length ? Math.max(...times) : null };
  });
  // Chain order: slot, then the transaction's position inside the block.
  txs.sort((a, b) => a.slot - b.slot || a.index - b.index);
  return { wallet, fetchedAt: cached.fetchedAt, positions, txs, complete: listsComplete && !missing && truncatedBefore === null, truncatedBefore, notes };
}
