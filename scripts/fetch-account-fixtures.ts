// Save real Jupiter Perps ACCOUNTS (Position, PositionRequest) as test fixtures for accounts.ts.
//   1. The test wallet's own Position accounts (open or empty).
//   2. One open position from ANY trader that has a pending stop and/or target, with its orders,
//      because the test wallet may have none right now. Public chain data, nothing private.
// Prints counts and addresses only (never the key).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import bs58 from "bs58";
import { decodeStruct } from "../packages/core/src/adapters/jupiter/decode";

const WALLET = "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
const PROGRAM = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
const OUT = "packages/core/test/fixtures/accounts";

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const KEY = process.env.HELIUS_API_KEY;
if (!KEY) throw new Error("HELIUS_API_KEY missing in .env");
const RPC = `https://mainnet.helius-rpc.com/?api-key=${KEY}`;

async function rpc(method: string, params: unknown): Promise<any> {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j: any = await res.json();
  if (j.error) throw new Error(`${method}: ${String(j.error.message).replace(KEY!, "***")}`);
  return j.result;
}

const tag = (name: string) => bs58.encode(createHash("sha256").update(`account:${name}`).digest().subarray(0, 8));
const byTag = (name: string) => ({ memcmp: { offset: 0, bytes: tag(name) } });

interface Saved { address: string; base64: string }
const save = (file: string, accounts: Saved[]) => {
  writeFileSync(`${OUT}/${file}`, JSON.stringify({ fetchedAt: new Date().toISOString(), accounts }, null, 2) + "\n");
  console.log(`saved ${file}: ${accounts.length} account(s)`);
};

mkdirSync(OUT, { recursive: true });

// 1. The wallet's own positions.
const own = await rpc("getProgramAccounts", [
  PROGRAM,
  { encoding: "base64", filters: [byTag("Position"), { memcmp: { offset: 8, bytes: WALLET } }] },
]);
save("wallet-positions.json", own.map((a: any) => ({ address: a.pubkey, base64: a.account.data[0] })));

// 2. Other traders' positions with pending orders. List request addresses only (dataSlice 0 bytes),
//    read them in batches of 100, and keep the first request that matches each case below.
const reqs: { pubkey: string }[] = await rpc("getProgramAccounts", [
  PROGRAM,
  { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [byTag("PositionRequest")] },
]);
console.log(`${reqs.length} PositionRequest accounts on chain`);

type Req = Record<string, unknown>;
// The request's side is its position's side. Long: trigger below = stop; short: above = stop.
const isStop = (r: Req) => (r.side === "Long" ? r.triggerAboveThreshold === false : r.triggerAboveThreshold === true);
const pending = (r: Req) => r.requestType === "Trigger" && !r.executed;
const CASES: Record<string, (r: Req) => boolean> = {
  "position-with-stop.json": (r) => pending(r) && r.requestChange === "Decrease" && r.entirePosition === true && isStop(r),
  "position-with-target.json": (r) => pending(r) && r.requestChange === "Decrease" && r.entirePosition === true && !isStop(r),
  // A limit order to add: also a "Trigger", but it must NOT be read as a stop.
  "position-with-limit-order.json": (r) => pending(r) && r.requestChange === "Increase",
};
const picked = new Map<string, string>();
for (let i = 0; i < reqs.length && picked.size < Object.keys(CASES).length; i += 100) {
  const batch = await rpc("getMultipleAccounts", [reqs.slice(i, i + 100).map((r) => r.pubkey), { encoding: "base64" }]);
  for (const acc of batch.value) {
    if (!acc) continue;
    const r = decodeStruct("PositionRequest", Buffer.from(acc.data[0], "base64"), 8);
    for (const [file, match] of Object.entries(CASES)) {
      if (!picked.has(file) && match(r)) picked.set(file, String(r.position));
    }
  }
}

for (const [file, position] of picked) {
  const [posAcc] = (await rpc("getMultipleAccounts", [[position], { encoding: "base64" }])).value;
  // Every request for that position (stop, target, partials, limit orders).
  const orders = await rpc("getProgramAccounts", [
    PROGRAM,
    { encoding: "base64", filters: [byTag("PositionRequest"), { memcmp: { offset: 8 + 32 * 3, bytes: position } }] },
  ]);
  save(file, [
    { address: position, base64: posAcc.data[0] },
    ...orders.map((a: any) => ({ address: a.pubkey, base64: a.account.data[0] })),
  ]);
}
for (const file of Object.keys(CASES)) if (!picked.has(file)) console.log(`not found this run: ${file}`);
