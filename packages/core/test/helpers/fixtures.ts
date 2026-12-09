// Turns a saved RPC fixture (JSON form) back into the exact bytes a wallet would be asked to sign.
// Test-only: uses web3.js's MessageV0 / VersionedTransaction to re-serialize.
import { readFileSync } from "node:fs";
import { createPublicKey, verify } from "node:crypto";
import bs58 from "bs58";
import { MessageV0, PublicKey, VersionedTransaction } from "@solana/web3.js";

const DIR = new URL("../fixtures/", import.meta.url);

export interface Fixture {
  signature: string;
  tx: {
    transaction: { signatures: string[]; message: any };
    meta: { loadedAddresses?: { writable: string[]; readonly: string[] } };
  };
}

export const loadFixture = (name: string): Fixture => JSON.parse(readFileSync(new URL(name, DIR), "utf8"));

export function toVersionedTx(fx: Fixture): VersionedTransaction {
  const m = fx.tx.transaction.message;
  const message = new MessageV0({
    header: m.header,
    staticAccountKeys: m.accountKeys.map((k: string) => new PublicKey(k)),
    recentBlockhash: m.recentBlockhash,
    compiledInstructions: m.instructions.map((i: any) => ({
      programIdIndex: i.programIdIndex,
      accountKeyIndexes: i.accounts,
      data: bs58.decode(i.data),
    })),
    addressTableLookups: (m.addressTableLookups ?? []).map((l: any) => ({
      accountKey: new PublicKey(l.accountKey),
      writableIndexes: l.writableIndexes,
      readonlyIndexes: l.readonlyIndexes,
    })),
  });
  return new VersionedTransaction(message, fx.tx.transaction.signatures.map((s) => bs58.decode(s)));
}

export const toBytes = (fx: Fixture): Uint8Array => toVersionedTx(fx).serialize();

/** True if the fee payer's real signature verifies over our rebuilt message: proof the bytes are exact. */
export function signatureMatches(fx: Fixture): boolean {
  const vtx = toVersionedTx(fx);
  const payer = vtx.message.staticAccountKeys[0]!.toBytes();
  // Wrap the raw 32-byte ed25519 key in the standard DER header so node:crypto accepts it.
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), payer]);
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  return verify(null, vtx.message.serialize(), key, vtx.signatures[0]!);
}
