# CoinGecko endpoints on our Analyst key

Checked 2026-12-09 06:49 UTC with `pnpm check:coingecko` (scripts/check-coingecko.ts),
Pro API `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`. 10 calls in this run. Re-run to refresh; values are a snapshot.
Data shown in the product must say "Data by CoinGecko" (ATTRIBUTION in apps/server/src/services/coingecko.ts). Never used to train models.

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
