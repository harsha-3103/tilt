# Tilt: Math & Market-State Spec

Dec 12, 2026 · @Harsha

# v3-minimal (supersedes v2.4 for Stages 2–4)

Decided 12 Dec 2026 after Stage 1. Stage 1 work (the market engine) stays. Where v3-minimal is silent, v2.4 and its v2.4.1 addendum (below) still apply; where they conflict, v3-minimal wins.

## Layer 1: market weather (built in Stage 1)

- Volatility, trend and mood (sentiment) exactly as in Stage 1 (v2.4 Axes 1–3), with one change: **trend dwell is 6 h** (was 3 h); its thresholds are unchanged.
- Fear & Greed "older than 36 h" is measured from publication (03:00 UTC the next day). The EWMA seed is the population variance of the first 24 returns. (Approved Stage 1 interpretations.)
- **Crowding is info-only:** it is not used in rules, the playbook or statistics.
  - F = OI-weighted median of the predicted-rate venues only (Binance, Bybit, OKX, Bitget), each normalised to % per 8 h.
  - No venue's weight may exceed 40%.
  - At least 3 of those 4 venues are required, otherwise unknown.
  - Hyperliquid is shown separately as a cross-check.
  - Display label: "Info only · coverage X% of reported OI".
- Trading hours (v2.4 Axis 5) are unchanged.

## Layer 2: five live behaviour checks (all users, from trade zero)

Facts are computed at the click. A fact is false only with verified-complete history, otherwise null. Null never triggers a rule.

1. **Cooldown.** cooldown\_min = minutes since the last episode that closed with net PnL < 0. Default rule: pause if < 15.
2. **Size.**
   - risk\_pct (only if a stop exists) = (notional × |E − S| / E + est. round-trip fees) ÷ account\_value.
   - collateral\_exposure\_pct (if no stop) = collateral ÷ account\_value. Named and labelled exactly that ("capital committed", never "risk").
   - account\_value = wallet value (CoinGecko onchain balances; verified on the Analyst key) + perps equity; null if unavailable.
   - Defaults: remind > 2%, pause > 5%, applied to whichever of the two exists.
   - If ≥ 5 prior opening notionals exist, also show size\_ratio = notional ÷ median of the previous ≤ 19 opening notionals.
3. **Chase.** chase\_z = side × ln(p\_now / p\_{t−60m}) ÷ σ\_h, where σ\_h is the current hourly EWMA σ (the same 1-hour horizon as the numerator). σ ≤ 1e-6 → null. Remind if > 2.
4. **Stop discipline.**
   - no\_stop\_at\_open: a stop created within 2 min of the open, before any other action on the position, counts as attached.
   - stop\_widened\_underwater: side-aware; mark price at the event time.
   - added\_to\_loser: an exposure increase while unrealised PnL < 0 at that moment.
   - Defaults: remind / block / block.
5. **Daily damage.** day\_loss\_pct = net realised loss today ÷ account\_value at the start of the day. "Today" is in the trader's timezone; UTC for public wallets, labelled as such. Pause at the user's daily limit.

Plus the playbook (in / off / unknown) and trading hours as already specified. Onboarding answers (the starter plan) are user **declarations** that pre-fill rules; they are never treated as findings.

## Layer 3: "Your record" (activates with history)

**Unit: the position episode.**
- An episode runs from the first open to the full close or liquidation.
- A transaction that flips side is split: its closing part ends one episode and its opening part starts the next.
- Partial exits stay inside the episode.
- There is no exposure-lot ledger.

**Episode collateral** = all collateral deposited into the episode (the initial deposit plus every top-up). Withdrawals are not subtracted.

**Outcomes.**
- **Primary (the discovery target):** bad = net PnL ≤ −0.5 × episode collateral, OR liquidated.
- **Descriptive (shown, never tested):**
  - any net loss
  - R = net PnL ÷ planned risk, when a stop existed at open
  - loss as a % of collateral

**The fixed family of 8 tests.** These are history-safe versions of the checks. Each is evaluated at the episode's open, using only data from before it.

| Test | Condition at open |
| --- | --- |
| T1 cooldown | opened < 15 min after a net-losing close |
| T2 size jump | notional ≥ 2 × median of the previous ≤ 19 opening notionals (needs ≥ 5, else untestable for that episode) |
| T3 chase | chase\_z > 2. Historical prices: GeckoTerminal 1-min candles for **SOL only** (Orca SOL/USDC, history from about 1 May 2026); null if no candle within ±3 min. **ETH and BTC historical chase\_z = null**: the wrapped-token proxy pools are too thin ($0.1M liquidity, 24–57% missing minutes, up to 156 bp from the hourly close). Live chase\_z at the click is unchanged (1-minute CoinGecko polling, all three assets). (Decided 12 Dec after the Stage 2 candle check.) |
| T4 no stop at open | no stop attached at open (the 2-minute rule above) |
| T5 loss streak today | ≥ 2 net-losing closes earlier the same day |
| T6 volatility high | volatility bucket = high |
| T7 trend against the trade | long while trend = down, or short while trend = up |
| T8 extreme mood | Fear & Greed ≤ 30 or ≥ 71 (latest published value) |

In-position events (stop widening, adding to a loser) are rules only; they are never tested.

**Per test.** Compare x\_in / n\_in with x\_out / n\_out. An episode is eligible when the condition is non-null.

**Shrinkage.**
- Beta-binomial with p0 = (B + 0.5) / (N + 1) and m = 10.
- Comparison score = P(θ\_in > θ\_out) under the plug-in baseline. This is an approximation.

**Luck check.**
- A one-sided permutation test.
- Labels are shuffled within calendar-week strata.
- The shuffling unit is the session if the label is constant within every session of that week; otherwise it is the episode.
- B = 10,000; p = (1 + #{T\_j ≥ T\_obs}) / (B + 1).
- T\_obs ≤ 0 is never a pattern.
- BH at q = 0.10 over all 8 tests, with untestable tests entered as p = 1.
- At least 6 informative weeks are required, otherwise the test is descriptive only.

**Stability.** The direction must be the same in both chronological halves, split at the median open time, with each half having ≥ 4 in-group episodes.

**Labels.**
- **"not enough data":** < 5 in-group episodes.
- **"early sign":** ≥ 5 in-group. The coach mentions it with counts and never suggests a rule.
- **"pattern":** ≥ 8 in and ≥ 8 out, BH pass and stability pass. The coach suggests a rule, unticked. A remind-level rule may be pre-ticked only with ≥ 50 total episodes.

**Coach JSON per test:**
- Fields: test\_id, condition, n\_in, bad\_in, n\_out, bad\_out, shrunk\_in, shrunk\_out, comparison\_score, p, bh\_pass, stable\_halves, label, example\_episode\_ids.
- Plus a template sentence, e.g. "4 of your 6 trades opened within 15 min of a loss went badly (lost half the stake or more), vs 3 of 20 otherwise. Early sign — an observation from your history, not a prediction."

**Simulations (required).**
- **Null:** autocorrelated labels and outcomes within weeks. The false-positive rate per test must be ≤ nominal; any test that fails stays descriptive-only.
- **Planted effect:** at 20 / 50 / 100 / 300 episodes, report power and direction.

## Dropped from scope

- the lot ledger
- planned-risk R as the primary outcome
- liq\_distance\_sigma (so no liquidation-price verification)
- the 40-test registry
- the m-sensitivity and neighbouring-cut-off gates
- the full-enumeration path
- the click simulator (old Stage 4)
- any crowding work beyond the info line

## Stage plan

- **Stage 2:**
  - Check GeckoTerminal 1-minute candles: pool, history depth, gaps.
  - Build episodes for Harsha's wallet + 3 public wallets.
  - Episode collateral, outcomes, PnL reconciliation against Jupiter.
  - Stop-history completeness proof on Harsha's wallet ($58→$55, $55→$52, cancelled orders).
  - All Layer 2 facts and T1–T8 conditions per episode.
  - Wallet page.
- **Stage 3:**
  - The 8-test engine and both simulations.
  - Discovery and Simulations pages, plus REPORT.md.

---

# v2.4 (frozen; reference only for Stages 2–4)

## Purpose and principles

Tilt's math discovers statistically supported personal risk patterns: situations and behaviours in which this trader's trades go badly more often than their own normal. It never forecasts prices, and it does not claim a calibrated probability of failure or a causal effect.

Two inputs, one question:

- **Situation** (CoinGecko): the market state when a trade was opened.
- **Behaviour and outcome** (the trader's onchain Jupiter history): what they did and what happened.
- **Question:** in which situation + behaviour combinations does this trader's bad-outcome rate rise above their own baseline, beyond what luck explains?

Every number must pass seven rules:

1. **Unit-free.** Sigmas and percentiles, never raw percent.
2. **Personal before universal.** "You vs your normal" beats a textbook threshold.
3. **Honest uncertainty.** Minimum counts, shrinkage, false-discovery control; missing data is null, never 0.
4. **No lookahead.** Every fact is f(data up to t).
5. **Fast at the click.** The server precomputes; the click compares numbers (\~1 ms).
6. **One-sentence explainable.** Natural frequencies ("6 of your 9 trades like this").
7. **Observational, not causal.** Findings say "associated with", never "caused by". Once Tilt intervenes, outcomes change, so its own effect is measured separately. Tilt runs two engines with separate assumptions: the protection engine (deterministic, judges the action happening now, works from trade zero) and the discovery engine (statistical, studies closed episodes, never issues a live verdict).

## Data inputs

All market data comes from the CoinGecko Analyst key; Jupiter trades come from the chain via Helius. Every CoinGecko behaviour below was verified on our own key on 12 Dec 2026 (written up in docs/COINGECKO.md, commit aae5555).

| Input | CoinGecko endpoint | Refresh | History | Verified behaviour |
| --- | --- | --- | --- | --- |
| Latest price ("now") | `simple/price` | 1 min while active | none needed | working in production since 9 Dec |
| Hourly closes | `coins/{id}/market_chart/range`, no interval | 1 h | 90 days per request; 360 days chained | 90 days returns exactly 2,160 points, 60 min apart; 91 days switches to 91 daily points, so requests stay at 90 days or less |
| Funding + open interest per venue | `derivatives` (tickers) | 5 min | current only | paginated: 100 per page by default, 250 max; funding\_rate = venue's rate × 100 (percent) per the venue's own interval; 8 h exchanges show the live predicted rate, Hyperliquid the last settled 1 h rate; open\_interest in USD |
| Open-interest change | `derivatives/underlyings` | 5 min | current only | fields open\_interest\_change\_percentage\_1h and \_24h; its aggregate funding\_rate mixes 8 h and 1 h venues, so we don't use it |
| Fear and Greed, now | `global` → data.fear\_and\_greed\_index | 60 min | none | value + sentiment, no timestamp of its own; age taken from data.updated\_at |
| Fear and Greed, history | `global/fear_and_greed_chart` | daily | since 14 Aug 2024 | one point per UTC day stamped 00:00, published around 03:00 UTC |
| Trader's opens and closes | Helius (Jupiter Perps program) | jup.ag load + 60 s | full wallet history | SOL, ETH, BTC pool markets only; GUM orderbook markets are unknown and fail open |

No CoinGecko endpoint returns historical funding or open interest (checked against the full docs index), so crowding history comes only from our own 5-minute snapshots. Each hourly request is capped at 90 days; the 360-day volatility baseline is built from four chained requests.

## Notation and base series

All axes are built from two price series per asset: closed hourly prices and the latest 1-minute price.

- P\_h: closing price of UTC hour h (from hourly history).
- p\_now: latest 1-minute price ("now").
- r\_h: hourly log return.
- σ\_h: EWMA hourly volatility after hour h (Axis 1).
- t: the decision time (the click, or a past trade's open time when tagging history).

```latex
r_h = \ln\left(\frac{P_h}{P_{h-1}}\right)
```

Log returns add up over time, which keeps multi-hour moves consistent with hourly volatility. **Regime vs event:** the axes use only closed hours, so a market's label doesn't jump mid-hour. Sudden moves inside the current hour are caught separately by the event facts, which use p\_now.

## Axis 1: Volatility

Volatility is today's EWMA hourly volatility ranked against the trailing 360 days: high from the 70th percentile, low from the 30th, with hysteresis.

**Step 1: EWMA volatility.** Recent hours weigh more; old hours fade with a 12-hour half-life.

```latex
\sigma_h^2 = \lambda\,\sigma_{h-1}^2 + (1-\lambda)\,r_h^2, \qquad \lambda = 0.5^{1/12} \approx 0.9439
```

- **Why a 12 h half-life:** RiskMetrics' 0.94 was built for daily data. On hourly data the same number gives an 11 h half-life, which matches "the market's current mood" for perps traders. We define it by half-life so the choice is explainable.
- **Seed:** σ² starts as the plain variance of the first 24 hourly returns. The first 48 hours of the window are warm-up and never used as reference values.
- **Worked example:** σ was 0.80%, the last hour moved 2.0%. New σ² = 0.9439 × 0.000064 + 0.0561 × 0.0004 = 0.0000829, so σ = 0.91%.

**Step 2: percentile vs a 360-day trailing baseline.** Four chained 90-day hourly requests (360 days). The series is deduplicated at window boundaries, sorted, and checked for gaps; no return is computed across a gap longer than one hour, and after any gap longer than 6 hours the EWMA restarts with a fresh 48-hour warm-up, during which the axis is unknown. Only values strictly before t are used. A 90-day window drifts: after a calm month, ordinary days start ranking "high".

```latex
\text{vol\_pct} = 100 \times \frac{\#\{\sigma_i < \sigma_{now}\} + 0.5\,\#\{\sigma_i = \sigma_{now}\}}{N}
```

**Step 3: buckets with asymmetric hysteresis.** Enter HIGH at the 70th percentile and leave only below the 60th; enter LOW at the 30th and leave only above the 40th; minimum dwell 6 hours. Everything else is NORMAL.

**Display:** "Volatility: high (82nd percentile). Typical hourly move ±0.9%."

**Rejected for v1:** high-low estimators (Parkinson, Garman-Klass) are sharper but depend on candle quality; time-of-day adjustment (US hours are livelier) is a v2 refinement.

## Axis 2: Trend

Trend is the 24-hour move measured in "normal days" of movement: down below -1, ranging between -1 and 1, up above 1.

```latex
z_{24} = \frac{\ln(P_h / P_{h-24})}{\sigma_{h-24}\,\sqrt{24}}, \quad P_h = \text{last completed hourly close}
```

- **Denominator taken at the start of the window.** Using today's σ would let a big move inflate its own yardstick and shrink z. σ from 24 hours ago asks the trader's real question: how big is this move compared with what was normal before it began?
- **Worked example:** SOL went $60.00 → $63.60 in 24 h, so ln(1.06) = 0.0583. σ a day ago was 0.80%, so the yardstick is 0.80% × √24 = 3.92%, and z = 1.49: **up**.
- **What the cut-offs mean:** if price were pure noise, z would follow a bell curve: about 16% of the time down, 68% ranging, 16% up. This is an engineering approximation, not a calibrated standard-normal statistic: the √24 scaling assumes roughly independent hourly increments, and crypto volatility clusters. The replay measures how often the real series crosses ±1.
- **Horizon:** 24 h for everyone in v1. Per-trader horizons (4 h scalper, 7 d swing) are a v2 option.

**Rejected:** Kaufman's efficiency ratio (net move ÷ total path). Over n bars it is roughly |z| × 0.8 ÷ √n, so it adds a concept without adding information.

## Axis 3: Sentiment

Sentiment is a daily context label, not independent evidence. CoinGecko's Fear and Greed index is a BTC-centric composite that already includes perp funding, open interest, the perp-spot spread, volatility and momentum, so it overlaps with the volatility and crowding axes.

- **Zones:** CoinGecko's own bands: extreme fear 0-30, fear 31-45, neutral 46-55, greed 56-70, extreme greed 71-100.
- **Timing:** live and historical tagging both use the latest value actually published by the decision time, assuming a day's value appears at 03:00 UTC the next day; before that, the value from the day before is used. No lookahead.
- **Use:** playbook presets (fear/dip trader, capitulation buyer, euphoria trader) and coach context. In the pattern engine it is one tested fact, read with its overlap in mind.
- **Staleness:** older than 36 hours makes it null.

## Axis 4: Crowding

Crowding is a market-wide proxy, not proof of liquidation risk: one side is flagged as crowded only when funding is extreme and open interest is expanding (up more than 10% in 24 h); otherwise it is balanced if the data is valid, and unknown if it is not.

**Step 1: one funding number per asset, robust to bad feeds.** Open-interest-weighted **median** of per-venue funding (a weighted average can still be dragged by one broken feed, even after clipping).

- Each venue is converted to percent per 8 hours: f\_i = funding\_rate\_i × (8 ÷ that venue's interval in hours). Interval map: Binance, Bybit, OKX, Bitget = 8 h; Hyperliquid = 1 h; unmapped venues dropped.
- Rate type is stored with every value: predicted (8 h exchanges) or settled (Hyperliquid). They are different measurements, so the result is not called an exact common funding rate.
- Requires at least 3 trusted venues with ≥ 1% open-interest share; venue count and coverage are stored. Below 3 venues, or if one venue carries more than 50% of the weight, crowding is null or low-confidence. Predicted-only and settled-only values are also computed; if both subsets have at least 2 venues and fall in different buckets, crowding is unknown; if only one subset has at least 2 venues, it is used and marked low-confidence. Agreement means the same bucket, not equal rates, and disagreement is never read as balanced. Phase-2 percentiles are per asset, and the crowded state requires both funding and open-interest conditions to enter and to stay.
- Sensitivity check in the replay: recompute without Hyperliquid; if the bucket changes often, flag it.

**Step 2: open-interest change from the same venue set.** ΔOI\_24h is the change in summed open interest across the same matched venues used for funding (not an average of per-venue percentage changes), from our own snapshots, so both conditions describe the same market population. Until 24 h of snapshots exist, CoinGecko's open\_interest\_change\_percentage\_24h is used and flagged as a broader population.

**Step 3: buckets.**

| State | Condition |
| --- | --- |
| longs crowded | valid data, F above the long threshold **and** ΔOI\_24h > +10% |
| shorts crowded | valid data, F below the short threshold **and** ΔOI\_24h > +10% |
| balanced | valid data, neither condition met |
| unknown | too few venues, a dominant venue, stale data, predicted and settled both populated but in different buckets, or no open-interest history |

Unknown never satisfies a preset that requires "balanced". The crowded states use hysteresis on both conditions together: entering needs both, and the state is left when either fails its exit level.

**Thresholds, phase 1 (until 30 days of our own snapshots):** high above +0.03% per 8 h, low below −0.01% per 8 h. The units are verified: SOL's funding on Binance, Bybit and OKX read exactly 0.01 on 11 Dec, the common neutral rate of +0.01% per 8 h. The threshold values themselves are a judgment call, rechecked once 30 days of stored data exist.

**Phase 2 (30+ days stored):** thresholds come from a trailing, strictly prior, per-asset history of F, but never lose their sign: long threshold = max(+0.03%, P80), short threshold = min(−0.01%, P20), per 8 h.

**Why the open-interest condition:** high funding alone can persist for weeks in a calm uptrend. High funding alongside expanding open interest is a stronger crowding proxy. It does not establish which side opened the new positions or that they will unwind.

**Context:** Jupiter Perps has no funding (it charges borrow fees), so this axis reads market-wide crowding from centralised venues. Past trades older than our stored history get crowding = null.

## Axis 5: Trading hours

Trading hours are a personal axis: one or more allowed windows in the trader's own timezone, and any open outside them is off-plan.

- Stored as IANA timezone plus windows, e.g. Asia/Kolkata, 09:00-23:00.
- A window may wrap past midnight (22:00-02:00 means 22:00 to 23:59 and 00:00 to 02:00).
- No windows set = any time (axis null).
- It applies on top of every preset: a trade must fit a preset **and** the hours.
- Why it earns a place: late-night sessions after a loss are a classic revenge-trading pattern, and the check costs nothing.

## Hysteresis and stability

A bucket only changes when its value crosses a cut-off by a margin, so labels don't flicker when a value hovers near a boundary.

**Rule.** Each bucket has an entry level and a stricter exit level (a Schmitt trigger), plus a minimum dwell: after any transition, the state cannot change again until the dwell period has passed. If an axis's input becomes null, the axis shows unknown immediately (never a stale label) and its state machine restarts when valid data returns: it takes the bucket given by plain cut-offs immediately, and the dwell clock starts at that moment. The state machine is replayed hour by hour, so live and historical labels follow the same rule.

| Axis | Enter | Exit | Dwell |
| --- | --- | --- | --- |
| Volatility HIGH | ≥ 70th percentile | < 60th | 6 h |
| Volatility LOW | ≤ 30th percentile | > 40th | 6 h |
| Trend UP / DOWN | z > +1 / z < −1 | z < +0.8 / z > −0.8 | 3 h |
| Crowding (both phases) | F beyond the long / short threshold and ΔOI\_24h > +10% | F back inside its threshold by 0.005% per 8 h, or ΔOI\_24h < +7% | 1 h |

**Example:** volatility at the 68th percentile is NORMAL. It becomes HIGH at 70, and stays HIGH at 65; it returns to NORMAL only below 60, and not before 6 hours have passed.

**History tagging replays the same state machine** hour by hour through the past, so a past trade gets the label the trader would have seen live. **Target:** at most 3 label changes per axis per day; the validation run measures it.

## Playbook fit

**Presets** (multi-select; the union of what's chosen). An axis a preset doesn't name means "any".

| Preset | Volatility | Trend | Sentiment | Crowding |
| --- | --- | --- | --- | --- |
| Volatility trader | high | any | any | any |
| Calm-market trader | low, normal | any | any | any |
| Fear / dip trader | any | any | fear | any |
| Capitulation buyer | any | down | fear + extreme | any |
| Euphoria trader | any | up | greed | any |
| Trend follower | any | up, down | any | any |
| Range trader | any | ranging | any | any |
| Custom | trader picks | trader picks | trader picks | trader picks |

Playbook fit has three states: **in** (every required axis of some chosen preset matches), **off** (every chosen preset has at least one contradicting axis), and **unknown** (no contradiction, but a required axis is missing). Unknown never triggers a rule, but it is never shown as "in plan" either.

**Fit, step by step:**

1. Nothing configured (no presets, no hours): playbook\_fit = null.
2. Hours configured and the click is outside them: off.
3. Hours are the only constraint and the click is inside them: in.
4. Any preset with every required axis known and matching: in.
5. Else, any preset with no contradicting axis but at least one missing: unknown.
6. Else: off.

**Explaining an off-plan trade.** Name the closest preset: the one with the fewest mismatched axes (ties go to the order the trader picked them). List only its mismatches with the current values: "Your plan: volatility trader. Now: volatility low (18th percentile)."

**Default strength:** remind. The trader can raise it to pause or block on the rule card, like any rule.

## Event and behaviour facts

The playbook says where the trader trades; these facts say how they are trading right now. Each is computed at decision time from the trader's own log and live market data. False means known not to have happened; null means unknown; only null fails open. A fact is false only when the relevant history for that episode is verified complete; missing or partial history makes it null, never false, because the protection engine can block on these facts.

**Planned risk (the denominator for everything).** Frozen at the moment of each open or increase, never updated afterwards:

```latex
\text{risk}_{plan} = \min\big(\text{collateral},\ \text{notional} \times |E - S| / E\big) + \text{est. round-trip fees}
```

E = entry, S = stop at the time of the decision; fees = 0.06% open + 0.06% close + estimated impact. no\_stop is its own fact.

**Position episodes (the statistical unit).** An episode starts with the first open on a market and side, includes every increase, collateral change and partial reduction, and ends at full close or liquidation. Any later open, including an immediate reopen after liquidation, starts a new episode. A transaction that flips side is split: its closing part ends the current episode and its opening part starts a new one. Partial exits realise PnL inside the episode; PnL, fees and borrow fees accumulate at episode level, and R is computed only after full close. Statistics count episodes; rules evaluate individual actions.

**Exposure ledger and R.** Each open or increase is a lot with its own frozen planned risk; only exposure increases (larger notional) create lots; collateral additions and withdrawals update the position but never create planned risk, and a lot's collateral cap is allocated pro rata and frozen at the moment of the increase: position collateral after the increase × (lot notional ÷ position notional after the increase). Later collateral top-ups or withdrawals never change an already-frozen lot. Episode R = episode net PnL (all exits, fees and borrow fees) ÷ the sum of lot planned risks. Later stop changes never alter the denominator.

**No stop.** A lot opened without a stop has no stop-based planned risk, so its episode's R is null and the episode is excluded from R-based tests. Its net PnL and liquidation outcome are reported separately, and no\_stop remains a normal fact and rule. Liquidation distance is never substituted for planned risk.

| Fact | Definition | Null when |
| --- | --- | --- |
| chase\_z | side × ln(p\_now ÷ price 60 min ago) ÷ σ\_h at t−60 min; positive = trading in the direction of the move | no price within ±3 min of 60 min ago |
| minutes\_since\_loss | minutes since the last close with net PnL < 0 | no losing close yet |
| reentry\_after\_loss | opened within 10 / 30 min of a losing close (two flags) | no losing close yet |
| session\_R, losses\_today | session\_R: cumulative R of episodes closed in the current session (closed episodes only; session = new after 4 h without trading). losses\_today: losing closes since local midnight in the trader's timezone | trade history or timezone unavailable |
| size\_rank | rank of this planned risk among the previous 19 episode-opening lots ("bigger than 19 of 20"); descriptive rank, not a probability | fewer than 5 previous episode openings (no fallback) |
| liq\_distance\_sigma | side-aware: from the current mark price M\_t: longs ln(M\_t/L), shorts ln(L/M\_t), divided by σ\_h × √H, H = median hold of episodes closed before t (default 4 h) | no liquidation price |
| stop\_widened\_underwater | long: stop moved lower; short: stop moved higher (distance from entry increased), with unrealised PnL < 0 at the mark price at the moment of the change | stop history incomplete (false when complete and no widening) |
| added\_to\_loser | exposure increase while unrealised PnL < 0 at the mark price at that moment (paper-loss risk-seeking) | action history incomplete (false when complete and no such increase) |
| no\_stop | no stop order attached at open | order state unknown (false only when a stop attachment is positively verified) |
| fee\_share | Σ fees ÷ Σ planned risk over the last 20 closed episodes | fewer than 5 closed episodes |

**Re-entry, measured simply.** Coach-level comparison: share of losing closes followed by an open within 10 / 30 min, vs the same share after winning closes, with event counts. No hazard-ratio interpretation until the observation model is validated.

**Market events at the click** (descriptive labels only, never claims about who is long or short; deferred for the submission until their data and calculations are tested, shown as unavailable rather than approximated):

| Label | Condition |
| --- | --- |
| Upward expansion | price z\_1h > 0 and ΔOI\_1h above its 80th percentile |
| Downward expansion | price z\_1h < 0 and ΔOI\_1h above its 80th percentile |
| Downward deleveraging | price z\_1h < 0 and ΔOI\_1h below its 20th percentile |
| Upward deleveraging | price z\_1h > 0 and ΔOI\_1h below its 20th percentile |
| Thin market | CEX ±2% depth in its bottom quintile (broad market context, not Jupiter's own execution liquidity) |

**Rule templates:**

| Template | Condition | Default strength |
| --- | --- | --- |
| Chasing | chase\_z > 2 | remind |
| Hot re-entry | reentry\_after\_loss (10 min) | pause |
| Revenge sizing | planned risk bigger than every previous episode-opening lot in the reference set (at least 5) and minutes\_since\_loss < 60 | pause |
| Liquidation too close | liq\_distance\_sigma < 2 (disabled until the decoded liquidation price is verified for longs and shorts, updates after collateral and size changes, and uses the same price convention as the mark; otherwise the fact is null) | pause |
| Hoping | stop\_widened\_underwater or added\_to\_loser | block |
| Off-plan | playbook\_fit = off | remind |

## Pattern engine

After every closed episode, the server re-tags the trader's history and tests a fixed list of situations and behaviours; a finding is promoted only if it beats the trader's own baseline, survives a luck check across all tests, and holds up under small changes to its settings.

**1. Outcome.** Primary: bad = 1 if R ≤ −1 (lost at least the full planned risk; liquidations included). Reported alongside, never mixed in: liquidation count, share of net-negative episodes, winsorised mean R in \[−3, +5\].

**2. As-of tagging.** Each closed position is joined to the facts at its open time, using only data up to that moment (last snapshot before the open; hysteresis replayed). Facts without history (crowding, depth, open-interest events) are null for older episodes, and those episodes sit out of tests on those facts.

**3. Hypothesis family, registered before results are seen.** At most 40 tests, frozen as a versioned list (id, fact, condition, cut-off, required data, outcome, test method, spec version). Only **entry-time facts** enter this family: chase, volatility, trend, sentiment, re-entry after loss, initial size rank, time of day, and about 12 research-motivated pairs among them (after loss × bigger size, chase × high volatility). Changing a cut-off after seeing results creates a new spec version. no\_stop is excluded because no-stop episodes have null R; it stays a protection rule, and a separate liquidation-outcome family is future work.

**In-position events are analysed separately.** Adding to a loser and widening a stop happen after entry, so tagging them at entry would leak future information. Each event is its own observation from the event time: the episode's subsequent outcome from that moment to close, compared with positions that were also underwater at a similar point but where the trader did not act. Until this event-level analysis is validated, these events power deterministic rules and coach context only, not statistical findings.

**4. Estimate (beta-binomial shrinkage).** Trader base rate p0 = (B + 0.5) ÷ (N + 1), smoothed so it is never exactly 0 or 1; group g has x bad out of n.

```latex
\hat\theta_g = \frac{x_g + m\,p_0}{n_g + m}, \qquad m = 10
```

The rest of the eligible episodes get the same treatment, and P(worse) = P(θ\_g > θ\_rest) is an approximate posterior comparison under a plug-in baseline. Limitation: both reuse p0 estimated from the same history, so p0's own uncertainty is ignored; P(worse) is a ranking score, not a calibrated probability. Sensitivity: the finding must keep its direction at m = 5 and m = 20.

**5. Luck check (stratified permutation that preserves time structure).** One-sided test of whether the group's bad-outcome rate is higher than the rest. T = bad rate in group − bad rate outside, over eligible episodes (R not null).

- **Strata = calendar weeks (UTC).** Labels are permuted only within the same week, so a bull-market week never borrows a bear-market week's labels, and slow-moving market regimes are preserved.
- **Permutation unit chosen from the data, not the fact's name:** within each week, if the label is constant across every episode of each session, whole sessions are shuffled; if it varies inside any session, episodes are shuffled. Each week keeps its own count of in-group units.
- **Exchangeability assumption:** within a week, the label is assumed exchangeable across units given the outcomes. Labels that cluster in time within a week can make the test optimistic; this is stated in every report, and is the reason for the simulation check below.
- **p-value:** p = (1 + #{j : T\_j ≥ T\_obs}) ÷ (B + 1), with B = 20,000 random permutations, or full enumeration when the number of distinct permissible assignments is under 20,000.
- **Resolution check:** if the smallest attainable p-value cannot pass the Benjamini-Hochberg threshold this hypothesis would need, the finding stays descriptive. At least 6 informative strata (weeks with both in-group and out-group units) are required.
- **Direction:** a finding with T\_obs ≤ 0 is never promoted as harmful, whatever its p-value.
- **Benjamini-Hochberg at q = 0.10** over the full registered family. Hypotheses that cannot be tested (too few episodes, too few informative strata, missing data) stay in the family with p = 1, reported as "untestable". Described as exploratory false-discovery control, not a guarantee.
- Effect-size intervals come separately from a week-stratified session-cluster bootstrap.
- **Before shipping:** the false-positive rate is checked on simulated null histories with realistic session sizes, label prevalence, and autocorrelated labels and outcomes within weeks (e.g. a high-volatility run that coincides with a run of losses). Any hypothesis type whose simulated false-positive rate exceeds the nominal level stays descriptive and is never promoted.

**6. Maturity levels (one consistent scheme across the spec):**

| Level | Requirement | What it can do |
| --- | --- | --- |
| Early observation | 5+ eligible episodes in the group | coach mentions it, clearly marked, never a suggestion |
| Testable | 8+ eligible episodes in and 8+ outside the group, 6+ informative weeks | enters the luck check |
| Preliminary finding | 20+ eligible closed episodes in total and all gates below | coach suggestion, unticked |
| Stronger finding | 50+ eligible closed episodes in total and all gates below | pre-ticked suggestion, remind strength only |

**Gates:**

- [ ] passes BH at q = 0.10
- [ ] P(worse) ≥ 0.90
- [ ] same direction in the first and second half of the history (chronological split), each half with at least 4 in-group episodes
- [ ] same direction at m = 5, 10 and 20
- [ ] same direction at neighbouring cut-offs (e.g. 15 / 30 / 45 min; 15th / 20th / 25th percentile)

These are **stability tests** on the same history, not out-of-sample validation; findings are described that way. Pause or block suggestions are never pre-ticked, at any level.

**7. Output to the coach**, one JSON object per finding: hypothesis\_id, fact, condition, n\_in, bad\_in, observed\_rate\_in, shrunk\_rate\_in, observed\_rate\_rest, comparison\_score (the P(worse) score), p\_value, BH\_pass, stable\_halves, robust\_cutoffs, robust\_m, maturity, example\_episode\_ids. The coach may only restate these numbers and must keep three quantities distinct: observed ("7 of 10"), the shrunk estimate, and the comparison score. It never turns the score into words like "likely", always gives n and maturity, says "associated with", and adds "an observational finding from your history, not a prediction".

**Deferred to v2 (not in the submission):** a live tilt meter (CUSUM; needs a reproducible definition of standardisation, update cadence and a false-alarm target), Bayesian online change-point, Hawkes processes, hidden Markov models, lasso, cross-trader hierarchical priors.

## Cold start, transparency and rule strength

Tilt works from trade zero; personal statistics switch on as history grows, and the trader always sees how much Tilt knows.

| Closed episodes in history | What runs | Meter label |
| --- | --- | --- |
| 0-4 | market facts, the trader's own rules, starter guardrails (cool-down after loss, no stop, liquidation within 2σ, stop widened underwater, chasing) | Getting started |
| 5-19 | + personal baselines (size, leverage, stop distance vs your normal); early observations, coach only | Learning your normal |
| 20-49 | + preliminary findings through all gates (unticked suggestions) | Spotting habits |
| 50+ | + stronger findings (remind-level suggestions may be pre-ticked) | Knows your patterns |

The whole Jupiter history is read from the chain at connect, so most active traders start above zero. The meter sits at the top of the popup, onboarding states the stages plainly, and every finding shows its episode count and maturity level.

**Rule strength policy.**

- **Block** only on exactly measurable facts about the trader's own action or account: stop widened while underwater, adding to a losing position, a self-set daily loss limit, leverage above a self-set cap.
- **Pause at most** for market-context facts (volatility, crowding, depth, sentiment). Blocking on market context would be a prediction.
- **Never blocked:** exits, reductions, tighter stops.
- **The trader decides** every rule and strength. Only stronger findings (50+ episodes, all gates) may arrive pre-ticked, at remind strength; an opt-in can auto-add them as remind-only with undo; pause and block always need an explicit yes. Loosening needs a logged reason; tightening is instant.

## Failure modes and fail-open rules

When data is missing or wrong, Tilt stays silent rather than accuse; it never blocks a trade because of a data problem.

| Failure | Effect | Rule |
| --- | --- | --- |
| CoinGecko down or rate-limited | stale market state | freshness judged per source against its own schedule (price 3 min, derivatives 15 min, hourly data = last completed hour + 15 min, Fear and Greed 36 h); a stale source nulls only its own axes; behaviour facts still work |
| Fewer than 72 hourly points | volatility and trend unreliable | those axes null |
| Fear and Greed older than 36 h | stale mood | sentiment null |
| A venue's funding interval is unmapped | that venue cannot be normalised | venue dropped; crowding unknown if fewer than 3 venues remain |
| A venue reports a broken funding value | skewed aggregate | clipped to ±0.3% per 8 h; venues under 1% of open interest ignored |
| New wallet, few trades | personal baselines missing | size and risk ratios null below 5 opens; findings follow the maturity levels, counted in episodes |
| Clock or timezone missing | hours axis wrong | hours axis null |
| Any fact null | rule can't evaluate | the rule does not fire; never treated as 0 |

The pop-up shows what it used: "Based on data from 2 min ago." If it is in a degraded state, it says so ("Market data unavailable; checking your behaviour rules only").

## Validation plan

The math ships after four checks: worked-number unit tests, a replay of the downloaded history with sane label behaviour, a population calibration of the default cut-offs, and a trader's eyeball test on remembered days.

1. **Unit tests with worked numbers** (packages/core): EWMA update and half-life; percentile with ties; trend z ($60.00 → $63.60 with σ 0.80% → z = 1.49); asymmetric hysteresis and dwell (no flicker); side-aware liquidation distance from the mark price for a long and a short; planned risk frozen across a later stop change; beta-binomial estimate and P(worse); week-stratified permutation and full enumeration with a fixed seed; Fear and Greed availability before and after 03:00 UTC; BH ordering.
2. **Replay over the downloaded window (the fully warmed-up part reported separately)** for SOL, ETH and BTC: share of hours per bucket and label changes per axis per day (target ≤ 3).
3. **Population calibration (timeboxed, about 200 anonymised Jupiter wallets from public onchain data):** compute the same facts, plot bad-outcome rate against each one (minutes since loss, size rank, chase z, liquidation distance), and place defaults where the curve flattens. Calibration is split by wallet (choose on one half, report on the other) so thresholds are not evaluated on the data that chose them; style, frequency, size and market period are reported. Optional for the submission: current defaults remain the fallback.
4. **Eyeball test by the trader (Harsha):** three remembered days (a crash, a calm weekend, a pump) must get labels that match what they felt like.
5. **Personal backtest:** tag the trader's own closed trades and print the findings table; doubles as demo material. Demo also supports a read-only "analyse any wallet" mode.

## Decisions log and open questions

Every default below is decided for v2.4; cut-offs are engineering defaults, labelled as such, until population calibration or the trader's own data replaces them.

| # | Decision | current choice | Changed from v1 because |
| --- | --- | --- | --- |
| 1 | Volatility baseline | EWMA 12 h half-life, 360-day trailing percentile | 90 days drifts after calm months |
| 2 | Hysteresis | asymmetric enter/exit levels + minimum dwell | symmetric margins still flickered in theory |
| 3 | Sentiment | CoinGecko zones, latest value published by decision time, context label | index overlaps with volatility and crowding |
| 4 | Outcome | bad = R ≤ −1; liquidation and mean R reported separately | v1 mixed distinct concepts |
| 5 | Risk denominator | planned risk frozen at decision time | later changes contaminated the denominator |
| 6 | Liquidation distance | side-aware, from the current mark price | v1 was wrong for shorts |
| 7 | Open-interest events | descriptive labels (expansion / deleveraging) | OI cannot show who is long or short |
| 8 | Luck check | week-stratified permutation + BH at q = 0.10 | trades within a session are not independent |
| 9 | Shrinkage | fixed m = 10, checked at 5 and 20 | method-of-moments estimate was unstable |
| 10 | Re-entry | simple 10 / 30 min shares after losses vs wins | hazard ratio needs a validated observation model |
| 11 | Claims | "personal risk patterns", associational | avoid implying calibrated probabilities or causes |

**v2.2 changes (second external review):** playbook fit gains an "unknown" state and an hours-only rule; position-level R over an exposure ledger; the luck check is a specified session-cluster bootstrap validated on simulated nulls; one consistent maturity scheme (5 / 8+8 / 20 / 50) and no pre-ticked pause or block; crowding uses a weighted median, ≥ 3 venues, rate types stored and open-interest change from the same venues; the volatility baseline is 360 days with explicit gap handling; trend z and P(worse) are labelled as approximations; robustness checks are called stability tests; the CUSUM tilt meter is deferred.

**v2.3 changes (third external review):** valid null-based permutation (within-session or across-session by fact type, 20,000 permutations, plus-one p-value, at least 6 informative sessions); entry-time facts separated from in-position events to remove leakage; position episodes defined; no-stop episodes have null R; the coach no longer turns the comparison score into probability words; trend uses the last completed hourly close; per-source freshness rules; smoothed base rate; pre-registered, versioned hypothesis list; false vs null semantics; exact dwell and null-transition rules; crowding concentration and agreement checks; as-of median hold; open-interest and depth event facts deferred; spot-loss pair removed from the family; the two-engine principle.

**v2.4 changes (fourth external review, one full consistency pass):** permutation within calendar-week strata with the unit chosen from the data; one-sided tail and plus-one p-value; enumeration and resolution check; untestable hypotheses kept in the BH family at p = 1; crowding gains an explicit unknown state, sign-preserving phase-2 thresholds, joint hysteresis and matched-venue open-interest aggregation; liquidation distance measured from the current mark price; no\_stop removed from the R-based family; Fear and Greed tagged by publication time; false vs null fixed in every fact; side-aware stop widening; collateral changes never create planned risk; side flips and partial exits defined; EWMA restart after gaps; dwell after unknown defined; 360 days used consistently; counts expressed in episodes.

**Frozen on 12 Dec 2026 after a blockers-only review:** null simulation includes autocorrelated labels and outcomes; pro-rata frozen collateral allocation per lot; the liquidation-distance pause stays disabled until the liquidation price is verified; crowding returns unknown when well-populated predicted and settled subsets disagree; false requires verified-complete history. No v2.5 before submission; unverified features ship as "unavailable".

**Build order (feature freeze 14 Dec, 12:00 IST):** (1) volatility + trend; (2) chasing + re-entry after loss; (3) size rank + stop behaviour; (4) planned risk + R; (5) pattern engine with gates; (6) a small set of rules wired end to end. Everything else is labelled future work.

**Open questions:**

- [ ] Funding intervals for venues beyond the five checked.
- [ ] Jupiter liquidation price and borrow-fee accrual in our decoded accounts (for liquidation distance).
- [ ] Coin tickers depth=true and onchain wallet PnL on the Analyst key (unverified).

## Addendum v2.4.1: clarifications (12 Dec 2026, approved by Harsha before Stage 1)

These settle points v2.4 left open. They change no existing rule; where they add one, it is marked **new**.

1. **Percentile baseline in the replay.** 720 days of hourly data are downloaded (eight chained 90-day requests) so the last 360 days have a full 360-day baseline; that part is reported as "fully warmed up". Earlier hours use the trailing values available, and vol_pct is null below 30 days (720 usable hourly values).
2. **Several tickers per venue.** Per venue and asset, the perpetual with the largest open interest supplies the funding rate; the venue's weight is its total open interest for that asset across all its perpetuals.
3. **Shares and coverage.** The ≥ 1% open-interest share and the > 50% dominance tests are measured among mapped venues only (after the ±0.3% clip). **New:** coverage = mapped-venue open interest ÷ all-venue open interest for the asset is reported; coverage below 50% makes crowding low-confidence.
4. **Stop "attached at open".** A stop trigger order created within 2 minutes of the open, before any other action on that position, counts as attached at open (Jupiter often lands the stop-loss in a separate transaction seconds later). Stops added later still set S for later lots.
5. **Estimated impact in planned-risk fees.** Jupiter's own price-impact fee from the open event, counted again for the close.
6. **New fact exposure\_rank.** Rank of this lot's notional among the previous 19 episode-opening lots (all lots, with or without a stop); null with fewer than 5. size\_rank stays planned-risk based (lots with a stop only; null otherwise). **Revenge-sizing rule:** uses size\_rank if the lot has a stop, else exposure\_rank. exposure\_rank is registered in the hypothesis registry.
7. **Historical intraday prices.** CoinGecko market\_chart has no historical 5-minute data on our plan. Historical intraday prices (chase\_z on past opens, the mark price at past stop changes) come from GeckoTerminal onchain pool OHLCV, 1-minute candles: the deepest SOL/USDC pool for SOL; wrapped ETH/BTC pools for ETH/BTC, flagged "proxy". No candle within ±3 min → the fact is null. Click time uses our 1-minute polling as specified.
8. **Neighbouring cut-offs gate.** Applies wherever a numeric cut-off defines the bucket: volatility percentile 65 / 70 / 75, trend z 0.8 / 1.0 / 1.2 (and the spec's own examples for minutes and size percentiles). Sentiment zones and time-of-day blocks have no numeric neighbour: the gate is "n/a", counted as passed and shown as n/a.
9. **Sessions.** A session breaks after more than 4 h without a trader action (open, increase, reduce, close, stop change). Liquidations end an episode but don't extend a session.
10. **Chronological halves.** Split at the median open time of the eligible episodes; each half still needs ≥ 4 in-group episodes.
11. **Stop-history completeness.** Every stop create / cancel / modify per episode must be captured; if completeness can't be verified for an episode, its stop facts are null, never false.
