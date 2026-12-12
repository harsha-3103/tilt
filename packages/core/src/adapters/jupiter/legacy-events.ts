// Ported from math-lab/src/data/legacy-events.ts; uses core's own base58 and IDL instead of the bs58 package.
// Older Jupiter Perps events (2024-era) are SHORTER than today's IDL: Jupiter appended fields
// over time (e.g. priceImpactFeeUsd, positionPrice). The core decoder rightly refuses them.
// Here we decode the longest prefix of today's field list that the bytes hold, and accept it
// ONLY when the bytes end exactly on a field boundary: a layout that changed in the middle
// would almost never land on one, so it stays "undecodable" (→ episode incomplete).
// The missing trailing fields are listed, so later code can tell "absent" from "zero".
import { b58 } from "./decode";
import idl from "./idl.json";

type FieldType = string | { option: string };
interface Field {
  name: string;
  type: FieldType;
}

const EVENTS = new Map<string, Field[]>();
for (const e of (idl as { events?: { name: string; fields: Field[] }[] }).events ?? []) EVENTS.set(e.name, e.fields);

const SIZE: Record<string, number> = { u8: 1, bool: 1, u16: 2, u32: 4, u64: 8, i64: 8, u128: 16, i128: 16, publicKey: 32 };

function readPrimitive(t: string, b: Uint8Array, o: number): [unknown, number] | null {
  const n = SIZE[t];
  if (n === undefined || o + n > b.length) return null;
  if (t === "publicKey") return [b58(b.subarray(o, o + 32)), o + 32];
  if (t === "bool") return [b[o] !== 0, o + 1];
  let v = 0n;
  for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]!);
  if (t === "i64") v = BigInt.asIntN(64, v);
  if (t === "i128") v = BigInt.asIntN(128, v);
  return [n >= 8 ? v.toString() : Number(v), o + n];
}

export interface PrefixDecode {
  fields: Record<string, unknown>;
  missing: string[];
}

/** Decode an event body (after the 16-byte tag) as a clean prefix of today's layout, or null. */
export function decodeEventPrefix(name: string, data: Uint8Array, offset = 16): PrefixDecode | null {
  const layout = EVENTS.get(name);
  if (!layout) return null;
  const fields: Record<string, unknown> = {};
  let o = offset;
  let i = 0;
  for (; i < layout.length; i++) {
    if (o === data.length) break; // clean end on a field boundary
    const f = layout[i]!;
    let r: [unknown, number] | null;
    if (typeof f.type === "object" && "option" in f.type) {
      if (o >= data.length) return null;
      r = data[o] === 0 ? [null, o + 1] : readPrimitive(f.type.option, data, o + 1);
    } else if (typeof f.type === "string") r = readPrimitive(f.type, data, o);
    else return null; // a nested type we don't expect in these events
    if (!r) return null; // ran out mid-field → not a clean prefix
    fields[f.name] = r[0];
    o = r[1];
  }
  if (o !== data.length) return null;
  return { fields, missing: layout.slice(i).map((f) => f.name) };
}
