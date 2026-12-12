# SPEC-MAP: spec section → code → tests

The spec is `SPEC.md` (v2.4 + the v2.4.1 addendum). Code paths are relative to `math-lab/`.
The Tests column names the `describe` blocks in `test/`; the Spec coverage page runs them live.
"—" = not built yet (a later stage).

| Spec section | What | Code | Tests | Stage |
| --- | --- | --- | --- | --- |
| Notation and base series | r_h = ln(P_h / P_h−1); dedupe, sort, gap check | src/core/market/series.ts → buildCloses; ewma.ts → ewmaSeries | series (spec Axis 1 Step 2); EWMA (spec Axis 1 Step 1) | 1 |
| Axis 1 Step 1 | EWMA, λ = 0.5^(1/12), seed = variance of first 24 returns, 48 h warm-up | src/core/market/ewma.ts → ewmaUpdate, ewmaSeries, usableSigma | EWMA (spec Axis 1 Step 1) | 1 |
| Axis 1 Step 2 | gap > 1 h: no return; gap > 6 h: restart + fresh warm-up | src/core/market/ewma.ts → ewmaSeries | EWMA (spec Axis 1 Step 1) | 1 |
| Axis 1 Step 2 | percentile, ties count half, 360-day trailing, strictly before t, ≥30 days (addendum Q1) | src/core/market/percentile.ts → percentileRank, trailingPercentiles | percentile (spec Axis 1 Step 2) | 1 |
| Axis 1 Step 3 + Hysteresis | enter/exit levels, dwell, null → unknown → restart | src/core/market/hysteresis.ts → step, replay, volatilityConfig | hysteresis (spec Hysteresis and stability) | 1 |
| Axis 2 | z₂₄ with σ from 24 h earlier; last completed close; null across gaps/warm-up | src/core/market/trend.ts → trendZ, trendSeries; hysteresis.ts → trendConfig | trend (spec Axis 2); hysteresis (spec Hysteresis and stability) | 1 |
| Axis 3 | zones, 03:00 UTC publication rule, 36 h staleness | src/core/market/sentiment.ts → zoneOf, sentimentAt | sentiment (spec Axis 3) | 1 |
| v3 Layer 1 crowding (info only) | predicted venues only, 40% weight cap, ≥3 of 4, Hyperliquid cross-check, coverage label | src/core/market/crowding.ts → crowdingInfo, capWeights, weightedMedian, to8h | crowding info-only (v3-minimal Layer 1) | 1 |
| Axis 5 | IANA tz windows, wrap past midnight, null when unset | src/core/market/hours.ts → inTradingHours | trading hours (spec Axis 5) | 1 |
| Hysteresis (replay) | same state machine replayed hour by hour | src/core/market/replay.ts → replayAsset | hysteresis (spec Hysteresis and stability) | 1 |
| Validation plan 1-2 | worked numbers; replay shares + changes/day, warmed-up part separate | test/market.test.ts; src/report/market-stats.ts | EWMA (spec Axis 1 Step 1); trend (spec Axis 2) | 1 |
| Failure modes (freshness) | per-source freshness: price 3 min, hourly +15 min, derivatives 15 min, F&G 36 h | src/report/market.ts → buildMarketResult (Today card) | — | 1 (display only) |
| v3 Layer 3: episodes | first open → full close/liquidation per position account; side flips split; partial exits inside; collateral top-ups never start one | src/core/episodes/episodes.ts → buildEpisodes | episodes on real transactions (owner's wallet); episodes: synthetic edge cases | 2 |
| v3 Layer 3: episode collateral + outcomes | collateral = all deposits (withdrawals not subtracted); bad = net ≤ −0.5 × collateral or liquidated; any loss; loss % of collateral; R descriptive | src/core/episodes/episodes.ts → buildEpisodes; ui Wallet.tsx → rOf | episodes on real transactions (owner's wallet); episodes: synthetic edge cases | 2 |
| PnL reconciliation | net PnL vs Jupiter's own pnlDelta − fees, per episode | src/core/episodes/episodes.ts (reconcileResidual); src/report/wallet.ts → checks | episodes on real transactions (owner's wallet) | 2 |
| CLAUDE.md "unknown → couldn't read, never guess" | v0/v1 transactions; unreadable → episode incomplete; older (shorter) events decoded only as a clean prefix of today's IDL | src/data/jupiter.ts → parseTx; src/data/legacy-events.ts → decodeEventPrefix | legacy event layouts (2024-era, before fields were appended); episodes: synthetic edge cases | 2 |
| v3 Layer 2 item 4 + addendum 4, 11 | stop history (create / move / cancel / keeper cleanup / executed), 2-minute attach rule, no_stop_at_open, stop widening, added_to_loser; false only with complete history | src/core/episodes/episodes.ts; src/data/jupiter.ts (position-account method) | episodes on real transactions (owner's wallet); episodes: synthetic edge cases | 2 |
| v3 Layer 2 items 1-3, 5 | cooldown_min, risk_pct, collateral_exposure_pct, size thresholds, size_ratio, chase_z (σ ≤ 1e-6 → null), day_loss_pct, local day | src/core/facts/live.ts | Layer 2 live facts (v3-minimal) | 2 |
| v3 Layer 2: account value | onchain wallet balances (CoinGecko) + perps equity | src/report/wallet.ts → accountValue | — | 2 (live check, no unit test) |
| v3 Layer 3: T1-T8 at open | history-safe conditions; T3 SOL only (GeckoTerminal 1-min), ETH/BTC null | src/core/facts/episode-facts.ts → episodeFacts | T1-T8 at an episode's open (v3-minimal Layer 3) | 2 |
| v3 Layer 3: shrinkage + comparison score | p0 = (B + 0.5) / (N + 1); θ̂ = (x + 10·p0) / (n + 10); P(θ_in > θ_out) by numerical integration | src/core/discovery/stats.ts → baseRate, shrunk, comparisonScore | shrinkage and comparison score (v3-minimal) | 3 |
| v3 Layer 3: luck check | one-sided permutation within UTC calendar weeks; unit = session when the label is constant inside every session of the week, else episode; B = 10,000; plus-one p; ≥ 6 informative weeks; BH q = 0.10 over all 8 with untestable = p 1 | src/core/discovery/stats.ts → strata, permutationTest, benjaminiHochberg | week-stratified permutation test | 3 |
| Addendum 9 + decision (c) | sessions break after > 4 h without a trader action; liquidations don't extend; a session belongs WHOLE to the week it starts in | src/core/discovery/engine.ts → sessionsOf, rowsOf | sessions and weeks | 3 |
| v3 Layer 3: stability, labels, coach JSON | both chronological halves T > 0 with ≥ 4 in each; not enough data / early sign / pattern; T_obs ≤ 0 never a pattern; neutral sentence when the group did better; remind suggestion pre-ticked only at ≥ 50 | src/core/discovery/engine.ts → runTests, sentence | labels, stability and the coach | 3 |
| v3 Layer 3: simulations | null (independent AR(1) within weeks, gates tests); within-week confounding stress test (informational); planted +0.20 / +0.30 | src/core/discovery/sim.ts; scripts/stage3.ts | simulation generators | 3 |
| Playbook fit, trading hours (unchanged from v2.4) | in / off / unknown; hours | src/core/market/hours.ts (hours only) | trading hours (spec Axis 5) | hours: 1; playbook: not in v3 stage plan |
