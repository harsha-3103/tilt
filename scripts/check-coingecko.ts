// Check which CoinGecko Pro endpoints our Analyst key really gives us, and what the data looks like.
// One call per endpoint (a few extra where we don't know the exact path yet: each tried path is listed).
// Writes docs/COINGECKO.md. The key is only ever sent as a header and is scrubbed from any error text.
import { readFileSync, writeFileSync } from "node:fs";

const WALLET = "3kbKk6aTFXGVTbctiBjH3ndfMqDFz8yJonKSCGF9U2hW";
const BASE = "https://pro-api.coingecko.com/api/v3";
const OUT = "docs/COINGECKO.md";

for (const line of readFileSync(".env", "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && m[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const KEY = process.env.COINGECKO_API_KEY?.trim();
if (!KEY) throw new Error("COINGECKO_API_KEY missing in .env");
const scrub = (s: string) => s.split(KEY).join("***");

interface Got {
  path: string;
  status: number;
  json: any;
}
let calls = 0;

async function get(path: string): Promise<Got> {
  calls++;
  try {
    const res = await fetch(BASE + path, { headers: { "x-cg-pro-api-key": KEY!, accept: "application/json" } });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: scrub(text.slice(0, 120)) };
    }
    return { path, status: res.status, json };
  } catch (e) {
    return { path, status: 0, json: { error: scrub(String(e)) } };
  }
}

/** Try candidate paths in order; stop at the first 200. Returns the hit (if any) and every attempt. */
async function firstWorking(paths: string[]): Promise<{ hit?: Got; tried: Got[] }> {
  const tried: Got[] = [];
  for (const p of paths) {
    const g = await get(p);
    tried.push(g);
    if (g.status === 200) return { hit: g, tried };
  }
  return { tried };
}

const errText = (g: Got) =>
  scrub(String(g.json?.status?.error_message ?? g.json?.error ?? g.json?.message ?? g.json?.raw ?? "")).slice(0, 100);
const triedNote = (tried: Got[]) =>
  tried.map((t) => `\`${t.path.split("?")[0]!.split(WALLET).join("{wallet}")}\` ${t.status}`).join(", ");

interface Row {
  endpoint: string;
  works: string;
  fields: string;
  notes: string;
  feeds: string;
}
const rows: Row[] = [];
const fail = (endpoint: string, tried: Got[], feeds: string) =>
  rows.push({
    endpoint,
    works: "no",
    fields: "-",
    notes: `tried ${triedNote(tried)}${tried.at(-1) ? `; "${errText(tried.at(-1)!)}"` : ""}`,
    feeds,
  });

const fmtDate = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const num = (v: unknown, d = 2) => (typeof v === "number" ? Number(v.toFixed(d)).toLocaleString("en-US") : String(v));

/** "hourly (169 points)" from a list of [ms, ...] points. */
function granularity(points: number[][]): string {
  if (points.length < 2) return `${points.length} points`;
  const gaps = points.slice(1).map((p, i) => p[0]! - points[i]![0]!);
  const median = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
  const label =
    median <= 6 * 60_000 ? "5-minutely" : median <= 65 * 60_000 ? "hourly" : median <= 4.1 * 3_600_000 ? "4-hourly" : "daily";
  return `${label} (${points.length} points, median gap ${Math.round(median / 60_000)} min)`;
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  const weekAgo = now - 7 * 86_400;

  // 1. simple/price
  {
    const g = await get("/simple/price?ids=solana,ethereum,bitcoin&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true");
    if (g.status !== 200) fail("`/simple/price`", [g], "prices in context");
    else {
      const s = g.json.solana ?? {};
      rows.push({
        endpoint: "`/simple/price` (SOL, ETH, BTC)",
        works: "yes",
        fields: `solana.usd ${num(s.usd)}, usd_24h_change ${num(s.usd_24h_change)}%, last_updated_at ${s.last_updated_at ? fmtDate(s.last_updated_at * 1000) : "?"}; same for ethereum, bitcoin`,
        notes: `${Object.keys(g.json).length} coins returned`,
        feeds: "prices (risk %, collateral USD, entry)",
      });
    }
  }

  // 2. OHLC range, last 7 days
  {
    const g = await get(`/coins/solana/ohlc/range?vs_currency=usd&from=${weekAgo}&to=${now}&interval=hourly`);
    if (g.status !== 200 || !Array.isArray(g.json)) fail("`/coins/solana/ohlc/range`", [g], "volatility, run-up");
    else {
      const last = g.json.at(-1) ?? [];
      rows.push({
        endpoint: "`/coins/solana/ohlc/range` (7 d, interval=hourly)",
        works: "yes",
        fields: `[time_ms, open, high, low, close]; last: O ${num(last[1])} H ${num(last[2])} L ${num(last[3])} C ${num(last[4])}`,
        notes: granularity(g.json),
        feeds: "volatility (stop vs noise), run-up 1h/4h",
      });
    }
  }

  // 3. market_chart range, last 7 days (granularity chosen by CoinGecko)
  {
    const g = await get(`/coins/solana/market_chart/range?vs_currency=usd&from=${weekAgo}&to=${now}`);
    if (g.status !== 200 || !Array.isArray(g.json?.prices)) fail("`/coins/solana/market_chart/range`", [g], "run-up");
    else {
      const p = g.json.prices.at(-1) ?? [];
      rows.push({
        endpoint: "`/coins/solana/market_chart/range` (7 d, auto)",
        works: "yes",
        fields: `prices / market_caps / total_volumes: [time_ms, value]; last price ${num(p[1])} at ${fmtDate(p[0])}`,
        notes: `prices ${granularity(g.json.prices)}`,
        feeds: "run-up 1h/4h (finer than OHLC)",
      });
    }
  }

  // 4. derivatives tickers: SOL perps across exchanges
  {
    // Paginates (default 100, max 250 per page), so ask for SOL perps directly.
    const g = await get("/derivatives?coin_ids=solana&contract_type=perpetual&per_page=250");
    if (g.status !== 200 || !Array.isArray(g.json)) fail("`/derivatives`", [g], "crowding");
    else {
      const sol = g.json.filter(
        (t: any) => String(t.index_id).toUpperCase() === "SOL" && String(t.contract_type).toLowerCase() === "perpetual",
      );
      const fr = sol.map((t: any) => Number(t.funding_rate)).filter(Number.isFinite);
      const oi = sol.map((t: any) => Number(t.open_interest)).filter(Number.isFinite);
      const ex = new Set(sol.map((t: any) => t.market));
      const top = [...sol].sort((a: any, b: any) => (b.open_interest ?? 0) - (a.open_interest ?? 0))[0];
      rows.push({
        endpoint: "`/derivatives` (tickers)",
        works: "yes",
        fields: `per ticker: market, symbol, index_id, contract_type, funding_rate, open_interest (USD), volume_24h, basis, last_traded_at`,
        notes:
          `SOL perps: ${sol.length} tickers on ${ex.size} exchanges (traded in last 24 h); ` +
          `funding_rate ${num(Math.min(...fr), 4)} to ${num(Math.max(...fr), 4)} (median ${num(fr.sort((a: number, b: number) => a - b)[Math.floor(fr.length / 2)], 4)}); ` +
          `OI total $${num(oi.reduce((a: number, b: number) => a + b, 0) / 1e9, 2)}B, largest ${top?.market} $${num((top?.open_interest ?? 0) / 1e9, 2)}B. ` +
          "funding_rate unit (percent or fraction, per what interval) is NOT documented: confirm before using",
        feeds: "funding_crowding_pct",
      });
    }
  }

  // 5. derivatives underlyings (not sure this exists)
  {
    const g = await get("/derivatives/underlyings?coin_ids=solana");
    const sol = Array.isArray(g.json) ? g.json[0] : undefined;
    if (g.status !== 200 || !sol) fail("`/derivatives/underlyings`", [g], "crowding (aggregated)");
    else
      rows.push({
        endpoint: "`/derivatives/underlyings?coin_ids=solana`",
        works: "yes",
        fields: `one row per asset, across exchanges: funding_rate ${sol.funding_rate}, open_interest $${num(sol.open_interest / 1e9, 2)}B, OI change 1h ${num(sol.open_interest_change_percentage_1h)}% / 24h ${num(sol.open_interest_change_percentage_24h)}%, total_volume`,
        notes: "already aggregated: one call gives SOL crowding; same undocumented funding_rate unit",
        feeds: "funding_crowding_pct (simplest source)",
      });
  }

  // 6. global fear & greed chart (path unknown; try likely ones)
  {
    const { hit, tried } = await firstWorking(["/global/fear_and_greed_chart?days=max"]);
    if (!hit) fail("global fear & greed chart", tried, "market mood (later)");
    else {
      const arr: any[] = Array.isArray(hit.json) ? hit.json : (Object.values(hit.json).find(Array.isArray) as any[]) ?? [];
      const t = (x: any) => (Array.isArray(x) ? x[0] : (x?.timestamp ?? x?.time ?? x?.date));
      rows.push({
        endpoint: `\`${hit.path.split("?")[0]}\``,
        works: "yes",
        fields: `fear_and_greed: [time_ms, value 0-100, sentiment]; latest ${JSON.stringify(arr.at(-1))}`,
        notes: `days=max: ${granularity(arr)}, from ${fmtDate(t(arr[0]))} to ${fmtDate(t(arr.at(-1)))}`,
        feeds: "market mood (later)",
      });
    }
  }

  // 7. trending
  {
    const g = await get("/search/trending");
    if (g.status !== 200) fail("`/search/trending`", [g], "trending");
    else {
      const coins = (g.json.coins ?? []).map((c: any) => c.item?.symbol);
      rows.push({
        endpoint: "`/search/trending`",
        works: "yes",
        fields: `coins[].item: id, symbol, market_cap_rank, data.price_change_percentage_24h; now: ${coins.slice(0, 8).join(", ")}`,
        notes: `${coins.length} coins, ${(g.json.nfts ?? []).length} NFTs, ${(g.json.categories ?? []).length} categories`,
        feeds: "trending",
      });
    }
  }

  // 8. onchain wallet token balances (path unknown; try likely ones)
  {
    const g = await get(`/onchain/wallets/${WALLET}/balances?networks=solana`);
    if (g.status !== 200) fail("`/onchain/wallets/{wallet}/balances`", [g], "account value");
    else {
      // Shape not pinned down in the docs we read: describe what came back, never the balances themselves.
      const body = g.json.data ?? g.json;
      const attrs = body?.attributes ?? body;
      const list: any[] = Array.isArray(attrs?.balances) ? attrs.balances : [];
      const first = list[0]?.attributes ?? list[0] ?? {};
      rows.push({
        endpoint: "`/onchain/wallets/{wallet}/balances?networks=solana`",
        works: "yes",
        fields: `top-level ${Object.keys(attrs ?? {}).join(", ")}; per token: ${Object.keys(first).join(", ")}`,
        notes: `${list.length} tokens on page 1 (per_page 50 default); total_value_usd covers only the networks asked for`,
        feeds: "account value (instead of manual)",
      });
    }
  }

  // 9. RWA / tokenized stocks: find the category, then list its coins
  {
    const g = await get("/rwas/list");
    const list: any[] = Array.isArray(g.json) ? g.json : (g.json?.data ?? []);
    if (g.status !== 200) fail("`/rwas/list`", [g], "tokenized stocks (later)");
    else {
      const stocks = list.filter((r: any) => /stock|xstock|equit/i.test(JSON.stringify(r)));
      rows.push({
        endpoint: "`/rwas/list` (also /rwas/markets, /rwas/{id}, /rwas/{id}/market_chart)",
        works: "yes",
        fields: `per item: ${Object.keys(list[0] ?? {}).join(", ")}; e.g. ${list.slice(0, 4).map((r: any) => r.symbol ?? r.id).join(", ")}`,
        notes: `${list.length} RWAs, ${stocks.length} mention stocks; the xstocks-ecosystem coin category also works via /coins/markets`,
        feeds: "tokenized stocks / US market (later)",
      });
    }
  }

  // 10. key usage
  {
    const g = await get("/key");
    if (g.status !== 200) fail("`/key`", [g], "ops");
    else
      rows.push({
        endpoint: "`/key`",
        works: "yes",
        fields: `plan ${g.json.plan}, rate_limit ${g.json.rate_limit_request_per_minute}/min, monthly_call_credit ${num(g.json.monthly_call_credit, 0)}`,
        notes: `used this month ${num(g.json.current_total_monthly_calls, 0)}, left ${num(g.json.current_remaining_monthly_calls, 0)}`,
        feeds: "ops: budget for the 60 s snapshot job",
      });
  }

  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const table = [
    "| Endpoint | Works? | Useful fields | Notes | Feeds |",
    "|---|---|---|---|---|",
    ...rows.map((r) => `| ${esc(r.endpoint)} | ${r.works} | ${esc(r.fields)} | ${esc(r.notes)} | ${esc(r.feeds)} |`),
  ].join("\n");

  const doc = `# CoinGecko endpoints on our Analyst key

Checked ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC with \`pnpm check:coingecko\` (scripts/check-coingecko.ts),
Pro API \`${BASE}\`, header \`x-cg-pro-api-key\`. ${calls} calls in this run. Re-run to refresh; values are a snapshot.
Data shown in the product must say "Powered by CoinGecko API". Never used to train models.

${table}

## What this means for the product
- **Run-up 1h/4h:** 7-day ranges come back hourly (both OHLC and market_chart). That is enough for 4h, coarse for 1h.
  A shorter range (under a day) should give 5-minute points: not tested yet.
- **Crowding:** \`/derivatives/underlyings?coin_ids=solana\` gives SOL funding + open interest already aggregated in one call.
  The UNIT of \`funding_rate\` (percent or fraction, per 8 h or per hour) is not documented: confirm before a rule uses it.
- **Account value:** wallet balances cover tokens in the wallet only. Collateral inside open Jupiter Perps positions is
  not a wallet token, so account value = wallet balances + open positions' value.
- **Fear & greed:** daily, history from 14 Aug 2024; the latest point is the previous day.
- **Budget:** a 60 s snapshot of ~4 calls is ~173k calls/month, within the 500k credit.
`;
  writeFileSync(OUT, doc);
  console.log(table);
  console.log(`\n${calls} calls. Wrote ${OUT}`);
}

main().catch((e) => {
  console.error(scrub(String(e?.stack ?? e)));
  process.exit(1);
});
