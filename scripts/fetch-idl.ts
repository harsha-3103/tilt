// Fetch the CURRENT Jupiter Perps IDL. Order: onchain Anchor IDL account -> Helius describeProgram
// -> community IDL in reference/. Prints only the source and four instruction names (never the key).
import web3 from "@solana/web3.js";
const { PublicKey } = web3; // default import: the package is CJS and named imports break under tsx
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { dirname } from "node:path";

const PROGRAM = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
const OUT = "packages/core/src/adapters/jupiter/idl.json";
const COMMUNITY = "reference/jupiter-perps-idl-community.json";
const WANTED = ["7a822112d32ca13a", "a2bfc83e8b3eb011", "8b8deec529d3ac13", "c52656a5c71726ea"];

// Minimal .env reader so the key never touches the shell history or output.
function loadEnv() {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadEnv();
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
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

// Anchor stores the IDL at createWithSeed(base, "anchor:idl", program), base = PDA with no seeds.
async function fromAnchorAccount() {
  const program = new PublicKey(PROGRAM);
  const [base] = PublicKey.findProgramAddressSync([], program);
  const addr = await PublicKey.createWithSeed(base, "anchor:idl", program);
  const r = await rpc("getAccountInfo", [addr.toBase58(), { encoding: "base64" }]);
  if (!r?.value) throw new Error("no anchor IDL account");
  const buf = Buffer.from(r.value.data[0], "base64");
  const len = buf.readUInt32LE(40); // 8 discriminator + 32 authority, then u32 length
  return JSON.parse(inflateSync(buf.subarray(44, 44 + len)).toString("utf8"));
}

async function fromHelius() {
  const r = await rpc("describeProgram", [PROGRAM]);
  const idl = r?.idl ?? r;
  if (!idl?.instructions) throw new Error("no idl in describeProgram result");
  return idl;
}

let idl: any, source = "";
for (const [name, fn] of [["onchain anchor account", fromAnchorAccount], ["helius describeProgram", fromHelius]] as const) {
  try { idl = await fn(); source = name; break; } catch (e) { console.log(`- ${name} failed: ${(e as Error).message.replace(KEY, "***")}`); }
}
if (!idl) { idl = JSON.parse(readFileSync(COMMUNITY, "utf8")); source = "community fallback (reference/)"; }

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(idl, null, 2));
console.log(`source: ${source}; instructions: ${idl.instructions.length}`);

// Older IDLs have no explicit discriminator, so compute sha256("global:<snake_name>")[0..8].
import { createHash } from "node:crypto";
const snake = (s: string) => s.replace(/([A-Z])/g, "_$1").toLowerCase();
const byDisc = new Map<string, string>();
for (const ix of idl.instructions) {
  const d = ix.discriminator
    ? Buffer.from(ix.discriminator).toString("hex")
    : createHash("sha256").update(`global:${snake(ix.name)}`).digest().subarray(0, 8).toString("hex");
  byDisc.set(d, ix.name);
}
for (const d of WANTED) console.log(`${d} -> ${byDisc.get(d) ?? "NOT IN IDL"}`);
