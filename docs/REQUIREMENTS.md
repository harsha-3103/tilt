# Tilt: running requirements list (check this when asked "did I forget anything?")

## Product decisions locked
- Track: Trading & Financial Markets (main entry). Seeker app only if ahead by 12 Dec.
- Venue: Jupiter Perps first. Architecture: venue adapter -> standard Action -> universal facts/rules/checker (other Solana perps = new adapter later).
- Doorway = Chrome extension hooking the wallet before signing (proven 8 Dec on real jup.ag + Phantom).
  - Caught: instantIncreasePosition, instantCreateTpsl, closePositionRequest3 (cancel old TP/SL), instantDecreasePosition2 (close).
  - Moving a stop = cancel old + create new; compare trigger prices to detect widening.
- No hard onchain lock (Jupiter server co-signs instant trades). Doorway warns/blocks + watcher logs broken rules onchain.
- Rules = data, never AI-written code. WHEN / IF / THEN using a fixed list of facts. AI only fills slots (forced JSON), code validates, plain-English read-back, user confirms + signs.
- v1 facts (15): action type, asset, side, leverage, risk % of account, has stop, stop moved away %, adding to loser, losses today, minutes since last loss + CoinGecko: chase (1h/4h move), stop vs volatility (noise), crowding (funding + OI), trending, US market hours (xStocks).
- Risk % = size x stop distance + fees; no stop = full collateral. Account value = auto (wallet + perps equity via CoinGecko prices) with manual override.
- Jupiter charges hourly borrow fee, not funding. Funding (CoinGecko /derivatives) = crowding signal only.
- Safety: never block exits / reducing risk / tightening stops. Exit friction max one tap ("why are you closing?"). Always show both sides of the record. Tilt tracks its own accuracy and backs off when the user is usually right. Calm tone, no shaming.
- Loss Autopsy (the brain): per-trade CoinGecko snapshot + MFE/MAE (bad entry / bad exit / stop too tight) -> subgroup discovery with minimum-sample gating -> AI writes grounded story + suggests rules.
- CoinGecko: Analyst key (claim by 12 Dec 23:59 UTC, tally.so/r/4arjxO), server-side only, attribute everywhere, never commit keys, no AI training on the data.
- Optional one-tap trade plan after entry (scalp/swing/...); watcher compares behaviour with plan.

## UX requirements (from user, 8 Dec)
- Light mode AND dark mode (follow system by default + toggle).
- Must feel as easy as Phantom: clean, neat, few icons, beautiful, very simple.
- Clear ChatGPT-style chat bar to talk to the AI.
- AI tone: warm, helpful, talks like a good coach (like Claude/GPT), not robotic, not preachy.
- When the AI settles a plan, it fills rule values automatically (after user confirms) and sends them to the server/rulebook.
- Warning pop-up when breaking a rule (exact design to be decided).

## Demo / pitch
- Open with the personal story: "I needed someone who knew my trading to stop me before big mistakes."
- Demo moment: real click on jup.ag blocked before Phantom opens, with receipts + CoinGecko market context.
- README: judge path, load-unpacked steps, demo mode with saved AI answers, attribution, no keys.

## Build plan (layers, so each stage is demo-able)
- Estimate: ~65-85 focused hours for full scope; ~8 days left (8-15 Dec).
- Layer 1 MUST (days 1-4): adapter + facts + checker -> CoinGecko market facts -> warning pop-up on jup.ag -> AI chat side panel + rule cards + confirm flow.
- Layer 2 SHOULD (days 5-6): past-trade reading + Loss Autopsy + receipts in warnings.
- Layer 3 NICE (day 7): watcher + onchain broken-rule log (consider Memo program instead of custom Anchor program), popup polish.
- Day 8: testing, README, video. No new features.
- Extension = whole app: popup (status + rule cards + light/dark), side panel (chat), in-page warning. AI proposes rule cards, user taps "Lock this rule".

## Deployment
- Server hosted (Vercel/Railway/Render/Fly free) + free Postgres (Neon/Supabase); CoinGecko + AI keys only in host env vars.
- Extension shipped as GitHub release zip + load-unpacked steps with screenshots at top of README. Chrome Web Store (unlisted) only as optional bonus ~day 4 (needs privacy policy).
- Deploy server on day 2; always test against the live server.
- Judge mode: sample wallet with preloaded history so a judge sees autopsy, rule cards and a blocked trade in ~2 minutes.
- Deadline: page timer said 7d14h at 08:00 IST 8 Dec; listing says 15 Dec 23:59 UTC. Submit by evening 15 Dec IST.

## Hold test results (8 Dec)
- Hold 8 s -> trade went through. Hold 33 s -> jup.ag "Failed To Open Position: Stale request" (POST perps-api.jup.ag/v1/transaction/execute 422).
- jup.ag flow: wallet signs only, then jup.ag sends the signed tx to Jupiter's server (/v1/transaction/execute), which rejects stale requests.
- Design change: never hold for a decision. Green = release in ms. Warn/block = reject at once, show the warning; "Proceed" grants a one-time pass (~60 s, matching action) and the trader clicks again on jup.ag -> fresh request released instantly. Exits: never delayed; ask "why?" after the exit.
- Optional upgrade: hook the quote request (perps-api.jup.ag/v1/positions/increase) to warn live while the trader types, before the click.
- More instructions seen: setTokenLedger, unknown 8b8deec529d3ac13 (with close), unknown c52656a5c71726ea (open with USDC collateral, collateralTokenDelta null) -> need current IDL.
- Name candidates: Mast (preferred), Second Thought, Rein, Kept, Cooler, Nerve (existence check pending).

## Rule strength chosen by the trader (9 Dec)
- Every rule card has a 3-way choice: Remind me (info) / Make me pause (warn: reason + re-click) / Stop me (block).
- AI suggests a strength with a one-line reason; the trader picks. Can also say it in chat ("just warn me").
- Exit/reduce/tighten rules: "Stop me" disabled with a short explanation.
- Stronger = instant. Softer = instant with a typed reason, logged; optional trader-chosen cool-down (off/15 min/1 h/24 h). Strength shown on each card in the popup.
- Loosening history feeds the coach: e.g. 'you loosened your leverage limit 3 times, each within an hour of a loss'.

## Pop-up variants (9 Dec, owner's design)
- Block ("Stop me"): centre card, "Blocked", promise + own words + one number + safe alternative. Close only.
- Slow down ("Make me pause"): centre card + reason box, at least 3 lines (enforce 60+ characters; was ~120, lowered 16 Dec) before Proceed unlocks -> one-time pass, click again on jup.ag.
- Warning ("Remind me"): small card next to the trade button, trade NOT stopped; closes on one click or click anywhere else.
- Info (not a rule, can be turned off): quiet side toast for market conditions; auto-hides.
- After-exit check: optional "why did you close?" chips AFTER the exit. NO pre-exit check of any kind.

## Nice to have: extra CoinGecko features (after checkpoints, in order)
1. What Tilt saved you: counterfactual of blocked/ignored trades via price history (counts missed winners too). ~0.5 day, Day 6.
2. Pre-session market weather: side note on opening jup.ag, today's conditions vs your worst-loss conditions. ~0.5 day.
3. Entry-location score: entry percentile within 24h range; also a rule fact. ~1 hour.
4. Visual exit replay: per-trade chart (entry, stop moves, exit, after). ~1 day, first to cut.
5. Trader vs the house: JLP performance as a fun fact only, never a warning. ~1 hour.

## Coach handles the trader's own rules (9 Dec)
- Trader can write rules in own words, edit existing ones ("make it 6x"), or several at once; coach maps them to slots.
- Coach may suggest a change backed by the trader's numbers; trader decides.
- Before saving: confirmation card listing every change old -> new per slot (rule, condition, number, strength), plain English from code (readback). Nothing saved until Confirm.
- Unsupported wish -> say so plainly + offer the closest enforceable rule. NEVER silently swap in a different fact or pretend it is tracked; a proposed substitute must be clearly labelled as different. Log each unsupported wish (missing_fact_requests) so the most-asked facts get added later.

## Decisions + schedule (9 Dec)
- All 9 recommended answers accepted (Claude API, Railway, trader-signed promise memo + daily fingerprint, fail open, rules all assets + optional asset filter, chain as history backbone, onchain/Helius IDL, own wallet for judge mode).
- Name stays Tilt for now; keep it in ONE constants file (APP_NAME) so a rename is quick.
- Schedule: build + debug everything by night of 14 Dec. 15 Dec = no new features: deep check of every stage, UI polish, README, demo video, submit by evening IST.

## Decisions (16 Dec, after the 15 Dec "rules not enforced" bug)
- Root cause: USDC-paid opens (pre-swap) had unknown collateral -> unknown leverage -> leverage rules skipped silently. Fixed in core (paidValueUsd); token prices by mint from CoinGecko onchain as a fallback.
- Never silent: a trade let through without every applicable rule checked shows a note on jup.ag; verdicts record skipped rules.
- Card strength from the trader's own words (block / pause / remind), capped by policy, Confirm still required. Replaces "pause/block never pre-selected".
- Rules can be disabled (reversible), turned back on, or deleted (real delete; the change log keeps the old rule + reason). The coach can propose delete / replace cards; nothing changes without Confirm.
- No Demo mode in the extension; the demo lives only on the website's /demo.
- "What it checks": all 20 listed facts are computed at the click (test: packages/core/test/what-it-checks.test.ts); none removed.

## Open to-dos
- Claim CoinGecko Analyst key.
- Get current Jupiter Perps IDL for args of closePositionRequest3 / instantDecreasePosition2.
- Past Jupiter Perps trade history for receipts (Helius history + IDL decode), fallback: tagged trades + watcher log.
- Hosted LLM with usage cap; keys server-side.
- Borrow ideas from strong competitors when useful (Hindsight, Tape, etc.).
