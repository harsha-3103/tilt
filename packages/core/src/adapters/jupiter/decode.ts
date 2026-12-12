// Transaction -> list of Jupiter Perps instructions with names and decoded args.
// Same approach as reference/doorway-proven.js (proven live on jup.ag 8 Dec):
// read the raw message bytes ourselves, then decode args with the IDL (Borsh layout).
// No RPC calls: this runs inside the sign request and must answer in milliseconds.
import { sha256 } from "@noble/hashes/sha256";
import type { RawInstruction } from "../../action";
import idlJson from "./idl.json";
import { PERPS_PROGRAM } from "./markets";

// ---------- the IDL, typed just enough for decoding ----------
type IdlType =
  | string
  | { option: IdlType }
  | { vec: IdlType }
  | { array: [IdlType, number] }
  | { defined: string };
interface IdlField { name: string; type: IdlType }
interface IdlTypeDef {
  name: string;
  type: { kind: "struct"; fields: IdlField[] } | { kind: "enum"; variants: { name: string; fields?: (IdlField | IdlType)[] }[] };
}
interface IdlInstruction { name: string; accounts: { name: string }[]; args: IdlField[] }
const idl = idlJson as unknown as {
  instructions: IdlInstruction[];
  types: IdlTypeDef[];
  accounts: IdlTypeDef[];
  events: { name: string; fields: IdlField[] }[];
};

// Types, account layouts and event layouts all decode the same way, so they share one table.
// Names don't collide in this IDL (accounts: Position, PositionRequest...; events: ...Event).
const TYPES = new Map<string, IdlTypeDef["type"]>([
  ...idl.types.map((t) => [t.name, t.type] as const),
  ...idl.accounts.map((t) => [t.name, t.type] as const),
  ...idl.events.map((e) => [e.name, { kind: "struct" as const, fields: e.fields }] as const),
]);

const hex = (u8: Uint8Array) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");

// Anchor tags each instruction with the first 8 bytes of sha256("global:<snake_case_name>").
const snake = (s: string) => s.replace(/([A-Z])/g, "_$1").toLowerCase();
const BY_DISC = new Map(
  idl.instructions.map((ix) => [hex(sha256(new TextEncoder().encode(`global:${snake(ix.name)}`)).subarray(0, 8)), ix]),
);

// ---------- base58 (addresses and signatures) ----------
const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function b58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = ALPH[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s; // leading zero bytes become leading "1"s
  }
  return s;
}

// ---------- message parsing ----------
/** Solana's "compact-u16" length prefix: 7 bits per byte, high bit = more bytes follow. */
function cu16(buf: Uint8Array, o: number): [value: number, length: number] {
  let v = 0;
  let len = 0;
  for (;;) {
    const b = buf[o + len]!;
    len++;
    v |= (b & 0x7f) << (7 * (len - 1));
    if (!(b & 0x80)) return [v, len];
  }
}

interface ParsedMessage {
  version: "legacy" | number;
  /** Static keys, then (if supplied) lookup-table addresses: writable first, then readonly. */
  keys: string[];
  ixs: { programIndex: number; accounts: number[]; data: Uint8Array }[];
}

function parseMessage(m: Uint8Array): ParsedMessage {
  // Reading past the end of a Uint8Array gives undefined, not an error: without this, a cut-off
  // message would quietly decode as "no Perps instructions". It must be "couldn't decode" instead.
  const need = (end: number) => {
    if (end > m.length) throw new Error("transaction message is cut short");
  };
  let o = 0;
  need(4);
  let version: ParsedMessage["version"] = "legacy";
  if (m[0]! & 0x80) {
    version = m[0]! & 0x7f;
    o = 1;
  }
  o += 3; // header: signer and readonly counts, not needed here
  const [nKeys, l1] = cu16(m, o);
  o += l1;
  const keys: string[] = [];
  need(o + 32 * nKeys + 32 + 1);
  for (let i = 0; i < nKeys; i++, o += 32) keys.push(b58(m.subarray(o, o + 32)));
  o += 32; // recent blockhash
  const [nIx, l2] = cu16(m, o);
  o += l2;
  const ixs: ParsedMessage["ixs"] = [];
  for (let i = 0; i < nIx; i++) {
    need(o + 2);
    const programIndex = m[o++]!;
    const [na, l3] = cu16(m, o);
    o += l3;
    need(o + na + 1);
    const accounts = Array.from(m.subarray(o, o + na));
    o += na;
    const [nd, l4] = cu16(m, o);
    o += l4;
    need(o + nd);
    ixs.push({ programIndex, accounts, data: m.subarray(o, o + nd) });
    o += nd;
  }
  return { version, keys, ixs };
}

/** Full serialized transaction = signatures + message. Returns [message bytes, first signature]. */
function splitFullTx(bytes: Uint8Array): [Uint8Array, string | undefined] {
  const [n, l] = cu16(bytes, 0);
  const sig = n > 0 ? bytes.subarray(l, l + 64) : undefined;
  // Before signing, the signature slot is all zeros: there's no signature yet.
  const signature = sig && sig.some((b) => b !== 0) ? b58(sig) : undefined;
  return [bytes.subarray(l + 64 * n), signature];
}

// ---------- Borsh decoding from the IDL ----------
function dec(type: IdlType, buf: Uint8Array, st: { o: number }): unknown {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const need = (n: number) => {
    if (st.o + n > buf.length) throw new Error("instruction data shorter than the IDL says");
  };
  const readUint = (bytes: number) => {
    need(bytes);
    let v = 0n;
    for (let i = bytes - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[st.o + i]!); // little-endian
    st.o += bytes;
    return v;
  };
  if (typeof type === "string") {
    switch (type) {
      case "u8": return Number(readUint(1));
      case "bool": return readUint(1) !== 0n;
      case "u16": return Number(readUint(2));
      case "u32": return Number(readUint(4));
      case "i32": { need(4); const v = dv.getInt32(st.o, true); st.o += 4; return v; }
      case "f32": { need(4); const v = dv.getFloat32(st.o, true); st.o += 4; return v; }
      // 64/128-bit values stay strings: JS numbers lose precision above 2^53.
      case "u64": return readUint(8).toString();
      case "i64": return BigInt.asIntN(64, readUint(8)).toString();
      case "u128": return readUint(16).toString();
      case "i128": return BigInt.asIntN(128, readUint(16)).toString();
      case "publicKey": { need(32); const k = b58(buf.subarray(st.o, st.o + 32)); st.o += 32; return k; }
      case "string": {
        const n = Number(readUint(4));
        need(n);
        const s = new TextDecoder().decode(buf.subarray(st.o, st.o + n));
        st.o += n;
        return s;
      }
      default: throw new Error(`unknown IDL type ${type}`);
    }
  }
  if ("option" in type) return readUint(1) ? dec(type.option, buf, st) : null;
  if ("vec" in type) return Array.from({ length: Number(readUint(4)) }, () => dec(type.vec, buf, st));
  if ("array" in type) return Array.from({ length: type.array[1] }, () => dec(type.array[0], buf, st));
  const def = TYPES.get(type.defined);
  if (!def) throw new Error(`unknown IDL type ${type.defined}`);
  if (def.kind === "struct") {
    const r: Record<string, unknown> = {};
    for (const f of def.fields) r[f.name] = dec(f.type, buf, st);
    return r;
  }
  const variant = def.variants[Number(readUint(1))];
  if (!variant) throw new Error(`bad enum value for ${type.defined}`);
  if (!variant.fields) return variant.name; // plain enums like Side decode to "Long" / "Short"
  const r: Record<string, unknown> = {};
  variant.fields.forEach((f, i) => {
    const named = typeof f === "object" && "name" in f;
    r[named ? (f as IdlField).name : String(i)] = dec(named ? (f as IdlField).type : (f as IdlType), buf, st);
  });
  return { [variant.name]: r };
}

/**
 * Decode one named IDL struct (an account like "Position" or an event like
 * "InstantDecreasePositionEvent") starting at byte `offset`. Throws if the bytes are too short.
 */
export function decodeStruct(name: string, buf: Uint8Array, offset = 0): Record<string, unknown> {
  if (!TYPES.has(name)) throw new Error(`unknown IDL struct ${name}`);
  return dec({ defined: name }, buf, { o: offset }) as Record<string, unknown>;
}

/** Anchor's 8-byte tag: sha256("<namespace>:<Name>"). Accounts use "account", events "event". */
export const anchorTag = (namespace: string, name: string) =>
  hex(sha256(new TextEncoder().encode(`${namespace}:${name}`)).subarray(0, 8));

function decodePerps(data: Uint8Array, accountAt: (i: number) => string, accountIdx: number[]): RawInstruction {
  const disc = hex(data.subarray(0, 8));
  const ix = BY_DISC.get(disc);
  if (!ix) return { program: PERPS_PROGRAM, name: `unknown(${disc})`, args: {}, accounts: {} };
  const accounts: Record<string, string> = {};
  ix.accounts.forEach((a, i) => {
    if (accountIdx[i] !== undefined) accounts[a.name] = accountAt(accountIdx[i]);
  });
  const st = { o: 8 };
  const args: Record<string, unknown> = {};
  try {
    for (const a of ix.args) args[a.name] = dec(a.type, data, st);
  } catch (e) {
    return { program: PERPS_PROGRAM, name: ix.name, args, accounts, error: String(e) };
  }
  return { program: PERPS_PROGRAM, name: ix.name, args, accounts };
}

// ---------- public API ----------
/** What a dApp might hand the wallet: raw bytes, or a web3.js Transaction / VersionedTransaction. */
export type TxInput =
  | Uint8Array
  | { version: unknown; message: { serialize(): Uint8Array }; signatures?: Uint8Array[] } // VersionedTransaction
  | { serializeMessage(): Uint8Array; signature?: Uint8Array | null }; // legacy Transaction

export interface DecodeOptions {
  /** Addresses loaded from lookup tables, if known (e.g. RPC meta.loadedAddresses). Optional. */
  lookupAddresses?: { writable: string[]; readonly: string[] };
}

export interface DecodedTx {
  version: "legacy" | number;
  /** First signer = fee payer = the trader's wallet. */
  feePayer: string;
  signature?: string;
  /** Jupiter Perps instructions only, in order. Other programs are skipped. */
  instructions: RawInstruction[];
}

function messageOf(tx: TxInput): [Uint8Array, string | undefined] {
  if (tx instanceof Uint8Array) return splitFullTx(tx);
  if ("version" in tx && typeof tx.message?.serialize === "function") {
    const s = tx.signatures?.[0];
    return [tx.message.serialize(), s && s.some((b) => b !== 0) ? b58(s) : undefined];
  }
  if ("serializeMessage" in tx && typeof tx.serializeMessage === "function") {
    return [tx.serializeMessage(), tx.signature ? b58(tx.signature) : undefined];
  }
  throw new Error("unrecognised transaction object");
}

export function decodeTransaction(tx: TxInput, opts: DecodeOptions = {}): DecodedTx {
  const [msg, signature] = messageOf(tx);
  const parsed = parseMessage(msg);
  const keys = [...parsed.keys, ...(opts.lookupAddresses?.writable ?? []), ...(opts.lookupAddresses?.readonly ?? [])];
  // Accounts in a lookup table we weren't given show as "lookup#N": honest, not guessed.
  const accountAt = (i: number) => keys[i] ?? `lookup#${i}`;

  const instructions: RawInstruction[] = [];
  for (const ix of parsed.ixs) {
    if (accountAt(ix.programIndex) !== PERPS_PROGRAM) continue;
    instructions.push(decodePerps(ix.data, accountAt, ix.accounts));
  }
  return { version: parsed.version, feePayer: parsed.keys[0] ?? "", signature, instructions };
}
