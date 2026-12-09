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
