# Tilt Math Lab: report

Spec: `SPEC.md` (v3-minimal on top; v2.4 + addendum v2.4.1 below it for reference). Mapping of every section to code and tests: `SPEC-MAP.md`.
Run it: `cd math-lab && pnpm i && pnpm dev` → http://localhost:5180 (API on 5181). `pnpm test` runs every test.
Market data: Data by CoinGecko.

## Summary in plain language (12 Dec 2026, end of Stage 3)
**What works, on real data:**
- **Market weather.** Volatility, trend and mood are computed hourly for SOL, ETH and BTC over 720 days. On ≥ 98.6% of days they change state 3 times or fewer. Crowding is shown as info only.
- **A wallet's full Jupiter Perps history.** It is read completely, including 2024-era events, and split into position episodes. Our PnL matches Jupiter's own numbers on all 599 closed episodes across four wallets, to the cent and beyond.
- **Your stop history is exact.** The $58 stop, its cancel-and-recreate at $55, and the keeper cleanups are all there. The $52 move Tilt blocked is correctly absent.
- **The five live checks** are implemented and tested as pure functions, as are T1–T8 at each episode's open.
- **The 8-test engine:** counts, shrinkage, comparison score, the week-stratified luck check, BH, stability, labels and coach sentences. It runs on all four wallets in under a second. **It found no patterns.** For Wallet A, that is a meaningful "no" (see Stage 3).
- **The null simulation keeps false alarms within budget:** any "pattern" appears in 7.1% of 1,000 fake histories, against a 10% target. One test (T5) runs slightly hot and is now descriptive only.

**What isn't available, and why:**
- **No historical account value**, so risk_pct, collateral_exposure_pct and day_loss_pct work live only.
- **No historical chase for ETH and BTC.** The wrapped-token pools are too thin. SOL history starts in May 2026.
- **T4 (no stop at open) can never be a pattern yet.** Wallet A never set a stop, so the simulation couldn't check it. A test that can't be checked stays descriptive.
- **Shared within-week drift is a blind spot.** If a stretch of the week makes both a situation and losses more common, the luck check can be fooled. The stress test shows this clearly for T1, T2, T5 and T8. This is an inherent limit of observational data: it's stated, not solved.
- **Small histories:** it needs about 300 episodes to find a +20-point effect two times in three. At 50 episodes it gives "early sign" reliably and almost never "pattern".

## Stage 1 follow-up decisions (12 Dec, after the switch to v3-minimal)
- **Crowding is info-only.**
  - It uses only the four predicted-rate venues, with any venue capped at 40% of the weight and at least 3 of the 4 required. Hyperliquid is shown as a cross-check.
  - Label: "Info only · coverage X% of reported OI".
  - Today it reads **normal** for all three assets: SOL F = 0.0100, ETH 0.0008, BTC −0.0001 (% per 8 h). Coverage is 34% / 43% / 37%, and Binance is capped at 40% for each.
- **Trend dwell is now 6 h.** Share of warmed-up days with ≤ 3 trend changes: **SOL 98.6%, ETH 98.6%, BTC 98.9%** (it was 90–94% with a 3 h dwell). The maximum is now 4 changes a day. Volatility: 99.7–100%.
- **All Stage 1 interpretations are approved.** That includes Fear & Greed's 36 h measured from publication, the population variance seed, and the 40% cap redistributing pro rata.

## Stage 1: market engine on real data (12 Dec 2026)

### What was fetched
- Hourly closes for SOL, ETH and BTC, 720 days (addendum Q1), each as eight chained 90-day `market_chart/range` requests.
  - Every window returned 2,161 points: both ends are whole hours, so they are inclusive.
  - That gives 17,288 points per asset. 7 window-boundary duplicates were dropped, leaving **17,281 hourly closes per asset**, with 0 gaps and 0 misaligned points.
  - The range is 22 Dec 2024 00:00 → 12 Dec 2026 00:00 UTC.
- Fear & Greed history: 849 days, 14 Aug 2024 → 10 Dec 2026. The current value comes from `/global`.
- Derivatives snapshot at 12 Dec 00:07 UTC: **27,631 tickers over 111 pages**, plus 1,716 underlyings, plus simple/price.
- **API calls:** 194 CoinGecko calls in total.
  - 40 of them were a first snapshot attempt stopped by a safety cap of 40 pages; that cap was raised to 200.
  - A rerun from cache costs **0 calls**. The server prints the count on every start.

### Worked numbers (unit tests)
| Spec example | Expected | Got |
| --- | --- | --- |
| EWMA: σ 0.80%, a 2.0% move | σ² 0.0000829, σ 0.91% | 0.0000829, 0.910% ✓ |
| λ half-life | λ¹² = 0.5 | 0.5 (exact) ✓; a shock's σ² contribution halves after 12 quiet hours ✓ |
| Trend: $60.00 → $63.60, σ 0.80% | z = 1.49, up | 1.4868, up ✓ |

**34 tests, all passing.** Besides the worked numbers they cover:
- **Volatility:** EWMA seed and warm-up; gap handling (no return across a 2–6 h gap, restart after more than 6 h); percentile ties and the strictly-before-t rule.
- **Hysteresis:** no flicker for values hovering 64–70 around 67; dwell; null → unknown → restart.
- **Trend:** null across a gap or warm-up.
- **Sentiment:** Fear & Greed at 02:59 vs 03:01 UTC; 36 h staleness.
- **Trading hours:** a window wrapping past midnight.
- **Crowding:**
  - normalising each venue to % per 8 h, and clipping
  - the weighted median against a broken feed
  - dominance and <3 venues; coverage
  - the 1% open-interest floor and the per-venue ticker choice (Q2)
  - choosing the predicted or settled subset
  - phase-2 thresholds that keep their sign when funding is mostly negative
  - the joint hysteresis rule

### Replay results: fully warmed-up part (19 Dec 2025 → 12 Dec 2026, full 360-day baseline)
| | SOL | ETH | BTC |
| --- | --- | --- | --- |
| Volatility high / normal / low | 26.0 / 26.7 / 47.3% | 28.1 / 27.0 / 44.9% | 38.5 / 29.2 / 32.3% |
| Volatility changes/day, mean / max (days over 3) | 0.78 / 3 (0) | 0.80 / 4 (**1**) | 0.77 / 3 (0) |
| Trend up / ranging / down | 16.0 / 63.9 / 20.1% | 14.4 / 67.6 / 18.0% | 15.4 / 65.2 / 19.4% |
| Trend changes/day, mean / max (days over 3) | 1.51 / 6 (**22**) | 1.39 / 6 (**22**) | 1.51 / 7 (**37**) |
| Raw z: above +1 / inside / below −1 (noise: 16 / 68 / 16) | 14.0 / 68.4 / 17.6% | 12.5 / 71.3 / 16.2% | 13.5 / 69.2 / 17.3% |
| sd(z) (1.00 if √24 scaling were exact) | 1.19 | 1.32 | 1.25 |
| Raw ±1 crossings per day | 2.31 | 2.09 | 2.26 |
| Sentiment (same for all three) | extreme fear 46.1%, fear 38.3%, neutral 14.0%, greed 1.7% | | |

The first part of the download, while the baseline was still filling, is reported separately in the UI and in `pnpm replay:market`. The numbers are similar.
- There, volatility is unknown 8.8% of the time: the first 30 days plus the 48 h warm-up.
- Sentiment was never null: Fear & Greed has no gap longer than 36 h in the whole download.

**Reading these results:**
1. **Volatility meets the ≤ 3 changes/day target**, apart from one day for ETH. Hysteresis visibly widens the extremes. Plain cut-offs would give SOL 22.0% high and 44.3% low; with hysteresis it is 26.0% and 47.3%, because a label is held until the exit level.
2. **Trend misses the target on 6–10% of days.** It averages about 1.5 changes per day, but busy days reach 6–7. A 3-hour dwell still allows up to 8 changes a day, and raw z crosses ±1 more than twice a day on average.
3. **Trend's tail shares are close to the 16/68/16 noise baseline, but sd(z) is 1.19–1.33.** The √24 scaling understates how wide the distribution is: its middle is narrower and its tails fatter. The spec already calls z an approximation, and this measures by how much.
4. **Sentiment:** the last year was mostly fear. Zones change at most once a day, as they must.

### Today (12 Dec 00:07 UTC)
| | SOL | ETH | BTC |
| --- | --- | --- | --- |
| Volatility | high, 78th pct, σ 0.78%/h | high, 77th pct, σ 0.72%/h | high, 92nd pct, σ 0.75%/h |
| Trend | ranging, z −0.33 | ranging, z +0.01 | ranging, z +0.03 |
| Sentiment | extreme fear, 16 (the 10 Dec value) | same | same |
| Crowding | **unknown** | **unknown** | **unknown** |

### Crowding: what the spec's rules do on real data
These are consequences of the spec as written, not bugs. Each one needs your decision.
- **A. Binance dominance makes crowding unknown for all three assets.** Binance carries 55.6% (SOL), 68.5% (ETH) and 55.6% (BTC) of mapped-venue open interest, above the 50% limit.
  - With the current venue map, crowding will almost always be unknown.
  - For reference, the "diagnostic only" reading without that rule would be balanced for all three. For example, SOL has F = 0.0100%/8h with ΔOI +2.86%.
- **B. The predicted-vs-settled agreement check can never run.** Hyperliquid is the only settled-rate venue, and the rule needs at least 2 per subset. So the predicted subset is always used and always marked low-confidence, and the Hyperliquid sensitivity check is the same thing.
- **C. Coverage is below 50% for every asset**: SOL 37.9%, ETH 46.0%, BTC 40.7%. So it is always low-confidence too.
  - Much of the unmapped open interest is on venues such as KCEX, CoinUp, BYDFi, WEEX and CoinW, whose reported OI looks implausibly large.
  - The denominator therefore may not be trustworthy.
- **D. No crowding history exists yet.** CoinGecko serves no history, and the lab doesn't read the production database. So crowding is evaluated on today's snapshot only, with plain cut-offs (the restart rule). ΔOI₂₄ uses CoinGecko's underlyings figure, flagged as a broader population.

### Interpretations I made where the spec is silent (all approved 12 Dec)
1. **"Plain variance" for the seed** = population variance around the mean. By the time warm-up ends, the seed's weight is λ²⁴ = 25%.
2. **Fear & Greed "older than 36 h"** is measured from *publication* (03:00 UTC the next day), not from the 00:00 stamp.
   - Measured from the stamp, every value would arrive already 27 h old and go null 9 h later, so sentiment would be null most of every day.
   - Measured from publication, one missed day is tolerated and two are not.
3. **Percentile reference:** warm-up hours are left out, and N counts only usable σ values.
4. **Leaving a bucket:** the new state is the plain cut-off bucket. A jump from high straight to ≤30 goes to low, not to normal.
5. **Restart:** the very first valid value is also a "restart", so the dwell blocks a change in the first hours after any unknown period.
6. **Trading-hour windows are half-open:** 09:00–23:00 includes 09:00 and excludes 23:00.
7. **Stale venue:** a venue whose last trade is more than 15 min before the snapshot is dropped. This didn't happen today.
8. **Predicted/settled "same bucket"** compares the funding bucket (high / neutral / low). ΔOI is shared by both subsets.
9. **Weighted median:** if the cumulative weight lands exactly on half, it takes the midpoint of the two values.

### Not done in Stage 1 (by design)
- GeckoTerminal 1-minute candle availability (addendum Q7) is checked at the start of Stage 2, where it's first needed.
- Crowding hysteresis over time needs our own 5-minute snapshots; none exist yet.

## Stage 2: episodes and facts on real wallets (12 Dec 2026)

### How a wallet's history is read (and why it's complete)
1. **Every Jupiter position account can be derived.** It is a PDA of (owner, pool, market custody, collateral custody, side). We derive all 24 for a wallet: 3 markets × 4 collaterals × 2 sides.
2. **Every relevant instruction names the position account.** In the IDL, all 21 Perps instructions that change a position *or one of its stop/target requests* take the `position` account. So a position account's full signature history contains:
   - every open, add, reduce and close
   - every liquidation and collateral change
   - every stop create, update, cancel and execution, including keeper-signed ones
3. **Nothing is sampled.** Each list is paged back to its first signature, and every transaction is fetched (base64 v0/v1) and cached by signature.
4. **What gets decoded where:**
   - Position changes come from Jupiter's own events, which carry exact USD amounts.
   - Stop and target prices come from the instruction arguments. The stop events carry no trigger price.
5. **Unreadable means unknown, never "no".** If a transaction can't be parsed, or a stop/decrease request was created by an instruction we can't decode, every overlapping episode is marked incomplete. Facts that need complete history then become unknown, never false.
6. **A retired instruction is handled from its event.** Jupiter's 2024 program used a request-closing instruction (`2869d9bc…`) that isn't in today's IDL. It is always keeper-signed, and its `ClosePositionRequestEvent` names the request it closed, so that order is retired as a keeper cleanup.

### Historical intraday prices (GeckoTerminal 1-minute candles, via the CoinGecko API)
| Asset | Deepest USDC pool | Liquidity | 1-min history | Missing minutes | vs CoinGecko hourly close (median / p95) |
| --- | --- | --- | --- | --- | --- |
| SOL | Orca SOL/USDC | $14.3M | from ~1 May 2026 | ~0 | 9–19 / 24–55 bp |
| ETH (WETH proxy) | Orca WETH/USDC | $0.13M | from ~1 May 2026 | 27–57% | 13–20 / 30–49 bp |
| BTC (WBTC proxy) | Orca WBTC/USDC | $0.10M | all 720 d | 0.3–24% | 6–33 / 33–156 bp |

**Decision (written into SPEC.md v3-minimal, T3):**
- Historical chase_z uses SOL only, from about 1 May 2026.
- ETH and BTC historical chase_z is null.
- Live chase_z at the click is unchanged.
- Cost of the check: 30 CoinGecko calls, plus 25 cached.
7. **Older events are shorter, and they're decoded as a clean prefix.** Jupiter appended fields to its events over time; the 2024-era versions lack the trailing fee breakdown and `positionPrice`. Today's IDL decoder refuses them. The first run dropped those episodes silently: Wallet B showed 15 episodes instead of 138. `src/data/legacy-events.ts` now decodes the longest prefix of today's layout and accepts it **only if the bytes end exactly on a field boundary**. A layout changed in the middle would not land on one, so it stays undecodable and makes the episode incomplete. Every money field the math uses (size, collateral, paid out, price, pnlDelta, feeUsd) is in the prefix. Result: only 3 events in all four wallets remain undecodable (1 episode incomplete).

### Proof point: stop history on the owner's wallet
**History shows exactly what was signed, and blocked actions are correctly absent.**
- **8 Dec, episode 1** (SOL long opened 01:50:27):
  - stop created at **$58** (01:55:19)
  - **cancelled, and recreated at $55**, in one transaction (01:56:45). This was the pre-Tilt hold test.
  - Jupiter's keeper **cleaned up** the $55 order after the close (01:57:26, signed by the keeper, not the trader).
- **The $55 → $52 move is not on chain, and that is correct.** Tilt blocked it live, so Phantom never signed it.
- **Cancelled orders appear:** 1 trader cancel and 4 keeper cleanups across the 9 episodes. Stops at open: episodes 3 ($58), 8 ($55) and 9 ($58). The other 6 had no stop at open; episode 1's stop came 4 m 52 s after the open, outside the 2-minute rule.
- **Cross-check:** the wallet's own signature list has 61 signatures, 29 of which touch Jupiter Perps. **0 are missing** from the position-account history. The 2 extra position-account transactions are keeper-signed and appear only there.

### The four wallets
The public wallets were chosen by `pnpm find:wallets`: active Jupiter Perps traders with 150–2,500 signatures and the most position accounts. They are anonymised in the UI.

| | Your wallet | Wallet A | Wallet B | Wallet C |
| --- | --- | --- | --- | --- |
| History | 8–10 Dec 2026 | Nov 2024 → Dec 2026 | Nov 2024 → Dec 2026 | Apr 2024 → Dec 2026 |
| Transactions (failed) | 31 (2) | 2,112 (1,018) | 1,452 (659) | 901 (461) |
| Unreadable | 0 | 0 | 0 | 0 |
| Episodes / complete | 9 / 9 | 373 / 373 | 138 / 138 | 82 / 81 |
| Markets | SOL long | all 6 | all 6 | 5 |
| Closed | 9 | 371 | 138 | 81 |
| Liquidated | 0 | 111 | 7 | 1 |
| **Bad** (net ≤ −½ collateral or liquidated) | 0 | **117** | 9 | 1 |
| Any net loss | 9 | 174 | 52 | 41 |
| Σ net PnL | −$0.45 | −$3,268.33 | −$15,395.33 | +$86.62 |
| Account value now (wallet + perps) | $14.07 + $0 | $2.79 + $45.77 | $4.59 + $0 | $4.83 + $11.67 |

**Checks, on every wallet:**
- **PnL reconciliation:** our net PnL (paid out − all collateral in) matches Jupiter's own fields (signed pnlDelta − every fee) on **every closed episode**, to **$0.000000**. That is 599 closed episodes.
- **Entry price:** our tracked average entry matches the entry Jupiter reports on 281 reduce/close events, with the largest difference 0.0000%. Older events don't carry `positionPrice`, so those can't be compared.
- **Collateral-only changes:** 2 (in Wallet C). Neither started an episode; v3 has no lot ledger.
- **Side flips:** none. The split rule is covered by a synthetic test.
- **Stops:** Wallet B is the stop user, with 47 stop creates, 32 stop moves and 6 stop executions. Wallet A almost never sets one: T4 "no stop at open" is true on all 371 episodes.

### T1–T8 at open (counts only: yes / no / unknown; significance is Stage 3)
| Test | Yours | A | B | C |
| --- | --- | --- | --- | --- |
| T1 cooldown < 15 min after a losing close | 3/6/0 | 58/313/0 | 18/120/0 | 1/80/0 |
| T2 size ≥ 2× median of previous ≤ 19 | 1/3/5 | 62/304/5 | 16/117/5 | 12/64/5 |
| T3 chase_z > 2 (SOL from May 2026) | 0/9/0 | 9/80/282 | 0/0/138 | 0/0/81 |
| T4 no stop at open | 6/3/0 | 371/0/0 | 136/2/0 | 72/8/1 |
| T5 ≥ 2 losing closes earlier that day | 4/5/0 | 58/313/0 | 22/116/0 | 2/79/0 |
| T6 volatility high | 9/0/0 | 135/127/109 | 43/41/54 | 11/30/40 |
| T7 trend against the trade | 0/9/0 | 71/228/72 | 28/84/26 | 14/39/28 |
| T8 Fear & Greed ≤ 30 or ≥ 71 | 9/0/0 | 100/203/68 | 36/76/26 | 22/31/28 |

**Why values are unknown:**
- **T3:** every SOL episode since May 2026 got a value. 366 are unknown because they predate the SOL candle history, and 135 because they are ETH/BTC (null by the T3 decision).
- **T6–T8:** unknown before the market engine has enough history. A percentile needs 720 earlier hourly values, so volatility is unknown before about Jan 2025. Fear & Greed can be stale.
- **T2:** unknown until a wallet has 5 earlier openings.
- **No historical account value exists**, so risk_pct, collateral_exposure_pct and day_loss_pct are live-only. They are tested as pure functions, and the live account value is shown per wallet.
- **"Today"** for T5 is UTC for the public wallets (labelled) and Asia/Kolkata for yours (confirmed).

Wallet A is the useful test bed for Stage 3: 371 closed episodes and 117 bad ones. The other wallets have few bad outcomes (9, 1, 0), so none of their tests can show a pattern.

### Calls (all cached; a rerun of `pnpm stage2` costs 0)
- **Helius:**
  - Owner wallet: 55
  - Finding the 3 wallets: 642
  - Wallet A: 2,203
  - Wallet B: 1,495
  - Wallet C: about 950 (its log line wasn't captured)
  - Account reads, plus the owner's own signature list: 147
  - **Total: about 5,500**, spread over 20+ minutes. The Helius free-tier limits were respected (125 ms gap).
- **CoinGecko:**
  - GeckoTerminal check: 30
  - SOL 1-minute windows plus the 4 wallet-balance reads: 134
  - **Total: 164**
- CoinGecko data is attributed on every page that shows it and is not used to train anything.

## Stage 3: the 8-test engine and the simulations (12 Dec 2026)
Run it with `pnpm stage3`. It takes about 8 s, makes no API calls, and every result uses fixed seeds. Pages: **3 · Discovery** and **4 · Simulations**.

### How the engine decides (per test, per wallet)
1. **Who counts.** Closed episodes with a known outcome, where the condition had a known value at open. Unknowns sit out.
2. **Shrinkage.**
   - Base rate: p0 = (bad + 0.5) ÷ (episodes + 1), taken over all the trader's closed episodes.
   - Each group's rate is pulled toward p0 with weight m = 10.
   - Comparison score = P(θ_yes > θ_no) from the two Beta posteriors, by exact numerical integration. It agrees with a 200,000-draw Monte Carlo to within 0.005. It is a ranking score, not a calibrated probability.
3. **Luck check.**
   - T = bad rate when the condition held, minus the bad rate otherwise.
   - Labels are shuffled 10,000 times, but only within the same UTC calendar week.
   - A week's whole sessions are shuffled when the label is constant inside every session of that week; otherwise single episodes are.
   - A session belongs whole to the week it starts in (decision (c)).
   - p = (1 + hits) ÷ (B + 1).
   - It needs ≥ 8 yes, ≥ 8 no and ≥ 6 informative weeks; otherwise the test is untestable and enters BH as p = 1.
4. **BH at q = 0.10 over all 8.**
5. **Stability:** T > 0 in both chronological halves, each with ≥ 4 in the group.
6. **Labels.**
   - *Not enough data*: fewer than 5 in the group.
   - *Early sign*: 5 or more.
   - *Pattern*: needs every gate, which means ≥ 8 / 8, ≥ 6 weeks, T > 0, BH, both halves, and passing the null simulation.
7. **Coach output.** JSON per test plus a template sentence. When the group did *better*, the sentence is neutral ("…went badly less often than your other trades"), never a warning. A pattern suggests a remind-level rule, pre-ticked only with ≥ 50 episodes.

### Results on the four wallets
**No test reached "pattern" on any wallet.**

**Wallet A** (the main case study: 371 closed, 117 bad, p0 31.6%, 161 sessions, 58 active weeks):

| Test | Bad when yes | Bad otherwise | Score | p | Halves | Label |
| --- | --- | --- | --- | --- | --- | --- |
| T1 within 15 min of a losing close | 16/58 (28%) | 101/313 (32%) | 0.25 | 0.85 | no | early sign (better) |
| T2 size ≥ 2× usual | 19/62 (31%) | 97/304 (32%) | 0.42 | 0.34 | no | early sign (better) |
| T3 chase_z > 2 (SOL since May) | 3/9 | 34/80 | 0.22 | 0.71 | can't judge | early sign (better) |
| T4 no stop at open | 117/371 | none | — | untestable | — | early sign (no comparison) |
| T5 ≥ 2 losses earlier that day | 15/58 (26%) | 102/313 (33%) | 0.16 | 0.97 | no | early sign (better) |
| T6 volatility high | 49/135 (36%) | 43/127 (34%) | 0.66 | 0.74 | no | early sign |
| T7 against the trend | 29/71 (41%) | 72/228 (32%) | **0.91** | 0.53 | **same** | early sign |
| T8 extreme mood | 37/100 (37%) | 65/203 (32%) | 0.79 | 0.50 | no | early sign |

**What it means:**
- Wallet A's behavioural conditions (T1, T2, T3, T5) go with *fewer* bad outcomes, not more. Its losses come in liquidation clusters across several positions at once (e.g. SOL and BTC longs liquidated in the same minute), not after a single revenge trade.
- **T7 is the instructive case.** Trading against the trend went badly 9 points more often, and that held in both halves. But once labels may only move *within* a week, the gap disappears (p = 0.53). Those trades sat in bad weeks, and inside each week they did no worse. The engine correctly refuses to call that a pattern of the trader's.

**The other wallets:**
- **Wallet B** (138 closed, only 9 bad): the closest to a warning is T1, 3/18 vs 6/120 (score 0.91, p = 0.083). It is early sign only and doesn't pass BH. Most of B's other tests go the "better" way.
- **Wallet C** (81 closed, 1 bad) and **your wallet** (9 closed, 0 bad): too few bad outcomes for anything beyond counts.
  - Your T1, T2, T3, T5 and T7 are "not enough data".
  - Your T4 is an early sign with no difference: 0 of 6 vs 0 of 3.
  - All 9 of your trades opened in high volatility and extreme mood, so T6 and T8 have nothing to compare against.

### Simulation 1: null (gates the tests)
**Design.** Wallet A's real weeks, sessions and unknown-masks; 1,000 histories; 999 shuffles each.
- Labels and outcomes are each AR(1)-autocorrelated within the week but independent of each other.
- T6–T8 labels are fixed within a session.
- The strength is matched to Wallet A's lag-1 autocorrelation:

| Series | T1 | T2 | T3 | T5 | T6 | T7 | T8 | outcome |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wallet A target | 0.25 | 0.45 | −0.13 | 0.49 | 0.43 | 0.32 | 0.88 | 0.23 |
| Generator achieves | 0.25 | 0.45 | −0.08 | 0.49 | 0.47 | 0.50 | 0.88 | 0.23 |

The mismatches are explained:
- T3's target is negative, and AR(1) can't go below 0.
- For T6/T7, fixing labels within a session already makes them stickier than Wallet A, so their extra AR(1) strength is 0.

**Result.** A false positive is p ≤ 0.05 among testable histories (nominal 5%). A test fails if it is above 5% + 2 standard errors.

| Test | p ≤ 0.05 | Limit | Verdict | "Pattern" |
| --- | --- | --- | --- | --- |
| T1 | 6.3% | 6.4% | pass | 1.6% |
| T2 | 6.0% | 6.4% | pass | 1.2% |
| T3 | 2.0% (644 testable) | 6.7% | pass | 0.2% |
| T4 | n/a (never testable) | n/a | couldn't check → descriptive only | 0% |
| T5 | **7.2%** | 6.4% | **fail → descriptive only** | 2.2% |
| T6 | 3.0% | 6.4% | pass | 0.6% |
| T7 | 5.4% | 6.4% | pass | 0.8% |
| T8 | 5.2% | 6.5% | pass | 1.2% |

**Family-wide:** any test labelled "pattern" in **7.1%** of histories, against q = 10%.

**Note on T1 and T2.** Both pass, but only just (6.3% and 6.0% against 6.4%). Autocorrelated labels inside a week make the luck check slightly optimistic. The stability and BH gates absorb most of it: a full "pattern" appears in only 1–2% of histories per test.

**Gating decision (mine, please confirm): a test that couldn't be checked is treated like one that failed.** So T4 is descriptive only, alongside T5.

### Simulation 2: within-week confounding stress test (informational; does not gate)
**Design.**
- One shared within-week regime (AR(1), φ = 0.9) feeds both labels and outcomes.
- Each series' loading on it is tuned to the same Wallet A autocorrelations.
- Outcome loading 0.44; label loadings T1 0.54, T2 0.82, T5 0.87, T8 1.00.
- T3, T6 and T7 get loading 0 (see above), so this test says nothing about them.

**Result** (p ≤ 0.05 rate / labelled "pattern"):

| | T1 | T2 | T5 | T8 | T3 | T6 | T7 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p ≤ 0.05 | 83% | 95% | 96% | 68% | 3% | 4% | 5% |
| "Pattern" | 80% | 93% | 93% | 62% | 1% | 2% | 3% |

Any test labelled "pattern": 98% of histories.

**In plain words.** If a stretch of the week both makes a situation common and makes losses common, the engine will call it a pattern. Shuffling within weeks removes drift *between* weeks (as T7 on Wallet A shows) but not drift *within* one. This is the main reason every coach sentence says "an observation from your history, not a prediction".

### Simulation 3: planted effect (does it find a real one?)
**Design.**
- In-group bad rate = out-group + δ, with 25% of episodes in the group.
- Noise comes from the null generator, and the other 7 tests are null.
- Each history is a random stretch of Wallet A's structure; 500 histories per row.

| Episodes | Effect | "Pattern" (power) | ≥ "early sign" | Right direction |
| --- | --- | --- | --- | --- |
| 20 | +20 pts | 0.0% | 54% | 67% |
| 50 | +20 pts | 1.2% | 99% | 85% |
| 100 | +20 pts | 9.2% | 100% | 96% |
| 300 | +20 pts | **67.6%** | 100% | 99.8% |
| 50 | +30 pts | 2.8% | 97% | 95% |
| 100 | +30 pts | 24.4% | 100% | 99% |

**In plain words:**
- The engine is conservative. With fewer than about 100 episodes it will almost never claim a pattern, even for a real +20-point effect. It will reliably say "early sign", and point the right way 85–99% of the time.
- A real effect of this size becomes a "pattern" about two times in three at 300 episodes.
- The "≥ 6 informative weeks" and "≥ 8 / 8" gates are what hold back small histories. At 50 episodes, only 11–14% of histories are even testable.

### Decisions applied in Stage 3 (12 Dec)
- Null = independent AR(1) runs (gates). Shared regime = stress test only.
- p ≤ 0.05 rate against 5% + 2 SE.
- +0.20 at 20 / 50 / 100 / 300 and +0.30 at 50 / 100.
- (a) p0 from all closed episodes.
- (b) T = difference in rates.
- (c) A session belongs whole to the week it starts in.
- (d) Stability = T > 0 in both halves.
- (e) B = 999 in simulations, 10,000 on real wallets.
- (f) A pattern also needs T > 0, ≥ 6 informative weeks and a passed null simulation.
- (g) Early sign = ≥ 5 in the group, with a neutral sentence when the group did better.

### Open item for you
- **T4 gating.** It is descriptive only because Wallet A has no "no stop" comparison group to simulate from. To lift it, the null for T4 would need a wallet that sometimes sets stops; Wallet B has 136 / 2, Wallet C 72 / 8. Leaving it descriptive is the safe default.

### Tests
85 tests in 5 files, all passing (`pnpm test`). Typecheck is clean.
