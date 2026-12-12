// A Helius getTransaction answer (encoding "base64", maxSupportedTransactionVersion 1) → the InTx the
// episode builder reads. Pure. Ported from math-lab/src/data/jupiter.ts (parseTx, parseTxStrict,
// positionPdas); the lab's I/O (Helius client, caching) stays in the server.
//
// Why position accounts: every Jupiter position is a PDA of (owner, pool, market custody, collateral
// custody, side), and every Perps instruction that changes a position or one of its stop/target
// requests takes the `position` account. So the position accounts' signature histories hold every
// open, add, reduce, close, liquidation and stop change, including keeper-signed ones.
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { InTx } from "../../engine/record/episodes";
import { anchorTag, decodeStruct, decodeTransaction } from "./decode";
import { b58decode } from "./history";
import idl from "./idl.json";
import { decodeEventPrefix } from "./legacy-events";
import { CUSTODIES, JLP_POOL, PERPS_PROGRAM } from "./markets";

export interface PositionPda {
  address: string;
  asset: string;
  side: "long" | "short";
  collateral: string;
}

/** All 24 possible position accounts of a wallet: 3 markets × 4 collaterals × 2 sides. */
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

/** The parts of getTransaction's base64 answer we read. */
export interface RawTx {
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

const EVENT_IX = "e445a52e51cb9a1d";
const EVENT_BY_TAG = new Map((idl as { events: { name: string }[] }).events.map((e) => [anchorTag("event", e.name), e.name]));
const hex = (u8: Uint8Array) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
const base64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Parses a transaction; never throws: anything it can't read comes back marked `unreadable`. */
export function parseTx(signature: string, raw: RawTx): InTx {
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

function parseTxStrict(signature: string, raw: RawTx): InTx {
  const vtx = VersionedTransaction.deserialize(base64(raw.transaction[0]));
  const loaded = raw.meta?.loadedAddresses ?? { writable: [], readonly: [] };
  const keys = [...vtx.message.staticAccountKeys.map((k) => k.toBase58()), ...loaded.writable, ...loaded.readonly];
  const decoded = decodeTransaction(vtx, { lookupAddresses: loaded });
  const events: InTx["events"] = [];
  let cpi = 0;
  const failed = raw.meta?.err != null;
  if (!failed) {
    for (const g of raw.meta?.innerInstructions ?? []) {
      for (const ix of g.instructions) {
        if (keys[ix.programIdIndex] !== PERPS_PROGRAM) continue;
        const data = b58decode(ix.data);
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
          events.push(old ? { name, fields: old.fields } : { name, fields: {}, error: String(e) });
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
    instructions: failed ? [] : (decoded.instructions as InTx["instructions"]),
    events,
    cpiInstructions: cpi,
  };
}
