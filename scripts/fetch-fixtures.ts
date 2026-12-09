// Save recent raw Jupiter Perps transactions for one wallet as test fixtures.
// Files are named by main instruction. Prints only a count per kind (never the key).
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import bs58 from "bs58";

const WALLET = "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
const PROGRAM = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
const OUT = "packages/core/test/fixtures";
const MAX_SIGS = 200;

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const KEY = process.env.HELIUS_API_KEY;
if (!KEY) throw new Error("HELIUS_API_KEY missing in .env");
const RPC = `https://mainnet.helius-rpc.com/?api-key=${KEY}`;

async function rpc(method: string, params: unknown) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j: any = await res.json();
  if (j.error) throw new Error(`${method}: ${String(j.error.message).replace(KEY!, "***")}`);
  return j.result;
}

// Map 8-byte discriminator -> instruction name using the IDL we just fetched.
const idl = JSON.parse(readFileSync("packages/core/src/adapters/jupiter/idl.json", "utf8"));
const snake = (s: string) => s.replace(/([A-Z])/g, "_$1").toLowerCase();
const names = new Map<string, string>();
for (const ix of idl.instructions) {
  const d = ix.discriminator
    ? Buffer.from(ix.discriminator).toString("hex")
    : createHash("sha256").update(`global:${snake(ix.name)}`).digest().subarray(0, 8).toString("hex");
  names.set(d, ix.name);
}

// Name the file by the trade's meaning. Open vs add and close vs reduce need the params
// (decoded later in the adapter), so for now they share a kind.
function kindOf(ixNames: string[]): string {
  const has = (n: string) => ixNames.includes(n);
  if (has("closePositionRequest3") && has("instantCreateTpsl")) return "move-stop";
  if (has("instantCreateTpsl")) return "set-tpsl";
  if (has("instantDecreasePosition2")) return "decrease";
  if (has("instantIncreasePosition") || has("instantIncreasePositionPreSwap")) return "increase";
  const first = ixNames.find((n) => n !== "setTokenLedger");
  return first ? first.replace(/([A-Z])/g, "-$1").toLowerCase() : "other";
}

const sigs: any[] = await rpc("getSignaturesForAddress", [WALLET, { limit: MAX_SIGS }]);
mkdirSync(OUT, { recursive: true });
// Keep existing fixtures: tests depend on them, and they get renamed (open-, close-, ...) once decoded.
// New ones arrive with rough names (increase-, decrease-, set-tpsl-) to rename after checking.
const have = new Set(readdirSync(OUT).map((f) => f.replace(/\.json$/, "").split("-").pop()));

const counts: Record<string, number> = {};
for (const s of sigs) {
  if (s.err) continue; // failed transactions make misleading fixtures
  if (have.has(s.signature.slice(0, 8))) continue;
  const tx = await rpc("getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 0 }]);
  if (!tx) continue;
  // Versioned txs keep some accounts in lookup tables; meta.loadedAddresses has them.
  const keys: string[] = [
    ...tx.transaction.message.accountKeys,
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ];
  const programIdx = keys.indexOf(PROGRAM);
  if (programIdx < 0) continue;
  const perps = tx.transaction.message.instructions.filter((i: any) => i.programIdIndex === programIdx);
  const ixNames = perps.map((i: any) => names.get(Buffer.from(bs58.decode(i.data)).subarray(0, 8).toString("hex")) ?? "unknown");
  const kind = kindOf(ixNames);
  counts[kind] = (counts[kind] ?? 0) + 1;
  writeFileSync(`${OUT}/${kind}-${s.signature.slice(0, 8)}.json`, JSON.stringify({ signature: s.signature, instructions: ixNames, tx }, null, 2));
}
console.log(`scanned ${sigs.length} signatures`);
for (const [k, n] of Object.entries(counts).sort()) console.log(`${k}: ${n}`);
if (!Object.keys(counts).length) console.log("no Perps transactions found");
