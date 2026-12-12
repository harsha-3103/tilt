// Stage 2: older (shorter) Jupiter events decode as a clean prefix of today's layout, or not at all.
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { decodeEventPrefix } from "../src/data/legacy-events";

const key = (n: number) => new Uint8Array(32).fill(n);
const u64 = (v: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, v, true); return b; };
const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const TAG = new Uint8Array(16); // event-ix discriminator + event tag: skipped via offset 16

// ClosePositionRequestEvent today: entirePosition?, executed, requestChange, requestType, side, requestKey, owner, mint, amount, openTime
const body2024 = cat(Uint8Array.of(1, 1), Uint8Array.of(0, 2, 1, 1), key(7), key(8), key(9), u64(5_000_000n));

describe("legacy event layouts (2024-era, before fields were appended)", () => {
  it("decodes the prefix and lists the absent trailing fields", () => {
    const r = decodeEventPrefix("ClosePositionRequestEvent", cat(TAG, body2024))!;
    expect(r.missing).toEqual(["openTime"]);
    expect(r.fields).toMatchObject({ entirePosition: true, executed: false, requestChange: 2, positionRequestKey: bs58.encode(key(7)), amount: "5000000" });
  });

  it("today's full layout decodes with nothing missing", () => {
    const r = decodeEventPrefix("ClosePositionRequestEvent", cat(TAG, body2024, u64(1_700_000_000n)))!;
    expect(r.missing).toEqual([]);
    expect(r.fields.openTime).toBe("1700000000");
  });

  it("bytes ending mid-field (a changed layout, not an older one) are refused → stays undecodable", () => {
    expect(decodeEventPrefix("ClosePositionRequestEvent", cat(TAG, body2024, Uint8Array.of(1, 2, 3)))).toBeNull();
    expect(decodeEventPrefix("NoSuchEvent", cat(TAG, body2024))).toBeNull();
  });
});
