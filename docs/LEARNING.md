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
