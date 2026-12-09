# Learning log

One short section per module, written in plain English at the end of each build session:
- What it does
- How data flows through it
- Which file to read first
- One small thing you could change yourself to understand it

## Module 0: fixtures and IDL scripts
Two scripts in `scripts/` pull real data from Solana via Helius: `fetch-idl.ts` saves Jupiter's current instruction list (`idl.json`), and `fetch-fixtures.ts` saves real Perps transactions to `packages/core/test/fixtures/`, named by kind.
Flow: `.env` key -> Helius RPC -> files on disk; the key is never printed. Read `scripts/fetch-fixtures.ts` first (see `kindOf`).
Try it: change `MAX_SIGS` to 400 and re-run `pnpm fetch:fixtures` to collect more fixtures.

## Module 1: Jupiter adapter (decode + normalize)
Turns the transaction jup.ag asks the wallet to sign into plain Actions like `{ type: "move_stop", asset: "SOL", stopPrice: 55, prevStopPrice: 58 }`.
Flow: transaction bytes -> `decode.ts` (reads the message, keeps only Jupiter Perps instructions, decodes their args with `idl.json`) -> `normalize.ts` (maps them to open/add/close/... using your positions if available) -> `Action[]`. `markets.ts` works out the asset and side from the position address, because the market account usually hides in a lookup table. No network calls, so it's fast enough to run inside a sign request.
Read first: `packages/core/test/jupiter.test.ts` (each real fixture and what it becomes), then `normalize.ts`.
Try it: in the "set_stop" test, change `triggerAboveThreshold` to `true` on a copy and watch it turn into `set_target`. Or add a market to `CUSTODIES` in `markets.ts` once Jupiter lists one.

## Module 2: facts, rules, checker, readback
Turns one Action into numbers ("facts"), tests your rules against them, and says pass / remind / pause / block / unreadable, with a reason in numbers ("stop moved 5.2% further away, $58 -> $55").
Flow: `Action` + `FactContext` (positions, account value, prices, today's losses, CoinGecko snapshot, the clock) -> `facts/compute.ts` -> `{ values, notes }` -> `rules/check.ts` with your rules -> `Verdict`. `rules/schema.ts` (Zod) rejects any rule that doesn't fit, like `leverage > "high"`. `rules/readback.ts` turns a rule back into a sentence ("Stop me if I move my stop further away.") so you can confirm what the checker will actually enforce.
Three things to know:
- Leverage is the leverage of the position AFTER the trade, so a small add can't sneak a position past 5x.
- If an input is missing, that fact stays undefined. A rule that needs it is listed as "skipped: missing data" and never fires on a guess.
- The safety gate at the top of `check()` lets close, reduce, a first stop and a tighter stop through before any rule runs. Cancelling an order doesn't get that pass: cancelling your only stop can be blocked.
Read first: `facts/catalog.ts` (the 17 facts in one list), then `test/rules.test.ts` (each real transaction and its verdict).
Try it: change `FEE_RATE_ROUND_TRIP` in `compute.ts` to `0.002` and watch the risk test in `facts.test.ts` fail by the fee difference. Or change `LEAD.pause` in `readback.ts` to "Ask me twice" and see the readback tests change.
