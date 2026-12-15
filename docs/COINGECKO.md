# CoinGecko endpoints on our Analyst key

Checked 2026-12-09 06:49 UTC with `pnpm check:coingecko` (scripts/check-coingecko.ts),
Pro API `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`. 10 calls in this run. Re-run to refresh; values are a snapshot.
Data shown in the product must say exactly "Powered by CoinGecko API" (ATTRIBUTION in apps/server/src/services/coingecko.ts). Never used to train models.

| Endpoint | Works? | Useful fields | Notes | Feeds |
|---|---|---|---|---|
| `/simple/price` (SOL, ETH, BTC) | yes | solana.usd 59.4, usd_24h_change -1.03%, last_updated_at 2026-12-09 06:48; same for ethereum, bitcoin | 3 coins returned | prices (risk %, collateral USD, entry) |
| `/coins/solana/ohlc/range` (7 d, interval=hourly) | yes | [time_ms, open, high, low, close]; last: O 59.56 H 59.65 L 59.35 C 59.55 | hourly (169 points, median gap 60 min) | volatility (stop vs noise), run-up 1h/4h |
| `/coins/solana/market_chart/range` (7 d, auto) | yes | prices / market_caps / total_volumes: [time_ms, value]; last price 59.55 at 2026-12-09 06:00 | prices hourly (168 points, median gap 60 min) | run-up 1h/4h (finer than OHLC) |
| `/derivatives` (tickers) | yes | per ticker: market, symbol, index_id, contract_type, funding_rate, open_interest (USD), volume_24h, basis, last_traded_at | SOL perps: 125 tickers on 90 exchanges (traded in last 24 h); funding_rate -0.024 to 0.022 (median 0); OI total $3.16B, largest Binance (Futures) $0.57B. funding_rate unit (percent or fraction, per what interval) is NOT documented: confirm before using | funding_crowding_pct |
| `/derivatives/underlyings?coin_ids=solana` | yes | one row per asset, across exchanges: funding_rate 0.003042340264806436, open_interest $3.22B, OI change 1h 0.3% / 24h -2.05%, total_volume | already aggregated: one call gives SOL crowding; same undocumented funding_rate unit | funding_crowding_pct (simplest source) |
| `/global/fear_and_greed_chart` | yes | fear_and_greed: [time_ms, value 0-100, sentiment]; latest [1796688000000,14,"extreme_fear"] | days=max: daily (847 points, median gap 1440 min), from 2024-08-14 00:00 to 2026-12-08 00:00 | market mood (later) |
| `/search/trending` | yes | coins[].item: id, symbol, market_cap_rank, data.price_change_percentage_24h; now: BTC, STRK, ENA, ZETA, CASHCAT, SOL, PENGU, PEARL | 15 coins, 7 NFTs, 6 categories | trending |
| `/onchain/wallets/{wallet}/balances?networks=solana` | yes | top-level wallet_address, total_value_usd, total_holdings, networks, balances; per token: network, address, token_type, name, symbol, decimals, coingecko_coin_id, balance_raw, balance, price_usd, value_usd, h24_price_change_percentage, total_reserve_in_usd | 1 tokens on page 1 (per_page 50 default); total_value_usd covers only the networks asked for | account value (instead of manual) |
| `/rwas/list` (also /rwas/markets, /rwas/{id}, /rwas/{id}/market_chart) | yes | per item: id, symbol, name, asset_type; e.g. flws, bitx, ethu, mmm | 1913 RWAs, 1609 mention stocks; the xstocks-ecosystem coin category also works via /coins/markets | tokenized stocks / US market (later) |
| `/key` | yes | plan Other, rate_limit 500/min, monthly_call_credit 500,000 | used this month 25, left 499,975 | ops: budget for the 60 s snapshot job |

## What this means for the product
- **Run-up 1h/4h:** 7-day ranges come back hourly (both OHLC and market_chart). That is enough for 4h, coarse for 1h.
  A shorter range (under a day) should give 5-minute points: not tested yet.
- **Crowding:** `/derivatives/underlyings?coin_ids=solana` gives SOL funding + open interest already aggregated in one call.
  The UNIT of `funding_rate` (percent or fraction, per 8 h or per hour) is not documented: confirm before a rule uses it.
- **Account value:** wallet balances cover tokens in the wallet only. Collateral inside open Jupiter Perps positions is
  not a wallet token, so account value = wallet balances + open positions' value.
- **Fear & greed:** daily, history from 14 Aug 2024; the latest point is the previous day.
- **Budget:** a 60 s snapshot of ~4 calls is ~173k calls/month, within the 500k credit.

## Measured for the snapshot job (9 Dec, module 5)
- `market_chart?days=1` returns 5-minute points (289) with the newest about 2 min old. `/market_chart/range` over
  24 h came back HOURLY with the newest point 82 min old, so the job uses `days=1`. `interval=5m` is Enterprise-only (401).
- `derivatives/underlyings` without `coin_ids`: 100 per page by default; with `per_page=250` there are 7 pages
  (1,702 coins, 1,596 with a funding rate). Crowding = this coin's funding rank among all of them (unit-free).
- How often underlyings change: polled once a minute for 9 minutes; values changed at 07:27, 07:29 and 07:34 UTC
  (every 2-5 min, irregular). HTTP `cache-control: max-age=30`. The job refreshes it every 5 min.
- `fear_and_greed_chart?days=1` returns one daily point (the previous day).
- Tiered job (1 / 5 / 5 / 15 / 60 min, asleep when nobody uses the app): ~133k calls/month at most.

## Verified 2026-12-12
Runs at 2026-12-11 21:40–21:42 UTC (12 Dec in IST), Pro API with our Analyst key through the server's own client
(`apps/server/src/services/coingecko.ts`; key in a header, never printed). 28 CoinGecko calls in total.
Venue numbers were fetched from each venue's public API within a minute of CoinGecko's answer.
No feature code changed.

### 1. `/coins/{id}/market_chart/range`, no `interval`: 90 days = hourly, 91 days = daily
| Range | Coin | Points | Spacing | First | Last (age at fetch) | Sample last point |
|---|---|---|---|---|---|---|
| 90 d | SOL | 2,160 | 60 min, every gap (2,159 of 2,159) | 2026-09-12 22:00 | 2026-12-11 21:00 (40 min) | `[1797022800000, 56.0330]` |
| 90 d | ETH | 2,160 | 60 min, every gap | 2026-09-12 22:00 | 2026-12-11 21:00 (40 min) | `[1797022800000, 1435.29]` |
| 90 d | BTC | 2,160 | 60 min, every gap | 2026-09-12 22:00 | 2026-12-11 21:00 (40 min) | `[1797022800000, 46471.60]` |
| 91 d | SOL | 91 | 1,440 min (daily), every gap | 2026-09-12 00:00 | 2026-12-11 00:00 (21.7 h) | `[1796947200000, 57.9544]` |
| 91 d | ETH | 91 | 1,440 min, every gap | 2026-09-12 00:00 | 2026-12-11 00:00 (21.7 h) | `[1796947200000, 1448.65]` |
| 91 d | BTC | 91 | 1,440 min, every gap | 2026-09-12 00:00 | 2026-12-11 00:00 (21.7 h) | `[1796947200000, 46899.54]` |

Keys: `prices`, `market_caps`, `total_volumes`, each `[time_ms, value]` with the same count. **Confirmed: up to 90 days is hourly (exactly 2,160 points), and 91 days switches to daily with points at 00:00 UTC.** In daily mode the newest point is today's 00:00, so it can be almost a day old.

### 2. Derivatives tickers and the UNIT of `funding_rate`
**`/derivatives` is paginated now.** The default is 100 tickers per page, and `per_page` has a maximum of 250 (`per_page=251` → 400 "per_page exceeds the maximum limit of 250"). Page 1 is sorted by open interest. The docs: only tickers traded in the last 24 h are included; `open_interest` and `volume_24h` are in USD. The 9 Dec count ("125 SOL tickers") came from an unpaginated answer. Today's page 1 has 9 SOL perps (OI $1.97 B), 26 ETH perps (OI $18.13 B) and 33 BTC perps (OI $32.48 B).

Fields per ticker in `/derivatives` (types seen): `market` string, `symbol` string, `index_id` string, `coin_id` string|null, `rwa_id` null|string, `exchange_id` string, `price` **string**, `price_percentage_change_24h` number, `contract_type` string (only `perpetual` on page 1), `index` number, `basis` number, `spread` number|null, `funding_rate` number, `open_interest` number (USD), `volume_24h` number (USD), `last_traded_at` number (unix seconds), `expired_at` null.
Sample: `{"market":"Binance (Futures)","symbol":"SOLUSDT","index_id":"SOL","coin_id":"solana","exchange_id":"binance_futures","price":"56.66","contract_type":"perpetual","index":56.75484687,"basis":0.0967,"spread":0.02,"funding_rate":0.01,"open_interest":588514062.14,"volume_24h":1290150593.84,"last_traded_at":1797024950,"expired_at":null}`.

`/derivatives/exchanges/{id}?include_tickers=unexpired` lists every ticker of one venue (Binance 853, Hyperliquid 359, Bitget 986), with different names: `open_interest_usd`, `index_basis_percentage`, `bid_ask_spread`, `h24_volume`, `h24_percentage_change`, `last`, `last_traded`, `converted_volume`, `converted_last`, `trade_url`, `base`, `target`. **Its `funding_rate` is rounded to 3 decimals** (Binance BTCUSDT 0.002 there vs 0.001502 in `/derivatives`), so don't use it for funding.

CoinGecko's `funding_rate` next to each venue's own API. The venue's current (predicted) rate and recent settled rates are raw fractions. CoinGecko's tickers were last updated 21:35:50 UTC; the venue calls were made at about 21:40.
| Coin | Venue | CoinGecko `funding_rate` | Venue's own rate | Venue interval | CoinGecko ÷ venue |
|---|---|---|---|---|---|
| SOL | Binance SOLUSDT | 0.01 | 0.00010000 (predicted) | 8 h | 100 |
| SOL | Bybit SOLUSDT | 0.01 | 0.0001 | 8 h | 100 |
| SOL | OKX SOL-USDT-SWAP | 0.01 | 0.0001 | 8 h | 100 |
| ETH | Bitget ETHUSDT_UMCBL | -0.0008 | -0.000008 | 8 h | 100 (exact) |
| BTC | Bybit BTCUSDT | 0.001059 | 0.00001059 | 8 h | 100 (exact) |
| BTC | Binance BTCUSDT | 0.001502 | 0.00001464 (predicted, 5 min later) | 8 h | 103 (the predicted rate moves) |
| ETH | Binance ETHUSDT | 0.000388 | 0.00000471 → 0.00000489 a minute later (predicted); last settled 16:00 = -0.00000326 | 8 h | ≈ 80 (moving), so it's not the settled rate |
| BTC | Bitget BTCUSDT_UMCBL | 0.0025 | 0.000024 | 8 h | 104 |
| BTC | OKX BTC-USDT-SWAP | -0.00442 | -0.0000439 | 8 h | 101 |
| ETH | Hyperliquid ETH-USD | 0.00009303 | settled 21:00 = 0.0000009303 | **1 h** | 100 (exact) |
| BTC | Hyperliquid BTC-USD | -0.00161573 | settled 21:00 = -0.0000161573 | **1 h** | 100 (exact) |
| SOL | Hyperliquid SOL-USD | 0.001 (exchange endpoint, rounded) | settled 18:00–21:00 = 0.0000125 each hour | 1 h | 80 (rounding: 0.00125 → 0.001) |

**Conclusion: `funding_rate` is a PERCENT (venue fraction × 100) per the venue's OWN funding interval.** It's not normalized: 8 h on Binance/Bybit/OKX/Bitget, 1 h on Hyperliquid. For 8-hour CEX venues it follows the venue's live predicted rate, as of CoinGecko's last update. For Hyperliquid it equals the last settled hourly rate. The docs only say "Derivative funding rate" (no unit). SOL's 0.01 on three CEX venues is the standard 0.01%/8 h floor (0.0001).
Consequence: an average across venues mixes per-8 h and per-1 h numbers. A 1-hour 0.00125% is the same yearly cost as 0.01% per 8 h, but reads 8× smaller.

### 3. Historical funding rate or historical open interest: NO
`https://docs.coingecko.com/llms.txt` (HTTP 200, 298 lines) lists these Derivatives endpoints: Derivatives Tickers List, Derivatives Underlying Assets List, Derivatives Underlying Assets List with Data, Derivatives Exchanges List, Derivatives Exchanges List with Data, Derivatives Exchange Data by ID. None takes a date or range, and the docs show no chart or history endpoint for derivatives. The history/chart endpoints in the index are all for coins, supply, RWAs, spot exchange **volume** (`/exchanges/{id}/volume_chart`, not derivatives), treasuries, NFTs, global market cap, fear & greed, and onchain pools/tokens/holders.
So funding and OI history must be collected by us, e.g. by storing each snapshot. The market snapshot job already keeps a row per refresh in `market_snapshots`.

### 4. `/derivatives/underlyings`: exact field names
`id, symbol, name, underlying_type, current_price, price_change_percentage_24h, open_interest, open_interest_change_percentage_1h, open_interest_change_percentage_24h, funding_rate, total_volume` (the docs say current_price, open_interest and total_volume are USD; the OI changes are percent).
- **1 h OI change: `open_interest_change_percentage_1h`**
- **24 h OI change: `open_interest_change_percentage_24h`**
- `/derivatives/underlyings?coin_ids=solana,ethereum,bitcoin` → 3 rows, e.g. SOL: `{"open_interest":3470158943.46,"open_interest_change_percentage_1h":0.3677,"open_interest_change_percentage_24h":1.0540,"funding_rate":0.012086858614868825,"total_volume":61998621438.01}`; ETH funding 0.000879, BTC -0.000423.
- The underlyings `funding_rate` is CoinGecko's aggregate across venues (SOL 0.0121 sits between the venues' 0.01 and Hyperliquid's 0.00125). It's the same percent unit, and per section 2 it mixes 8 h and 1 h venues.

### 5. `/global/fear_and_greed_chart`
- Top-level key `fear_and_greed`: an array of `[timestamp_ms, value 0–100, sentiment]`. Sentiment is one of `extreme_fear` (0–30), `fear` (31–45), `neutral` (46–55), `greed` (56–70), `extreme_greed` (71–100), per the docs.
- One point per UTC day, stamped **00:00 UTC**. The docs: "The last completed UTC day (00:00) is available around 3 hours after midnight (03:00 UTC)."
- At 2026-12-11 21:42 UTC the latest point was **`[1796860800000, 16, "extreme_fear"]` = 2026-12-10 00:00 UTC** (the completed day before). `days=1` → 1 point, `days=7` → 7 points (15, 15, 15, 12, 14, 14, 16 for 4–10 Dec).
- The current (intraday) value is on `/global` instead: `data.fear_and_greed_index = {"value": 16, "sentiment": "extreme_fear"}`. It has no timestamp of its own; `data.updated_at` was 2026-12-11 21:41:04 UTC.

### What this changes (findings only, no code changed)
- Crowding uses the funding RANK from underlyings, so the unit doesn't matter for it. But a coin whose open interest sits mostly on hourly venues (Hyperliquid) looks less crowded than it is, because hourly rates read about 8× smaller.
- A rule that compares funding to a fixed number would need per-venue intervals. Use the 8-hour CEX tickers, or convert: 8 h-equivalent = hourly × 8.
- Run-up 4h can use 90 days of hourly prices in one call. The snapshot job's `days=1` (5-minute points) stays the source for 1h.
- `/derivatives` needs `per_page=250` and paging for full coverage (we don't call it today).
- The 9 Dec notes above (rows 12–13 "unit NOT documented") are answered by section 2.
