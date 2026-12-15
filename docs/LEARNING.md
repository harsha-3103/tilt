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

## Module 3: the extension (doorway, bridge, background, cards)
Sits on jup.ag and checks every trade before Phantom opens. Green trades go straight through. A pause or block is rejected right away (like clicking Reject in Phantom) and a card explains why. Nothing is ever held waiting for you.
Flow: you click on jup.ag -> jup.ag asks the wallet to sign -> `lib/wallet-hooks.ts` catches the call -> `lib/decide.ts` (decode -> normalize -> facts -> check, about 0.1 ms) -> the doorway either calls the real wallet or throws error 4001 and shows a card from `ui/cards.tsx`. Context (rules, prices, losses today, positions) comes from `entrypoints/background.ts` through `entrypoints/bridge.content.ts`: on page load, and again every 60 s.
Three parts, because Chrome splits them:
- Doorway (`entrypoints/doorway.content.ts`, MAIN world): lives inside jup.ag's page, so it can wrap the wallet. It can't talk to the extension directly.
- Bridge (ISOLATED world): same tab, but it can talk to the extension. It relays messages with `window.postMessage`.
- Background: holds the context. For now that's DEMO data (`lib/demo.ts`); later it comes from the server.
Proceed on the Slow down card gives a one-time pass (`lib/pass.ts`): same asset + side + action type, same size or smaller, 60 s, used up by the next matching request.
TEMPORARY: `lib/positions.ts` updates positions from trades the wallet actually signed (open, stop, target, close), so "stop 58, then 55" gets blocked in a live test. The server replaces this.
Read first: `entrypoints/doorway.content.ts` (about 100 lines, the whole story), then `lib/decide.ts`.
Try it: in `lib/demo.ts`, change the leverage rule's `value: 5` to `2`, run `pnpm --filter @tilt/extension build`, reload the extension, and open a 3x trade: the Slow down card appears. Or change `PROCEED_REASON_CHARS` in `ui/cards.tsx` to 20.

### Fix (9 Dec): the one-time pass now allows 2%
Found live: after Proceed, the next click often got paused again. Jupiter rebuilds the trade at the fresh price on every click, so the retry came back a few cents bigger and failed "size <= original". Now size and collateral may be up to `PASS_TOLERANCE` (2%, in `lib/pass.ts`) above the paused trade. When a pass doesn't fit, the console says exactly why, e.g. `pass refused: size $60.62 > $59.20 + 2%`. The Slow down and Blocked cards also say that Jupiter's "User rejected the request" came from us, not from an error.
Try it: set `PASS_TOLERANCE` to `0`, rebuild, and watch the console's "pass refused" lines when you retry a paused trade.

### Change (9 Dec): a pass waives only the rules you acknowledged
A pass used to waive any pause on a matching retry. Now it remembers which pause rule(s) were on the Slow down card when you clicked Proceed (`waives` in `lib/pass.ts`), and the retry always goes through the checker again:
- Same pause rule(s) only: released, pass used up.
- A block rule fires now (say a third loss closed meanwhile): Blocked card, pass kept.
- A different pause rule fires now (say SOL ran up 4% in the last hour): a new Slow down card showing only the new rule, pass kept. Proceed there waives all the pause rules for that trade.
The console says why, e.g. `pass refused: new pause rule no-chasing (pass only waives demo-max-5x)`.
Read: the "the retry after Proceed" tests at the bottom of `test/decide.test.ts`.
Try it: in test (3), change `runUp1hPct: 4` to `2` and watch the retry go through, because the no-chasing rule no longer fires.

## Module 4: the server (sign-in, rules, verdicts)
A small Hono API on Node with a Postgres database (Neon). It knows who you are (your wallet), keeps your rulebook, and records what the doorway decided.
Flow:
- Sign-in: the app asks `POST /auth/nonce` for a one-time message, your wallet signs it, and `POST /auth/verify` checks the ed25519 signature with Node's own crypto. You get back a random token, and only its sha256 is stored, valid 7 days. Every `/v1` route needs `Authorization: Bearer <token>`.
- Rules: every rule goes through `RuleSchema` (from core) before it's saved. Tightening is instant, but only if `compareRules()` (core) can PROVE the new rule is stricter: it fires everywhere the old one did, and its outcome is at least as strong. So "tighten" can't be used to loosen quietly. Loosen and disable need a 10+ character reason. Every change lands in `rule_changes` (old, new, reason, time) for the coach.
- `POST /v1/verdicts` stores the doorway's verdict and what you chose (released / cancelled / proceeded + reason).
Two database URLs: the app uses `DATABASE_URL_POOLED` (Neon's pooler, many short connections), and migrations use `DATABASE_URL` (direct). Tests never touch Neon: they run the real migrations on PGlite, a Postgres that lives in memory.
Read first: `apps/server/src/app.ts` (every route on one screen), then `src/auth.ts`, then `test/rules.test.ts`.
Try it: change `LOOSEN_REASON_CHARS` in `src/routes/rules.ts` to 30 and run `pnpm test`. The "loosen with a reason" test still passes, because its reason is long enough. Then shorten that reason and watch it fail.

## Module 5: live data (CoinGecko snapshot, positions, today's losses, account value, /v1/context)
One call, `GET /v1/context?tz=Asia/Kolkata`, gives the extension everything a check needs: core's `FactContext` (your open positions with stop/target, account value, prices, today's losses, the market snapshot), your active rules, and `notes` saying why anything is missing. Missing data is left out, never filled in, so rules that need it are skipped.
Flow:
- **Market** (`jobs/marketSnapshot.ts`): a job ticks every minute and refreshes only what's due: price 1 min, 24 h chart + derivatives 5 min, trending 15 min, fear & greed 60 min. Each refresh stores a row in `market_snapshots`. If nobody has called /v1/context for 10 minutes it sleeps; the next call wakes it and waits up to 8 s for fresh data. /v1/context drops any part that's too old (price over 3 min, for example) instead of serving it stale.
  - Run-up 1h/4h = latest 1-minute price vs the chart price 1 h / 4 h earlier. So a spike in the last few minutes counts even though the chart lags.
  - Volatility = std-dev of hourly % moves over 24 h (the "typical 1-hour move").
  - Crowding = where this coin's funding rate ranks among all ~1,600 coins on CoinGecko (0-100). A rank needs no unit, and CoinGecko doesn't document funding's unit.
- **Positions** (`services/positions.ts`): two Helius calls (all your Position accounts, all your order accounts), decoded by core's `accounts.ts`. Stop vs target comes from the order's "trigger above/below" flag + your side, the same rule the doorway uses. It's never decided from the current price, because that comparison flips when price crosses the trigger. Limit orders to ADD are Trigger orders too, but they're `Increase`, so they're ignored. Cached 15 s.
- **Today's losses** (`services/today.ts` + core's `history.ts`): reads the transactions of each position account touched today and decodes the events Jupiter writes into every trade. One trade = size 0 -> 0, however many partial closes. Net = USD paid back - USD collateral put in. That counts every fee exactly once: Jupiter's `pnlDelta` is the price move only (no fees), the payout already has the close and borrow fees taken out, and the open fee comes out of the deposit (proven by a test on real trades). Two of your 9 Dec trades were "profit" by Jupiter's flag but losses after fees. Closes by Jupiter's keeper (your stop or target triggering) count too. If any trade closed today can't be valued, the answer is "unknown" with the reason, never a partial count.
- **Account value** (`services/account.ts`): wallet tokens (CoinGecko onchain balances) + for each open position, collateral + unrealised PnL at the CoinGecko price. It's **approximate**: borrow fees since open and the close fee are left out, and `notes.accountValue` says so, so the UI can show "about $X". `PUT /v1/account {"manualAccountValueUsd": 2500}` overrides it; `null` clears it.
- Keys: `services/coingecko.ts` is the only file that reads COINGECKO_API_KEY, `services/helius.ts` the only one for HELIUS_API_KEY. Both retry on 429/5xx and scrub the key from errors. Everything sent to clients carries `attribution: "Powered by CoinGecko API"`.
Read first: `apps/server/src/routes/context.ts` (the whole answer assembled in one place), then `packages/core/src/adapters/jupiter/history.ts` (how a trade's result is worked out), then `test/live.test.ts`.
Try it: run `pnpm --filter @tilt/server live:positions` to see your wallet read live (positions, orders, today's losses, account value). Then change `REFRESH_MS.trending` in `jobs/marketSnapshot.ts` to `5 * MIN` and run `pnpm test`: the tier test fails: at 15 minutes trending has been fetched 4 times, not the expected 2.

## Module 6: extension <-> server (Connect page, sync, verdicts)
The extension now runs on YOUR data. You sign in once with your wallet, and from then on the background pulls your rules, positions, losses today and the CoinGecko snapshot from the server every minute, and sends every verdict back.
Flow:
- **Sign-in** (`apps/web`, served by the server at `/connect`): pick a wallet (any installed Wallet Standard wallet: Phantom first, then Solflare, Backpack, ...) -> `POST /auth/nonce` -> the wallet signs the message (free, no transaction) -> `POST /auth/verify` -> a session token -> `chrome.runtime.sendMessage(EXTENSION_ID, {type: "session", token})`. The background accepts it only from the server's exact origin + `/connect` page, asks `GET /v1/me` whose token it is, then stores it. Read `apps/web/src/connect.ts` (the four steps, no UI).
- **The pinned ID**: the manifest carries a public `key` (`packages/core/src/config.ts`), so Chrome gives the extension the same ID everywhere. The server's CORS lets in only that extension and its own origin; jup.ag can't call the API. A test proves the ID really comes from the key.
- **Sync** (`entrypoints/background.ts`): `GET /v1/context?tz=<your browser's time zone>` every 60 s (alarm), and when a jup.ag tab loads (at most once per 5 s). One fetch at a time. 401 = signed out: the token is forgotten. Server down = the last context stays, but after 5 minutes its prices/market/account value are dropped so those rules skip instead of judging on old numbers. `lib/sync.ts` turns the answer into the doorway's context.
- **Right after a trade**: the doorway still updates positions itself (`lib/positions.ts`) so "set stop, then move it" ten seconds later is judged correctly. Those local positions win for 20 s (`LOCAL_HOLD_MS`: chain confirmation + the server's 15 s position cache), then the next refresh's server positions replace them.
- **Verdicts**: the doorway reports each decision (`lib/verdict-report.ts`): released (went to the wallet), cancelled (blocked, or Don't trade on a Slow down card, or the card was abandoned) or proceeded + your reason. Bridge -> background -> `POST /v1/verdicts`. They're queued in storage first, so nothing is lost while the server is down. The token never enters the page.
- **Popup**: Connect wallet / wallet + active rules + last sync / Sign out (also ends the session on the server). **Demo mode** switches back to the made-up demo context for judges without a Jupiter history; nothing is sent to the server then.
- **Core fix**: an account value of 0, negative, NaN or Infinity now leaves `risk_pct_of_account` undefined (rule skipped), never infinite or negative.
Dev shortcut: after signing in once, `pnpm --filter @tilt/server seed:wallet <YOUR_WALLET>` locks the 3 demo rules for your real wallet, straight in the database (`src/dev/seedDemoRules.ts`). Run it twice and nothing doubles: a rule with the same WHEN / IF / THEN is skipped.
Read first: `entrypoints/background.ts` (top comment, then `doRefresh`), then `lib/sync.ts`, then `apps/web/src/connect.ts`.
Try it: change `LOCAL_HOLD_MS` in `lib/sync.ts` to `0` and run `pnpm test`: the "local wins" test fails, because the server now always wins, even a refresh that started 2 seconds after your trade. Or change `SERVER_URL` in `packages/core/src/config.ts` when the Railway URL exists: that one line moves the extension, the Connect page link and CORS together.

## Module 7: deploying the server to Railway (one service)
One service serves everything: the API, the Connect page at `/connect`, and the jobs.
Flow on Railway: the `Dockerfile` at the repo root is picked up automatically -> `pnpm run build` (install from the lockfile, build `apps/web` into `apps/web/dist`, typecheck the server) -> before each deploy goes live, Railway runs the **pre-deploy command** `pnpm migrate` (migrations once per deploy, on the direct `DATABASE_URL`) -> `pnpm start` -> Railway waits for `GET /health` to answer 2xx.
Things to know:
- **Why a Dockerfile, not railway.json**: Railway deprecated `railway.json` (new services can't use it, and it stops being read on 1 Jan 2027). Its replacement, `.railway/railway.ts`, needs the Railway CLI and its docs don't yet show a pre-deploy command. A Dockerfile is always used when present. The two settings it can't hold (pre-deploy command, healthcheck path) are set once in the dashboard.
- **No compile step for core**: the server runs TypeScript with `tsx` (now a runtime dependency), so `@tilt/core`'s `.ts` source resolves as-is. `pnpm --filter server build` is a strict typecheck, so a type error fails the deploy.
- **Boot checks** (`src/env.ts`): if any of `DATABASE_URL_POOLED`, `COINGECKO_API_KEY`, `HELIUS_API_KEY`, `PUBLIC_URL` is missing, the server exits with one line naming only the missing ones. In production it also refuses to start without the Connect build.
- **PUBLIC_URL** is the server's public address: the sign-in message's domain, and the only web origin CORS allows (plus the pinned extension). It must equal `SERVER_URL` in `packages/core/src/config.ts`, which is what the extension calls.
- **/health** is always 200 while the process runs, with `db: true/false` (ping capped at 2 s), so a database blip doesn't get a healthy server restarted.
Read first: `Dockerfile` (short, commented), then `apps/server/src/index.ts`.
Try it: `PORT=8788 NODE_ENV=production PUBLIC_URL= pnpm start` and read the one-line error. Then set `PUBLIC_URL=http://localhost:8788` and `curl localhost:8788/health`.

### Change (10 Dec): the extension talks to the live server
`SERVER_URL` (core `config.ts`) is now the Railway URL unless the extension was built with `TILT_SERVER_URL` (`pnpm --filter @tilt/extension build:local`). WXT bakes the choice in at build time (`define` in `wxt.config.ts`); in tests and on the server the constant isn't defined, so `typeof` makes the code fall back to live. The manifest always lists both servers, so the extension ID never changes. Everything about deploying: `docs/DEPLOY.md`.
Try it: run `pnpm --filter @tilt/extension build:local` and look for `[build] extension talks to http://localhost:8787` in the output, then `build` again and see the live URL.

## Module 8: the math lab (`math-lab/`, standalone)
A separate lab that implements the frozen math spec (`math-lab/SPEC.md`, v3-minimal) on real data before any of it goes into the app. It has its own `package.json` and is not part of the pnpm workspace. Full numbers: `math-lab/REPORT.md`. Spec-to-code map: `math-lab/SPEC-MAP.md`.

**Flow:** CoinGecko hourly prices + Fear & Greed, and Helius transactions → cached in `math-lab/.cache` (git-ignored; reruns cost 0 calls) → pure functions in `src/core` → `pnpm stage2` / `pnpm stage3` write results → local UI (`pnpm dev`, localhost:5180).

**What each layer does:**
- **Layer 1, market weather (`src/core/market/`).** Every hour it labels each coin's volatility (low / normal / high), trend (up / ranging / down) and mood (Fear & Greed).
  - A state only changes after it holds for a while, so it flips at most a few times a day: ≤ 3 times on 98.6%+ of days.
  - Crowding is a single info line, never a rule.
- **Layer 2, live checks (`src/core/facts/live.ts`).** These run at the click:
  - cooldown after a loss
  - size as % of the account
  - "chasing" the last hour's move
  - stop discipline
  - today's loss
- **Layer 3, "your record" (`src/core/episodes/`, `src/core/discovery/`).**
  - Your history is split into **episodes** (first open → full close).
  - Each episode is marked as a **severe-loss outcome** if it lost at least 50% of the collateral committed, or was liquidated.
  - Then **8 fixed questions** are asked, e.g. "are trades opened within 15 min of a loss associated with more severe-loss outcomes in your history?"
  - A result only becomes a **pattern** if it passes a luck check. That check shuffles labels only inside the same week, so a rough *week* can't masquerade as a *habit*. It must also hold in both halves of your history.
  - Otherwise the result is an **early sign** (counts only, no rule suggested) or **not enough data**.

**What the simulations showed:**
- On 1,000 fake histories with no real effect, a false "pattern" appeared 7.1% of the time (budget 10%).
- T5 (loss streak today) ran slightly hot, so it's descriptive only. So is T4 (no stop), which couldn't be checked.
- A real +20-point effect is found two times in three at 300 episodes, but rarely below 100. Small histories get "early sign", not "pattern".
- On the four real wallets, nothing reached "pattern".

**Stated limits:**
- **No historical account value,** so risk % works live only.
- **No historical chase for ETH/BTC;** SOL's starts May 2026.
- **The biggest limit: drift inside a single week.** If something within one week makes both a situation and losses more common, the luck check can be fooled. The stress test shows it. That's why every coach sentence says "an observation from your history, not a prediction".

Read first: `math-lab/REPORT.md` (the plain-language summary at the top), then `src/core/discovery/engine.ts` (`runTests`).
Try it: in `src/core/discovery/engine.ts`, change `MIN_INFORMATIVE_WEEKS` from 6 to 3 and run `pnpm stage3`. More tests become testable on Wallets B and C, and the null simulation's false-positive rate moves. That shows why the gate exists.

## Module 9: the engine in the app (core-port)
**What it does:** the math lab's three layers now run inside the product. The maths is the same code: it was copied into `packages/core/src/engine/`, and tests prove it gives identical answers.

**Where each layer runs:**
- **Layer 1, weather (server).**
  - `apps/server/src/jobs/marketWeather.ts` replays 720 days of CoinGecko hourly prices once an hour, while someone is using the app.
  - It stores the latest volatility / trend / mood per coin in `market_weather`.
- **Layer 2, live checks (extension, at the click).**
  - The server sends *inputs* in `/v1/context` → `context.engine`: weather, the price about an hour ago, your last losing close, your previous opening sizes, and today's first account value.
  - The extension turns them into facts with core's functions (`computeFacts` in `packages/core/src/facts/compute.ts`). This takes about 0.06 ms.
  - The new facts keep the lab's names: `cooldown_min`, `risk_pct`, `chase_z`, and so on.
  - The older overlapping facts still work but are marked `legacy`.
- **Layer 3, your record (server, background).**
  - `apps/server/src/jobs/record.ts` reads your newest 5,000 Jupiter transactions. They are cached in `perps_txs`, so each one is fetched only once.
  - From those it builds episodes, runs the 8 questions, and stores the findings JSON in `record_findings`.
  - It runs when there is no record yet, after you sign in again, or after a trade closes. At most once an hour.

**How data flows:** CoinGecko + Helius → server jobs → Postgres → `/v1/context` → extension → `computeFacts` → `check`. If any engine piece fails, its facts are simply missing (rules on them are skipped) and `notes.engine` says why. It never causes an error or a block.

**Proof it matches the lab:** `packages/core/test/engine-parity.test.ts` runs the port on four real wallets (addresses anonymised) and compares every episode, fact and finding with the lab's own output.

Read first: `packages/core/src/facts/compute.ts` (the `engineFacts` function at the bottom), then `apps/server/src/routes/context.ts` (`engineBlock`).
Try it: in `apps/server/src/jobs/record.ts`, change `RECORD_MIN_GAP_MS` from 1 hour to 6 hours. The tests still pass because they read the constant. In the app, a trade closed within 6 h of the last record would then wait for the next refresh: fewer Helius calls, a staler record.

## Module 10: safety polish (transaction safety, wording, freshness, categories)
**What it does:** four small things that make the product safer and more honest.

- **Transaction safety matrix** (`packages/core/src/rules/tx-safety.ts`).
  - A wallet request can hold several transactions, and each can hold several instructions. `classifyTx` looks at **all** of them and sorts the transaction by its economic effect:
    - only reduces risk (close, partial close, new or tighter stop, cancel) → a reminder at most, never paused or blocked;
    - mixed (e.g. close + open) → only the open is checked, a reminder at most;
    - adds risk (open, increase, wider stop) → your rules decide;
    - couldn't read it → released, and the doorway logs why (fail open).
  - `capVerdict` applies that ceiling **after** the rules, in code, so no rule can get past it.
  - The decoder now throws on a cut-short transaction ("couldn't decode") instead of quietly treating it as "no Perps instructions".
- **"Severe-loss outcome"** replaces "bad". Definition, word for word everywhere: *lost at least 50% of the collateral committed, or liquidated*. The findings JSON carries `outcomeName: "severe_loss"` and `outcomeDefinition`. The maths is unchanged; the parity tests map the lab's old field names (`LAB_TO_APP` in `packages/core/test/helpers/engine.ts`).
- **Wording** (`sentence` in `packages/core/src/engine/record/engine.ts`): counts next to every rate ("4 of 9 trades (44%)"), "associated with … in your history", a neutral sentence when there's no link or a reverse one, and every finding ends "An observation from your history, not proof."
- **Data freshness in the popup.**
  - The server's `assetFreshness` (`apps/server/src/routes/context.ts`) marks SOL / ETH / BTC as usable ✓, stale ⚠ or unavailable ✗. It uses the limits `/v1/context` already had (3 min for the price, 3 h for the weather row).
  - The popup re-checks with the same limits (`freshnessNow` in `packages/core/src/freshness.ts`), so an old answer turns stale on time.
- **Fact categories:** every fact in `catalog.ts` has a `category` (Timing, Exposure, Momentum, Discipline, Drawdown, Market). The popup's "What it checks" list groups by it (`factsByCategory`).

**How data flows (safety):** sign request → `decide()` → per transaction: decode → normalize → `classifyTx` → per action: facts → `check` → `capVerdict` → doorway (release, or reject and show).

Read first: `packages/core/src/rules/tx-safety.ts`, then `apps/extension/test/tx-safety.test.ts` (one test per row of the matrix).
Try it: in `tx-safety.ts`, change the `mixed` ceiling from `"remind"` to `"pass"`. The "close + open in one tx" test fails, which shows the test pins the ceiling.

## Module 11: the demo page (judges try it with no wallet)
**What it does:** a page that runs made-up trades through the REAL checker and shows the same cards as on jup.ag. Nothing is signed or sent.

- **Where:** "Try the demo" in the popup opens `demo.html` inside the extension. The same page is also hosted at `/demo` on the server, so no install is needed.
- **Real transactions:** each scenario starts from a real Jupiter transaction in `packages/core/test/fixtures`.
  - `scripts/demo-data.ts` saves its exact bytes and where the Perps instruction's numbers sit.
  - `lib/demo-page/scenarios.ts` overwrites those numbers in place (size, collateral, stop price), so the real decoder reads them.
  - Custom shorts have no real transaction yet: they skip decode and are labelled "simulated".
- **The trader:** a $5,000 made-up account. Its "Your record" panel is the real engine run on the SYNTHETIC wallet fixture (bundled; a test re-runs it to check).
- **Market data:** `GET /v1/weather` is public and read-only (`apps/server/src/routes/weather.ts`).
  - It returns only the weather rows the job already stored, cached for 60 s, with 30 calls per IP per minute.
  - When it can't be reached, the page uses the bundled snapshot.
- **Rules:** `lib/demo-page/rules.ts` holds six demo rules. The jup.ag Demo mode keeps its own three.

**How data flows:** button → `scenarios.ts` builds bytes + a made-up context → `decide()` → `firedViews` → `Card` (the same component the doorway shows).

Read first: `apps/extension/lib/demo-page/scenarios.ts`, then `apps/extension/ui/demo/DemoApp.tsx`.
Try it: in `rules.ts`, change `demo-risk-5pct` from `> 5` to `> 10`. Scenario b now passes, and its test fails. That shows the test pins each scenario to its rule.
To refresh the snapshot with real CoinGecko-derived weather once /v1/weather is live: `DEMO_SNAPSHOT_URL=<server> pnpm --filter @tilt/extension demo:data`.

## Fix: a stop sent with the open counts as a stop
**What it does:** if one sign request opens (or adds to) a position AND sets a stop on that SAME position (same market + side), the open is judged as having that stop. `has_stop` is true, `no_stop_at_open` is false, and `risk_pct` is worked out from that stop price (not `collateral_exposure_pct`). "Same request" means the same transaction, or the same `signAllTransactions` batch.

- A stop sent in a LATER request still doesn't count at click time: the checker can only see what's in front of it.
- A stop for a different position (say ETH long while opening SOL long) doesn't count.
- An add to a position that already has a stop keeps that stop. The one in the request only fills in a missing stop.
- Safety matrix: a stop for the position being opened or increased in the SAME transaction is part of that open, so the transaction is "adds" (the rules decide). "Mixed" (a reminder at most) is only for an open alongside a reduction of an EXISTING position: a close, a partial close, a tighter stop or a stop on another position.
- With no stop, the reminder says: "No stop yet. Add one within 2 minutes and it counts." (on jup.ag the stop usually comes as a separate request). The text lives in `NO_STOP_AT_OPEN_TEXT` in `packages/core/src/rules/check.ts`.

**How data flows:** `decide()` normalizes every transaction first. Then `stopsInRequest()` collects the request's `set_stop` actions into `FactContext.requestStops`. `computeFacts` picks the one for the action's asset + side.

Read first: `stopsInRequest` and `resultingPosition` in `packages/core/src/facts/compute.ts`, then the "a stop sent with the open" tests in `packages/core/test/facts.test.ts`.
Try it: in `compute.ts`, change the open case back to `stop: null`. The four "a stop sent with the open" tests show which cases break.

## Demo polish: result pop-up, "no link" badges, a demo trader with one real pattern
- **Result in view:** after a scenario or ticket runs, a card pops up over the page (pause/block/remind as on jup.ag; a short pop-up for a pass), and the result panel scrolls into view with a brief amber ring (`DemoApp.tsx`, `show()`).
- **Badges:** `findingBadge()` in `packages/core/src/engine/findings.ts` picks the badge with the same branches as the engine's sentence. A group that did no worse (reverse or flat) shows "no link", like its sentence. The engine's own label stays "early sign" (math-lab parity); only the display word changes.
- **Demo trader:** `pnpm exec tsx packages/core/scripts/make-synthetic-wallet.ts --demo` writes `test/fixtures/engine/demo-wallet.json`. It's another seed, plus ONE planted effect: a trade opened within 15 min of a losing close gets a severe-loss move 60% of the time. The real engine finds it as the only "pattern" (cooldown). `pnpm --filter @tilt/extension demo:data` bundles its findings. Without `--demo` the generator's output is unchanged.

Read first: `findingBadge` and its tests in `packages/core/test/polish.test.ts`.
Try it: in `make-synthetic-wallet.ts`, set `PLANTED_SEVERE` to 0.2 and rerun both commands. Cooldown should drop from "pattern" to "early sign", and the demo-page test that pins it fails.

## Observation-only badge (polish-2)

**What it does:** the two record tests that can't be fairly tested on history ("no stop at open" T4, "loss streak today" T5) now show the badge "observation only" instead of "early sign" or "pattern", and their sentence starts "Observation only:" so the two always agree.
**Data flow:** `sentence()` (engine.ts) writes the sentence; `findingBadge()` (findings.ts) picks the badge; both check `DESCRIPTIVE_ONLY`. The demo page shows the caption as a hover tooltip.
**Read first:** `packages/core/src/engine/record/engine.ts` (DESCRIPTIVE_ONLY, OBSERVATION_ONLY_NOTE), then `findingBadge` in `findings.ts`.
**Change it yourself:** edit OBSERVATION_ONLY_NOTE to reword the caption.

## Module 12: the AI coach

**What it does:** a chat that explains your record and turns wishes into rules. Three flows:
1. **Explain my record:** plain words, counts next to every rate, the label exactly as the app shows it, "an observation from your history, not proof". With too little history it says "not enough data yet" and lists the rules that protect you meanwhile.
2. **Make me a rule:** the AI calls a tool (`propose_rule`) with a rule in the normal rule shape. The server builds a **card**. The card shows Before → After sentences written by `readback()` (code, not the AI). It starts on "remind", and nothing is saved until you tap Confirm.
3. **I can't track that:** if no fact can express a wish (say, "no trading on Fridays"), the coach says so, logs it in `missing_fact_requests`, and offers the closest rule it can enforce.

There's also a **starter plan** (4 questions: style, max risk per trade, wait after a loss, hours). The answers are saved in `user_declarations` and the coach suggests starter rules through the same cards.

**How data flows:**
popup Coach tab → background (adds your session token) → `POST /v1/coach/message` → `routes/coach.ts` loads your findings, active rules, weather and starter answers → `coach/context.ts` builds the CONTEXT (the AI's only source of truth) → `coach/coach.ts` asks the model → each tool call goes to `coach/proposals.ts` (RuleSchema + strength policy + tighter-only) → `coach/guard.ts` checks every number in the reply → messages and cards are saved → the popup shows the reply and cards → Confirm calls `createRule`/`changeRule`, the same functions `POST /v1/rules` uses.

**Safety rails, all in code:**
- **The key** stays on the server: the extension and demo bundles never contain it, and a test checks the source.
- **Strength policy** (`coach/policy.ts`): "block" only on your own actions or account. Market facts (CoinGecko weather, chase score, US hours) can pause at most.
- **Never looser:** a change to an existing rule must be proven tighter (`compareRules`). Loosening stays on the rules route with a typed reason.
- **Honesty guard:** a number with no source triggers one retry. If it's still there, that sentence is removed and logged in `coach_guard_log`. Allowed sources: the context, the catalog, your own words, this turn's cards, counts 0-10 and years.
- **Failure** of any kind (no key, timeout, no credit, refusal, the 30-a-day limit) gives "Coach is resting. Your rules still protect you."
- **Demo** (`POST /demo-api/coach`): the made-up trader. Limited to 15 calls per IP and 300 in total per day. Nothing is stored.

**What else the coach sees (recentActivity):** all from stored rows, the last 30 days:
- Every check that wasn't a plain pass: which rule fired, what you chose ("traded anyway" or "didn't trade"), and the reason you typed (from `verdicts`).
- Rule changes, with the before → after sentence, your reason, and how often you traded anyway against that rule since (from `rule_changes`).
- Minutes since your last losing close, and any cooldown still running, from the stored record. This can miss a loss newer than the record.

Three things aren't stored, and the context says so in `notAvailable` so the coach never guesses: today's damage and open positions (read live from the chain at each check), and how a trade ended after a pause (verdicts aren't linked to trade results).

**"Closest rule" only when it's related:** for a wish no fact covers, the coach offers a closest rule only if a fact measures the same thing less precisely ("two losses in a row" → wait after a losing close). "No trading on Fridays" gets no card. Code enforces it in `relatedCards()` (`coach/coach.ts`): a wish logged with no closest fact drops every card in that turn.

**Cost:** each call logs one line, `{"coach_usage":{model,route,input,output,cacheRead,cacheWrite}}`. The instructions, tools and catalog form a cached prefix, so repeat calls should show `cacheRead > 0`.

Read first: `apps/server/src/coach/coach.ts` (one turn), then `proposals.ts` and `guard.ts`.
Try it: add a fact to `MARKET_FACTS` in `coach/policy.ts` (say `"trending"` is there; try moving `"size_ratio"` in). The "strength policy" tests in `apps/server/test/coach.test.ts` show what changes. Live check (costs a few cents, needs the key): `pnpm --filter @tilt/server coach:live`.

## Cleanup: where every number lives

No behaviour changed here: every value is the same as before. Each number now has one home, so it can't quietly disagree with a copy somewhere else.

- **Engine maths** (`packages/core/src/engine/constants.ts`): fees, the size_ratio window (19, needs 5), "price 60 min ago" and its ±3 min tolerance, the T1–T8 thresholds, the Fear & Greed zones, the dwell times and derivatives staleness. Each has a comment naming its `math-lab/SPEC.md` section. The server imports the same constants (for example `engine.PRICE_AGO_MS`), so the live check and your record always measure the same thing.
- **Text built from those numbers**: the TESTS descriptions, the "add a stop within 2 minutes" reminder and the catalog's "Above 2 = chasing" are now built from the constants, so they can't go out of date. `packages/core/test/constants.test.ts` pins each value and each sentence: if one changes, that test fails on purpose.
- **Limits both sides must agree on** (`packages/core/src/limits.ts`): the verdict body caps and the starter-plan answer ranges.
- **Server knobs** (`apps/server/src/config.ts`): rate limits, timeouts, cache times, page sizes. Five can be set from env without a code change. Leave one blank to keep its default:

| Env variable | Default |
|---|---|
| COACH_DAILY_LIMIT | 30 messages/day |
| COACH_HISTORY | 50 messages |
| DEMO_COACH_PER_IP_PER_DAY | 15 |
| DEMO_COACH_GLOBAL_PER_DAY | 300 |
| COACH_TIMEOUT_MS | 30000 |

- **Extension knobs** (`apps/extension/lib/config.ts`): polls, timers, the offline verdict queue and the demo ticket limits. An extension can't read env at runtime, so change these there and rebuild.

Read first: `packages/core/src/engine/constants.ts`.
Try it: set `COACH_DAILY_LIMIT=3` in your `.env`, restart the server and send the coach 4 messages. The 4th gets "That's today's 3 coach messages."

## Receipts: one line from your record on the card

When a rule fires, the card can add ONE line from your own record about the same behaviour, for example on the cooldown card: "Your record: trades opened within 15 min of a losing close: 13 of 17 had a severe loss (76%), vs 25 of 217 otherwise (12%). Pattern. An observation from your history, not proof." It's display only: the verdict, the maths and the thresholds are untouched.

- **Which rules get one:** only rules on a fact that has a record test: cooldown_min → T1, size_ratio → T2, chase_z → T3, no_stop_at_open → T4, losses_today → T5, volatility → T6, trend → T7, mood → T8 (`RECEIPT_TESTS`). A rule on risk_pct or leverage never gets one.
- **When:** only when the record panel's badge is "pattern", "early sign" or "observation only" (on the card shortened to "Observation only: can't be fairly tested on history."; the long caption stays in the record panel). All three mean the group did worse: `findingBadge` already says "no link" when it didn't. "No link", "not enough data" and "nothing to compare" show nothing.
- **Text:** built by code from the counts, the same badge as the record panel and the same "not proof" tail. Never by the AI.
- **Speed:** the background turns the server's findings into one line per fact once per sync (`toDoorwayContext` → `context.receipts`). At click time the card only looks a line up. No findings cached (no record yet, older server, broken JSON) = no line. It fails open.
- **Data flow:** `/v1/context` `findings.json` → `receiptsByFact()` (background) → `DoorwayContext.receipts` → `cardReceipt()` (doorway, demo page) → `<Receipt>` on the card.

Read first: `packages/core/src/engine/receipts.ts`, then `cardReceipt` in `apps/extension/lib/fired.ts`.
Try it: drop `"early sign"` from `SHOWN` in `receipts.ts`, so only patterns and observations get a receipt. The early-sign test in `packages/core/test/receipts.test.ts` fails and shows you what changed.

## Rule backtest: "would have fired on" your past trades

Every rule card from the coach, every rule on the demo page and every rule in the popup's new **Record** tab shows how the rule would have done on your own closed trades. For example, the demo cooldown rule: "Would have fired on 17 of your 230 past trades. Of those 17, 13 (76%) ended in a severe loss, vs 25 of 213 (12%) of the rest." It always carries the label "Backtest on your history: hindsight, not a guarantee." and never says "would have saved you $X".

- **No guessing.** Each rule fact maps to a value stored per past trade, measured at the trade's open with only data from before it: cooldown_min (T1), size_ratio (T2), chase_z (T3), no_stop_at_open (T4), losses_today (T5), volatility/trend/mood (T6–T8), plus asset, side, opening size and opening leverage (`BACKTEST_FACTS`). Any other fact (risk_pct needs your account value back then; added_to_loser is checked on adds, not opens) gives "Can't backtest this rule on your history: …" with the reason. A trade whose value is unknown is left out and counted ("4 past trades left out: data missing").
- **Same answer as the checker.** Each past trade's values go through the real `check()`, so "would have fired" means exactly what it means on jup.ag.
- **Who writes it:** code. The server adds `card.backtest` AFTER the AI is done and stores it with the card. The AI never sees or writes it.
- **CoinGecko:** "Powered by CoinGecko API" is added when a market fact (chase, volatility, trend, mood) is used. The demo trader's market data is made up, so the demo says "Market data: synthetic (demo)" instead.
- **Data flow:** record job → `recordTrades(episodes, facts)` → `record_findings.trades` (new column) → `backtestRule(rule, trades)` (coach routes at proposal time; `GET /v1/record/rules`) → `<BacktestView>`.

Read first: `packages/core/src/rules/backtest.ts`.
Try it: add `"us_market_open"` to `BACKTEST_FACTS` (with a value in `pastTradeOf`, computed from `openAt`). The "every catalog fact is either mapped or has no equivalent" test in `packages/core/test/backtest.test.ts` shows you it's now backtestable.

## Trade replay: one trade on a price chart

"Replay" on a trade draws its hourly price from 24 h before the entry to 72 h after the exit (see "The replay chart" below for what it shows). Below it: "Powered by CoinGecko API" and the list of events (a text version of the chart).

- **Prices:** `price_hours` table (asset, hour, price). The server reads what's stored, asks CoinGecko ONCE for any missing hours (the existing CoinGecko client: retries, 429 back-off), and stores them, including "no point near this hour" as null. A stored hour is never fetched again. Hours from the last 2 h aren't stored (CoinGecko's newest point can still move).
- **Fails open:** CoinGecko down or no data = "No price data for this period", never an error.
- **Where:** popup **Record** tab (your latest 30 closed trades) and the demo page's record panel (3 demo trades). The demo charts use the demo trader's OWN made-up price path, labelled "Synthetic prices (demo), not market data." A synthetic trade on real prices would be a lie.
- **The chart:** plain SVG in `apps/extension/ui/record/ReplayChart.tsx`, no chart library, so the popup stays small.
- **Data flow:** `GET /v1/record/trades/:id/replay` → stored trade events + `priceHours.series()` → `buildReplay()` (core) → `<ReplayChart>`.

Read first: `packages/core/src/engine/trade-replay.ts`, then `apps/server/src/services/priceHours.ts`.
Try it: change `REPLAY_BEFORE_MS` in `trade-replay.ts` from 24 h to 12 h. The window test in `packages/core/test/backtest.test.ts` fails, and the charts start closer to the entry.

### The replay chart

It looks like a trading app's line chart: price axis on the right, time axis at the bottom, faint gridlines, one 1.5 px line with a soft fill under it. Entry and Exit are horizontal price lines with tags on the price axis. The stop is a dashed red line with its own tag, and it glides to its new level when it's moved. During the trade, the area between the entry line and the price is green while in profit and red while losing. The trade's period is a faint band, marked "zoomed" when a short trade was stretched so it can be seen.

**After you exited is the point of the chart.** A "You exited here" line, then the price as a brighter dashed "ghost" line for 72 h, with a live tag ("+8.4% since you left"). Under the chart: "After you exited: price went +X% in 24h, +Y% in 72h." and "Hindsight, not a verdict."

- **The numbers come from core, not the chart:** `afterExit()` in `packages/core/src/engine/trade-replay.ts` works out the move at 24 h and 72 h, the peak (best for you) and the trough (worst). "For you" is side-adjusted: up is good for a long, down is good for a short. The summary sentence gives plain price changes ("price went"), and for a short it adds "For a short, a fall is in your favour." The chart marks the peak, and the trough too when it's bigger. Tested in `packages/core/test/after-exit.test.ts`.
- **72 h of data:** the server's price-hours store fetches any missing hours once (as before, just a longer window). Recent trades show what exists so far ("in the 30h since"). The demo uses its own made-up prices up to the end of the demo history (27 Nov), and the panel picks trades with the full 72 h.
- **Playback** (`apps/extension/ui/record/playback.ts`, plain functions with tests): it plays once when it first appears, in 3 s at 1x, and stops on the last frame without looping. "1x" and "2x" restart it at that speed. Clicking the chart while it plays switches to 2x from where it is. With "reduce motion" on, it shows the last frame.
- **One number drives the picture:** `progress` (0 to 1). Everything drawn is worked out from it each frame, so the price tags and "since you left" move smoothly. One `requestAnimationFrame` loop; no chart library.
- **Speed:** measured on the demo page in headless Chrome: 60 fps at 1x and 2x, frames within 16.8 ms after the first, about 2.8 ms of main-thread work per frame.

Read first: `apps/extension/ui/record/ReplayChart.tsx` (the top comment lists the parts), then `afterExit` in core.
Try it: change `BASE_MS` in `playback.ts` from 3000 to 5000. The replay slows down, and the "1x takes BASE_MS" test still passes because it reads the constant.

### The coach can show a trade: show_replay

The coach has a third tool, `show_replay {episodeId}`. It can attach ONE past trade's chart to its reply, for example the clearest example of a pattern it's explaining. The AI only names the trade. The server checks that the trade is on the allowed list (your own trades, or on the demo the demo trader's charts) and builds the chart itself from stored data. The chat shows it under the reply, and the history brings it back (`coach_messages.replay_id`, migration 0005).

- **What the coach can pick from:** `CONTEXT.replayableTrades`, each record test's example trades, worst first.
- **Demo:** asked about the cooldown pattern, the demo coach is offered the cooldown trades that ended in a severe loss, biggest loss first. The first is SOL long, 22 Jun 2026 12:52 (lost 89.7% of its collateral).
- **Demo charts must make sense:** the demo trades are made up, and some synthetic exits land below a long's stop. `replayProblems()` (core) finds a price beyond the active stop before the exit, or an exit beyond it that isn't a liquidation. Those trades are never shown or offered. The history and every count stay as they were: 7 of the 13 cooldown trades pass.

Read first: the `show_replay` branch in `apps/server/src/coach/coach.ts`, then `replayProblems` in `packages/core/src/engine/trade-replay.ts`.
Try it: in `apps/extension/lib/demo-page/history.ts`, sort the T1 examples newest first instead of by biggest loss, then regenerate the demo data. The test "the coach's T1 examples are the consistent rest" fails and shows the new order.

### When the background syncs (and why the popup could sit on "…")

Reloading the extension empties `storage.session`, where the background keeps the last `/v1/context` answer. The Status tab only reads that cache. Before this fix, a fresh worker waited for the 1-minute alarm or a jup.ag tab before syncing. A failed first sync left no message, because the error was stored on the cache and there wasn't one yet. Every worker start also re-created the alarm, which restarts its clock.

Now the background syncs when the worker starts, and again when the popup asks for status with nothing fresh. A failed sync stores its reason on its own (`syncError`), so the popup shows "Last sync failed: …". The alarm is only created when it's missing.

The sync needs only `/v1/context`. Newer endpoints (the coach, `/v1/record/*`) are called by their own tab when it's opened, so an older server without them can't stop rules or market data from syncing. `apps/extension/test/background-sync.test.ts` runs the real background against such a server.

In Demo mode there's no sync at all: the background serves the made-up demo context. The Status tab used to show "…" for Active rules and Synced anyway, which looked like a stall. It now says "Demo mode: using made-up data, not synced" (`DEMO_STATUS` in `entrypoints/popup/Popup.tsx`). The Market data rows still show REAL prices in Demo mode. The background asks the public `GET /v1/weather` (no sign-in, no user data) at most once a minute (`DEMO_MARKET_REFRESH_MS`), and each row shows the latest hourly close, its age and whether it's usable. If the server can't be reached, the rows stay at "never".

Read first: `doRefresh` and `status` in `apps/extension/entrypoints/background.ts`.

## The look: one identity, calm cards (ui-polish)
**What it does.** Every screen shares one look, set in `apps/extension/ui/theme.css`: one accent colour (indigo, `accent-*` classes), Tailwind's zinc greys, the system font, and a visible focus ring for keyboard users. Status colours each keep one meaning: Paused = amber, Blocked = red, Reminder = sky, Allowed = emerald (`OUTCOME` in `ui/cards.tsx`). The mark (a tilted bar on a pivot) and the small wordmark live in `ui/brand.tsx`.

**The cards.** On jup.ag and the demo page, a Paused or Blocked card is a 360 px panel in the top-right corner, with no dark overlay over the page. It reads top to bottom: the rule → "Now: <fact>" → the receipt line → (Paused only) "Why take this trade anyway?" → buttons. "Don't trade" is the filled button, so the calm choice is the obvious one. "Proceed with this trade" unlocks after 120 characters. Then a short line says "Unlocked for this trade for 60 seconds. Click Long again on Jupiter to continue." (`unlockedText` in `lib/labels.ts`; the 60 comes from `PASS_TTL_MS`, never typed twice). Exits and tighter stops get a small "Tilt never stops an exit or a tighter stop." line in the corner, not a card. The word "pass" stays inside the code; the trader never sees it.

**Read first:** `ui/cards.tsx`. **Change it yourself:** swap the accent by editing the `--color-accent-*` values in `ui/theme.css` (and `ACCENT_HEX` in `ui/brand.tsx` for the icon).

**The demo page (ui-polish).** `ui/demo/DemoApp.tsx` is built for a judge with ten seconds: one line (`DEMO_HERO`), one big button ("Try a revenge trade", which runs scenario a and shows the Paused card without scrolling away), then a 3-step strip (Try a trade → See your record → Ask the coach) that scrolls to each section. Every scenario shows its outcome badge (Paused / Blocked / Reminder / Allowed) before you click, taken from the scenario's `expected` field. Market weather is one slim strip with the CoinGecko credit. Long explanations sit behind "Why?" (a plain `<details>`). **Change it yourself:** the hero words are the `DEMO_HERO` constants at the top of the file.

**The coach chat (ui-polish).** `ui/coach/CoachChat.tsx`: your messages are accent bubbles on the right, the coach's are grey on the left. While a reply is on its way (5 to 15 s), a "Thinking…" bubble with three bouncing dots shows (`COACH_THINKING`; the dots stand still for people who turn motion off). When the coach can't answer, its "Coach is resting. Your rules still protect you." line gets its own quiet bubble with a moon, never an error. Rule cards and replays use the chat's full width.

**The popup (ui-polish).** `entrypoints/popup/Popup.tsx` is one width (360 px) on every tab, so it never jumps. While the background hasn't answered, grey skeleton bars (`ui/Skeleton.tsx`) stand in for numbers; "…" is gone. Signed out, it shows one line, "Connect wallet" and "Try the demo". With no rules yet it says "No rules yet: ask the coach or try the starter plan." with an "Open coach" link (`NO_RULES` in `Record.tsx`). A failed sync is a red box that says your saved rules still protect you. The Record tab has the same empty states, and "Try again" when the server can't be reached. Buttons come in three kinds only (`BTN`: primary, secondary, quiet).

**The icon (ui-polish).** The mark is one SVG: `apps/extension/public/icon.svg` (a white tilted bar on a pivot, on the accent square). `node scripts/icons.mjs` (run from `apps/extension`) draws it into `public/icon/16.png`, `32`, `48` and `128` with the Chrome already on your Mac; WXT puts those in the manifest. The demo page and the Connect page use the same SVG as their tab icon. **Change it yourself:** edit the SVG (and `Mark` in `ui/brand.tsx` to match), then rerun the script.

**Accessibility (ui-polish).** Keyboard users see an accent focus ring on everything (`:focus-visible` in `ui/theme.css`; nothing switches it off). Escape closes a Paused or Blocked card, and a Blocked card puts focus on its OK button. Grey text on dark surfaces is `zinc-400` (6.9:1), not `zinc-500` (3.7:1, too faint), and green text on white is `emerald-700`. Tabs, the chat log and alerts carry screen-reader roles and labels.

## Coach chat, chat-app style (ui-polish 9)

**What it does.** The coach window now reads like Claude or ChatGPT. Coach replies are plain full-width text with a small Tilt mark (no bubble); your messages are a quiet grey pill on the right. While the coach works you see a pulsing mark and one shimmering line ("Reading your record…" → "Checking the numbers…", and "Drafting a rule card…" only if you asked for a rule). When the reply lands it fades in word by word (about 17 ms a word, 1.5 s at most), then any rule card or replay fades in. If you turned on "reduce motion" in your system, everything appears instantly.

**How data flows.** Unchanged: `CoachChat` calls `api.send`, the server answers (already honesty-checked), and the reply is shown. The reveal is pure CSS: `ui/coach/markdown.tsx` gives each word a fade with a growing `animation-delay`, so the whole text is in the page from the first moment and no timers run. Reply text is turned into elements by our small markdown reader (bold, lists, `code`), never as HTML.

**Read first.** `ui/coach/CoachChat.tsx` (the window, `Thinking`, `followUps`), then `ui/coach/markdown.tsx`. The keyframes are at the bottom of `ui/theme.css`.

**Change it yourself.** The follow-up chips come from the fixed lists in `followUps()` in `CoachChat.tsx`; the three status lines are `COACH_STAGES`.

## The exit note, once a day (ui-polish 10)

**What it does.** "Tilt never stops an exit or a tighter stop." used to pop up on every close on jup.ag. Now it shows at most once per day, where a day runs from midnight to midnight in the trader's own browser time zone (nothing is hard-coded to one zone).

**How data flows.** The doorway (in the page) can't use extension storage, so after an exit goes through it posts `exit-note` with today's local date. The bridge (`entrypoints/bridge.content.ts`) compares it with the date it saved in `chrome.storage.local`; if it's new, it saves it and replies `exit-note-show`, and the doorway shows the small toast. The trade itself never waits for any of this.

**Read first.** `lib/exit-note.ts` (two tiny functions, with tests), then the `exit-note` case in the bridge.

**Change it yourself.** To make it once a week instead of once a day, change what `localDay()` returns (for example the date of that week's Monday).

## The coach shows, not tells: visual blocks (coach-visual)

**What it does.** Coach replies are now at most two short sentences plus pictures. Ask "Explain my record" and you get one line of text, then a **snapshot** (closed trades, severe losses, liquidations, sessions, date range), a **grid of the 8 record tests** (each tile: name, a coloured badge, "13 of 17 vs 25 of 217"; tap a tile to read its sentence; the one the coach is talking about is outlined and already open), and **suggestion cards** like "Keep your cooldown rule" with "Show example" (a replay) or, for a new rule, "Make this a rule" (the usual rule card with its backtest) and "Not now". There is also a **rule activity** timeline (what each rule did in the last 30 days and what you chose), always in relative time ("about 2 days ago").

**The principle: the AI chooses, the code renders.** The AI only calls a tool (`show_snapshot`, `show_findings {focus?}`, `show_rule_activity`, `suggest {items}`) and at most names a test, a fact or a value. The server then fills every number, label, title and reason from stored data (`apps/server/src/coach/blocks.ts`). The tool schemas have no free-text field, so the AI has nowhere to put a number. That's why the honesty guard only reads the AI's text: blocks can't hold an invented number. The prompt tells the AI not to repeat a block's numbers, and code cuts any reply longer than two sentences (`limitSentences` in `guard.ts`, `COACH_MAX_SENTENCES` in `config.ts`) and logs only how many it cut.

**Time.** The coach's CONTEXT no longer has timestamps or minute counts for recent events. Code turns them into words first (`packages/core/src/relative-time.ts`: "within the last hour", "about 5 hours ago", "yesterday", "about 3 weeks ago"). The chat uses the same function, so the coach and the screen agree.

**How data flows.** The AI calls `suggest` → `blocks.ts` builds the rule from a fixed template per fact (for example, a cooldown uses the record test's own 15 minutes), runs it through the same `buildCard` checks as `propose_rule`, and writes the reason from the matching finding → the route adds the backtest and the example chart → signed in, the card is stored as a normal proposal (so Confirm saves the STORED copy) and the blocks are stored on the message (`coach_messages.blocks`, migration 0006; example charts are rebuilt when the history loads, not stored).

**Read first.** `apps/server/src/coach/blocks.ts` (one builder per block), then `apps/extension/ui/coach/Blocks.tsx` (how each block is drawn). Badge colours live in one place: `ui/record/badges.ts`, built from the design system's tones (since ui-v2: pattern = violet, early sign = orange, the rest grey). Tests: `apps/server/test/coach-visual.test.ts` and `apps/extension/test/coach-blocks-render.test.ts`.

**Change it yourself.** To add a suggestion for another fact, add it to `SUGGEST_FACTS` and give it a case in `template()` in `blocks.ts` (its rule and its title). To allow three sentences instead of two, change `COACH_MAX_SENTENCES`.

## New-trader starter pack (coach-visual)

**What it does.** A signed-in trader with no active rules sees "Start with 5 safe rules" on the popup's Status tab and above the coach's empty chat: stop me if I move my stop further away while losing (block), stop me if I add to a losing position (block), pause me if I open within 15 min of a losing close (pause), remind me if I open without a stop (remind), remind me if I risk more than 2% (remind). Each card shows its sentence, its strength and one line of why; you can remove a card or change its strength. "Add these N rules" saves them; "Customise with the coach" opens the starter-plan questions instead. Once you have any rule, the pack is gone. The demo page has the same pack under Ask the coach → "New trader" (it saves nothing there).

**How data flows.** The list lives on the server (`apps/server/src/coach/starter-pack.ts`). Each entry goes through the same `buildCard()` as a coach proposal, so the sentence is `readback()` and the strength policy still applies (a market fact could never be offered above pause). `GET /v1/coach/starter-pack` returns the cards only while you have 0 active rules. "Add these rules" sends just `[{key, outcome}]`; the server rebuilds each card from its own list, stores it as a proposal and saves it with `confirmStored()`, the exact function behind every coach card's Confirm. Then the background syncs right away, so jup.ag checks the new rules on the next trade.

**One difference from coach cards.** A coach card always opens on "remind". A starter card opens on the strength the pack suggests (block, block, pause, remind, remind), still capped by the policy. Nothing is saved until you tap Add.

**Read first.** `apps/server/src/coach/starter-pack.ts`, then `apps/extension/ui/coach/StarterPack.tsx`. Tests: `apps/server/test/starter-pack.test.ts`, `apps/extension/test/starter-pack-render.test.ts`.

**Change it yourself.** Edit an entry in `STARTER_PACK` (its rule, strength or why line), for example the 2% in `risk-2pct`. The tests check every entry still builds.

## One design system (ui-v2, item 0)

**What it does.** Every screen (popup, side panel, the cards on jup.ag, coach, record, replay, demo page, Connect page) now draws from the same small set of tokens and components, so it all looks and moves like one app.

**Tokens** live in `apps/extension/ui/theme.css`: one accent (indigo), neutral greys, a type scale (12/13/14/16/20/28 px: `text-xs`, `text-body`, `text-sm`, `text-base`, `text-xl`, `text-display`), one easing curve (`ease-tilt`) and two speeds (150 ms, 220 ms). Colours are *semantic*: `bg-canvas`, `bg-surface`, `bg-sunken`, `border-line`, `text-ink`, `text-muted`, `text-faint`. Each one is a CSS variable whose value swaps in dark mode, so you write ONE class instead of `bg-white dark:bg-zinc-900`. Inside an element with the class `tilt-dark` the dark values always apply (the jup.ag cards and the demo page), and Tailwind's `dark:` variant also switches on there (the `@custom-variant dark` at the top of theme.css).

**Status colours** live in `apps/extension/ui/kit/tone.ts`: Remind sky, Pause amber, Block red, Allowed green, pattern violet, early sign orange. Each tone gives a text, dot, pill, ring and stroke class. `VERDICT` and `STRENGTH` map checker outcomes and rule strengths to a tone and a word.

**Components** live in `apps/extension/ui/kit/` (import from `ui/kit`): `Button` (primary / secondary / quiet / danger, with a pressed scale and a `busy` spinner that keeps the width), `IconButton`, `CloseButton`, `Pill`, `Card`, `SectionLabel`, `Note` (info / warn / error / ok), `Skeleton`, `Empty`, `ErrorState`, `ChartFrame`, `Disclosure` and `ExpandRow` (they animate open with a CSS grid trick, no measuring), `Tabs` (a sliding highlight; arrow keys work), `Menu` (the "⋯" menu, with a switch item). Under "reduce motion" nothing animates.

**How data flows.** Nothing new: this is looks only. Older names (`OUTCOME` in cards.tsx, `TONES` in the coach, `FINDING_BADGE`, the replay chart's `tone`) still exist but are now built from the tones, so both variants are the same class strings.

**Read first.** `ui/theme.css` (top comment), then `ui/kit/index.ts`.

**Change it yourself.** To change the accent colour, edit the `--color-accent-*` values in theme.css. To make dark mode a little lighter, change `--tilt-surface` in the two dark blocks.

## The extension shell and the side panel (ui-v2, item 1)

**What it does.** The popup is now 420 px wide (up to 600 px tall, then it scrolls). Every tab shares one header: the tilted-T logo on the left; on the right a side-panel button, the "⋯" menu (Demo mode and the demo page live here now) and Sign out. The same app also opens in Chrome's **side panel**, full height, so the coach and replays get room.

**How data flows.** `entrypoints/sidepanel/main.tsx` renders the very same `<Popup>` with `place="sidepanel"`. `ui/app/Shell.tsx` draws the header and shares `place` through `PlaceContext` (the Coach tab reads it to size the chat). The side-panel button calls `chrome.sidePanel.open()` for this window and closes the popup; Chrome only allows that straight from a click, so the window id is looked up when the popup opens. The manifest gained the `sidePanel` permission (no install warning).

**Preview without the extension.** `pnpm --filter web preview:ui` opens http://localhost:5199 with the real popup and a fake background (`apps/web/preview/browser-mock.ts`, the demo trader's made-up data). Add `?place=sidepanel&w=360`, `?state=signedout|norules|loading`, or `?dark=1`.

**Read first.** `apps/extension/ui/app/Shell.tsx`.

**Change it yourself.** The popup's size is the `frame` line in `Shell.tsx` (`w-[420px] max-h-[600px]`).

## The Status tab, redesigned (ui-v2, item 2)

**What it does.** Less to read, more at a glance. From the top: a hero ("Protected · 5 rules active" with a shield; with 0 rules the starter pack takes its place), a **Today** strip (trades checked today, and how many were reminded / paused / blocked), the **last action** ("Blocked a stop move on SOL · about 2 days ago"), **Market conditions** as one line ("Extreme fear · BTC volatility high") that opens to SOL / ETH / BTC with the CoinGecko credit, **What it checks**, and a footer with your wallet (tap to copy) and "Synced 10 s ago".

**How data flows.** Two small, read-only additions:
- `GET /v1/record/activity?tz=…` (`apps/server/src/routes/record.ts`) counts rows in the `verdicts` table: today (your time zone), the newest remind/pause/block, and per rule how often it fired in the last 30 days. The counting is a pure function, `summarizeActivity` in `apps/server/src/services/activity.ts`. Nothing is written. Popup → background (`{ type: "record", call: { kind: "activity" } }`) → server. In Demo mode the background answers with made-up numbers (`DEMO_ACTIVITY` in `lib/demo.ts`).
- The market line comes from data the background already has after a sync (the CoinGecko weather per asset and fear & greed). `serverConditions()` in `background.ts` puts it on `Status.conditions`; `lib/conditions.ts` turns it into words.

**Read first.** `apps/extension/entrypoints/popup/StatusTab.tsx`.

**Change it yourself.** The verb on the last-action line is `LAST_VERB` in StatusTab.tsx. The 30-day window is `ACTIVITY_WINDOW_MS` in `services/activity.ts`.

## The Record tab: My rules | My trades (ui-v2, item 3)

**What it does.** Two sub-tabs. **My rules**: a summary line ("6 rules · 2 block · 3 pause · 1 remind"), then one row per rule with a coloured strength pill, a short title ("Cooldown 15 min after a loss") and how often it fired in the last 30 days. Tap a row to see the full sentence and its backtest. **My trades**: one row per closed trade with asset and side, date, the price move in your direction (+ the dollar result), a "severe loss" or "liquidated" badge, and a tiny line (entry → exit solid, the 72 h after you left dotted) with "+x% since you left". Tap a row for the chart; **Watch replay** plays it. In the side panel it plays in place; in the popup it opens the side panel on that trade.

**How data flows.** Three additive, read-only fields from `apps/server/src/routes/record.ts`: each rule row now carries `rule` (your own rule JSON, for the strength and the title), each trade carries `movePct` (entry → exit, in your direction) and, when its price hours are already stored, `spark` (`services/spark.ts`). The spark only reads `priceHours.cached()`, which never calls CoinGecko; opening a replay still fetches missing hours once, as before, so sparklines fill in over time. The short title is code (`lib/rule-title.ts`, one line per fact), never AI. The popup hands a trade to the side panel through `chrome.storage.session` (`openTrade`), and the side panel opens the Record tab on it.

**Read first.** `apps/extension/entrypoints/popup/Record.tsx`, then `ui/record/Sparkline.tsx`.

**Change it yourself.** Rename a title in `TITLE` in `lib/rule-title.ts` (the test lists the demo rules' titles). To widen the sparkline, change `W` in Sparkline.tsx.

## Coach: Ideas, and shorter rule cards (ui-v2, item 4)

**What it does.** The suggestion chips are gone from the chat. A small **Ideas** button beside the input opens four questions (`COACH_IDEAS` in `packages/core/src/coach-types.ts`: "Explain my record", "What should my first rules be?", "Why does Tilt flag my cooldown?", "Show my worst trade"), plus "New here? Starter plan" when it's available. A rule card from the coach is now one sentence, a Remind / Pause / Block picker, and Confirm (Not now beside it). **Details** opens the before/after, the coach's one-line why and the backtest.

**How data flows.** Unchanged: the sentence is still `readback()` from code for the strength you pick, and nothing is saved until Confirm.

**Read first.** `Ideas` and `RuleCard` in `apps/extension/ui/coach/CoachChat.tsx`.

**Change it yourself.** Edit `COACH_IDEAS` to change the four questions (the product name comes from APP_NAME).

## The demo page: a scenario library (ui-v2, item 5)

**What it does.** "Try a trade" is now a library with five shelves: **Revenge & tilt**, **Risk & size**, **Stops**, **Market conditions**, **Exits (always allowed)**. There are 11 real-life scenarios, and each shows its outcome badge before you click. Four are new: *third trade after 2 losses today*, *3x your usual size*, *chase a fast pump*, *open in high volatility and extreme fear*. The page now follows your light/dark setting like the rest of the app (the cards on it stay dark), uses the same tokens with fewer borders, and the coach box starts at half the screen and grows with the conversation.

**How data flows.** Same as before: each scenario builds a REAL Jupiter transaction (from the bundled fixtures, amounts patched) and runs it through the same `decide()` the doorway uses. The new ones change only the made-up account around the trade (`DemoSetup` in `lib/demo-page/scenarios.ts` gained `today`, `previousOpenings`, `sol60mAgo`, `solWeather`), and each has a demo-only rule in `DEMO_SCENARIO_RULES` (`packages/core/demo/rules.ts`), kept apart from the demo trader's six so the demo coach is unchanged.

**Not in yet.** "Cancel your only stop" and "partial close" need transaction fixtures the demo doesn't bundle yet (`packages/core/demo/txs.json` has open, move-stop, set-stop and close).

**Read first.** `SCENARIOS` in `lib/demo-page/scenarios.ts`, then `Library` in `ui/demo/DemoApp.tsx`.

**Change it yourself.** Add a scenario: copy one entry in `SCENARIOS`, give it a `category`, and run `pnpm test`. The demo-page test checks every scenario gives its `expected` badge through the real checker.

## Replay chart polish (ui-v2, item 6)

**What it does.** Labels, price tags and axis text stay 11-12 px whether the chart is in the 420 px popup, a wide side panel or the demo page. Only the plot itself stretches. The fill under the price line is lighter.

**How it works.** The chart used to draw on a fixed 360 × 200 canvas that the browser scaled up, text included. Now it measures its own width (`ResizeObserver`) and uses that as the canvas size, so one SVG unit is one screen pixel. `layout(width)` in `ui/record/ReplayChart.tsx` returns the sizes (height is about 60% of the width, between 220 and 340 px). Label sizes are `FS` (11) and `FS_CHIP` (12).

**Change it yourself.** To make the chart taller, change the `0.6` in `layout()`. For an even lighter fill, lower `stopOpacity={0.1}`.

## UI v2 small fixes (presentation only)

**What changed.** (1) `us_market_open` has `hidden: true` in `packages/core/src/facts/catalog.ts`: still computed and still valid in a saved rule, but not listed under "What it checks" and not offered by the coach. (2) Stored words like `extreme_fear` show as "Extreme fear" (`formatValue` in the catalog, `sentence()` in `lib/conditions.ts`). (3) Status tab: no checks today shows "No trades today"; the "last action" row only exists if Tilt has ever acted. (4) Trade rows show "−0.2% · −$0.01".

**Replay chart.** After the exit, the words follow what the move meant for your POSITION, not the price direction (`exitVerdict`, `sinceLeftText`, `markLabels` in `packages/core/src/engine/trade-replay.ts`): the price went against you = green "your exit avoided it"; it went your way = amber "you'd have gained" (never red). Entry and Exit tags that sit close merge into one ("Entry = Exit 55.28"); the stop always keeps its own tag, even after the exit; the current-price tag is the first to give way. Peak/trough labels are placed by `placeLabel` in `ui/record/ReplayChart.tsx`: on the side away from the line, 6 px clear of it and of each other, with a thin leader line, and a shorter wording when there's no room. A trade that closed today with no later prices says "Closed today · the after-exit view fills in over the next 72 h".

**Read first.** `placeLabel` and `exitVerdict`.

**Change it yourself.** The gap between labels and the line is `LABEL_GAP` (6) in `ReplayChart.tsx`; the room above and below the price range is the `0.2` in `padY`.

## Rules-critical 1: leverage on opens paid in USDC

**What was wrong (15 Dec).** When you open a SOL long paying in USDC, Jupiter sends three instructions: `setTokenLedger`, `instantIncreasePositionPreSwap` (USDC → SOL inside the pool), `instantIncreasePosition`. The custody accounts that say which token you paid are kept in an address lookup table, which the doorway can't read without a network call. So the collateral came out unknown, leverage was unknown, and every leverage rule was skipped without a word. Your real 11.8x open went through a 2x block rule that way.

**How it works now.** `paidValueUsd` in `packages/core/src/adapters/jupiter/markets.ts`. The pre-swap carries `amountIn` (what you paid, in an unknown token) and `minAmountOut` (the least it may give back, in the position's collateral token, which we DO know from the position address). `minAmountOut × price` is a floor on what you paid. We value `amountIn` as each pool token in turn: the right one lands just above the floor (within 20% slippage), the wrong ones miss by 100x or more (different decimals or price). If all the tokens that fit agree on the dollar value (USDC, USDT and JUPUSD always do), that's the collateral; otherwise it stays unknown. Prices come from the synced context: by symbol, else by mint from CoinGecko onchain (`tokenPrices` in `/v1/context`, only fetched for pool tokens with no symbol price).

**Read first.** `packages/core/test/preswap.test.ts` (your two real trades from 15 Dec), then the `instantIncreasePosition` case in `normalize.ts`.

**Change it yourself.** `PRE_SWAP_MAX_SLIPPAGE` (0.2) is how far below the paid value the minimum output may sit before a token stops counting as a fit.

## Rules-critical 2: never silent

**What it does.** If Tilt lets a trade through without checking it against every rule that applies, jup.ag now says so in a small note, e.g. *"Tilt couldn't check this trade against 1 of your rules (leverage after this trade unknown), so it was let through."* Before, that happened silently. Four cases: not connected, rules not loaded yet, a transaction we couldn't decode, and a rule skipped because a fact was unknown. A pause or block already stops the trade, so it gets no extra note. With a reminder, the note sits under the reminder.

**How data flows.** The background now tells the doorway its `state` (`ok`, `signed-out` or `syncing`) instead of the old demo flag. `uncheckedNote(decision, context)` in `apps/extension/lib/unchecked.ts` picks the line. The doorway shows it, logs it, and adds the skipped rules to the verdict it reports. The server stores them in the new `verdicts.skipped` column (migration `0007_verdict_skipped.sql`: run `pnpm migrate` before deploying the server).

**Also fixed.** Reconnecting the same wallet used to empty the queue of verdicts not yet sent, which is probably why the 15 Dec trades left no record. Now the queue is kept (with `queueWallet`) and is only dropped when a different wallet connects.

**Read first.** `apps/extension/test/rules-critical.test.ts`: your real 11.8x open against a 2x block rule, a 3x remind rule, and each "never silent" case.

**Change it yourself.** The wording of each note is in `uncheckedNote`.

## Rules-critical 3: strength from your words

**What it does.** When you ask the coach for a rule, the card now opens on the strength your words ask for: "never let me", "block me", "don't allow", "stop me", "prohibits" give **Block**; "slow me down" or "make me think" give **Pause**; "remind me" gives **Remind**. Anything else opens on Remind. The card shows "Strength: Block · set from your words 'never let me'" above Confirm, you can still change it, and Confirm saves exactly what is selected. The policy still caps it: market facts (volatility, mood, chase score) stop at Pause. This replaces the 15 Dec "never pre-select pause or block" policy (owner's decision, 16 Dec).

**How data flows.** CODE reads your words, not the AI: `intentStrength(text)` in `apps/server/src/coach/policy.ts` finds the first clear phrase. `buildCard(..., intent)` in `proposals.ts` picks the strongest allowed option up to it (`pickOption`), and the card carries `intent` so the popup can say why.

**Read first.** `apps/server/test/intent.test.ts` (your own 15 Dec sentences are in it).

**Change it yourself.** Add a phrase to the `INTENT` list in `policy.ts` and a line to the test.

## Rules-critical 4: Disable and Delete in My rules

**What it does.** Record → My rules lists every rule, including the ones you turned off ("Off", crossed out). Open a rule to see **Disable** (or **Turn back on**) and **Delete**. Disable and Delete open a small confirm step that needs a reason of at least 10 characters. Turning a rule off is the loosening the coach watches for, so it's logged in your own words. Delete is for good. The change log keeps the old rule and your reason, because `rule_changes` no longer has a foreign key to `rules` (migration `0008`). After any change the extension syncs at once, so jup.ag follows on your next trade.

**How data flows.** Popup `RuleActions` (`entrypoints/popup/Record.tsx`) → background `record` call `rule-disable` / `rule-enable` / `rule-delete` → server `POST /v1/rules/:id/disable`, `POST /v1/rules/:id/enable`, `DELETE /v1/rules/:id` (`apps/server/src/routes/rules.ts`). `deleteRule()` is shared with the coach (module 5).

**Read first.** The "turn back on, and delete" tests in `apps/server/test/rules.test.ts`.

**Change it yourself.** The reason length is `LOOSEN_REASON_CHARS` on the server and `RULE_REASON_CHARS` in the popup; change both together.

## Rules-critical 5: the coach removes and replaces rules

**What it does.** Say "remove the 3x leverage rule" and the coach shows a card: **Delete: Stop me if my leverage after the trade is above 3x…?** with **Confirm delete**. If two rules could match ("turn off my leverage rule" when you have 2x and 3x), it shows them as numbered cards and asks which. "Replace 3x with 2x" gives ONE card with the old rule crossed out → the new one. If you ask for a rule that overlaps one you already have, the coach says so: when the new rule is stricter than exactly one old rule, the card simply becomes a replace card; otherwise the card lists the overlaps and the coach offers to delete them. Nothing changes until you tap Confirm. A delete is logged with your own words from the chat.

**How data flows.** The AI only names the fact and the number (`propose_delete {fact, value}`). CODE finds the rules: `buildDeleteCards` and `overlapping` in `apps/server/src/coach/proposals.ts`. Confirm goes through the same `confirmStored` as every card; a delete card calls `deleteRule` (module 4).

**Read first.** `apps/server/test/coach-delete.test.ts`.

**Change it yourself.** What counts as an overlap is in `overlapping()`: same fact, at least one shared action, and shared markets.

## Rules-critical 6: no Demo mode in the extension

**What changed.** The extension has no Demo mode switch, no made-up account or rules, and no built-in `demo.html`. On jup.ag it only ever checks your REAL rules. "Try the demo" and the ⋯ menu's "Open the demo" open the website's `/demo/` (`DEMO_URL` in `entrypoints/popup/Popup.tsx`). The demo page's code (`ui/demo`, `lib/demo-page`) stays: the website builds it.

**Why.** A Demo switch left on would quietly swap your rules for made-up ones. That wasn't the cause on 15 Dec, but it's the same kind of risk: rules you saved that jup.ag doesn't use.

**How.** `background.ts` lost every `demoMode` branch. On start it removes the old `demoMode` key and its caches, so an old switch can't come back. The tests' made-up trader moved to `test/helpers/context.ts`.

**Read first.** The "Demo mode is gone" tests in `test/background-sync.test.ts`.

## Rules-critical 7: "What it checks" honesty audit

**What it is.** The Status tab lists 20 facts. `packages/core/test/what-it-checks.test.ts` runs real Jupiter transactions (a USDC-paid open, the same open with a stop, an add, a stop move) through `computeFacts` with the inputs `/v1/context` sends, and fails if any listed fact is never computed. All 20 are computed, so none was removed. Most are "sometimes unknown", for the reasons below, and the jup.ag note (module 2) now says when that happens.

| Fact | Computed at the click? |
|---|---|
| action, side, trade size | Yes, always (from the transaction) |
| market (asset) | Yes for SOL/ETH/BTC; unknown for a market not in `markets.ts` |
| leverage after this trade | Sometimes unknown: needs positions synced (open vs add) and a price for the collateral; an add needs the position's collateral. USDC-paid opens fixed 16 Dec |
| stop (has_stop) | Sometimes: needs positions synced. A stop set in a LATER request (Jupiter's usual TP/SL step) isn't seen at the open |
| no stop at open | Opens only; same limit as above (a stop added right after still counts as "no stop at open") |
| stop moved | Move-stop only; needs the old stop from synced positions |
| stop widened under water | Move-stop only; needs the position and live price |
| adding to a loser | Adds only; needs the position and live price |
| risk % | Only when there's a stop; needs the account value |
| capital committed % | Only without a stop; needs collateral and the account value |
| size vs my usual | Opens only; needs at least 5 earlier openings in the record |
| time since last losing close | Unknown until the record has a losing close |
| chase score | Opens/adds; needs the price ~60 min ago (±3 min) and the hour's volatility (sigma) |
| daily trading damage | Needs today's first account value and today's closed trades |
| volatility, trend, mood | Needs the hourly weather row (warm-up hours give no value) |
| trending | Needs the CoinGecko trending list in the last snapshot |

**Change it yourself.** To hide a fact from the list, add `hidden: true` to it in `catalog.ts`; the test follows automatically.

## Cards v3: toast for reminders, centred modal for Paused / Blocked

**What it does.** A reminder is now a small toast in the top-right corner (Tilt mark, short heading,
"This trade: 4x", × button, gone after about 6 s); the trade carries on. Paused and Blocked are a centred card over a
soft dim: big heading, ONE fact ("Leverage 4x · your limit 2x") with a thin bar of value against limit, an optional
record line, and a closed "Details". If several rules fired, only the strictest leads and "+N more rules" opens the
rest in Details. Escape cancels; "Don't trade" / "OK" has the focus. Presentation only: the checker is untouched.

**How data flows.** `decide.ts` keeps the facts it already computed on each result (`ActionResult.facts`) →
`firedViews` in `lib/fired.ts` pairs the fact's value with the limit from the rule's own condition and builds the
heading, fact line and bar (no number or no limit = no bar) → `splitStrictest` in `lib/strictest.ts` picks the lead
rule (block > pause > remind, then the biggest overshoot) → `ui/cards.tsx` draws a toast or a modal by strength.
CoinGecko is credited only when a rule uses a "Market" fact, chase score or trending.
The refresh toast: the bridge (`bridge.content.ts`) notices `chrome.runtime.id` has gone after an extension reload
(`lib/stale.ts`) and tells the doorway, which shows "Tilt was updated. Refresh this page." for about 10 s.

**Read first:** `apps/extension/ui/cards.tsx`, then `lib/fired.ts`.

**Change it yourself.** The toast's time on screen is `TOAST_MS` in `lib/config.ts`; the Paused sub-line "Take a breath." is in `Modal` in `cards.tsx`.

## Rules-smart 1: "for this trade" vs "after this add"

**What it does.** Leverage, risk and capital committed are measured on the POSITION as it will be after the
action. For an open that is just the trade; for an add it is the whole position. The words now say which:
"Leverage for this trade: 6x" on an open, "Position leverage after this add: 6x" on an add, "...after this change"
on a stop or target change. Rule sentences follow the actions the rule watches ("my leverage for the trade",
"my position leverage after the add", or both). The checker's decisions are unchanged: only words.

**How data flows.** Facts marked `position: true` in `catalog.ts` → `factLabel(fact, action)` words the checker's
reason line (`check.ts`), the card heading and fact line (`lib/fired.ts`) and the "couldn't check" note
(`lib/unchecked.ts`) → `factSubject(fact, rule.when)` words the rule sentence (`readback.ts`), which the coach cards
and My rules already use.

**Read first:** `factLabel` and `factSubject` at the bottom of `packages/core/src/facts/catalog.ts`.

**Change it yourself.** To word another fact per action, add `position: true` to it in `catalog.ts`.

## Rules-smart 2: redundant rules and ladders

**What it does.** A rule is redundant when another rule fires wherever it does and is at least as strong
(remind < pause < block). Example: block above 5x + remind above 6x: the remind never changes anything, because
above 6x you're blocked anyway. Remind above 5x + block above 6x is different: a **ladder** (warned between 5x and
6x, blocked above). My rules now numbers active rules (#1, #2...), puts a "covered by #N" pill on redundant ones and
shows one ladder line per group ("Leverage: 5–6x remind · above 6x block"). The coach, proposing a rule that's
already covered, says "Already covered by #N" and puts **Skip** first (Confirm still works); a new rule that makes an
old one redundant becomes a replace card. A redundant rule still runs in the checker: no decision changes.

**How data flows.** `packages/core/src/rules/redundant.ts` (`redundantRules`, `ladders`, `coveringRule`,
`rulesMadeRedundant`) reuses `firesWherever` from `compare.ts` (the same proof the "tighten" button uses) →
the server's `coach/proposals.ts` puts `coveredBy` on the card (per strength, numbered like My rules: active rules,
oldest first) → `CoachChat.tsx` shows it. My rules: `lib/rule-list.ts` → `popup/Record.tsx`.

**Read first:** `packages/core/src/rules/redundant.ts` and its tests (`packages/core/test/redundant.test.ts`).

**Change it yourself.** The ladder wording ("above", "from", "below") is in `ladders()` in `redundant.ts`.

## Rules-smart 3: a real reason, and 10 seconds

**What it does.** On the Paused card, "Proceed with this trade" now needs three things: 120 characters (as before),
a reason that passes three simple checks, and 10 seconds on the card. The checks are not AI:
at least 6 different words; no 5 of the same character in a row ("aaaaa", "!!!!!"); not the same as one of your
last 3 reasons (case and spacing ignored). If a check fails, a calm hint replaces the character count. The button
shows its countdown: "Proceed with this trade (7 s)".

**How data flows.** `lib/reason-quality.ts` (`reasonIssue`, `rememberReason`) → `Paused` in `ui/cards.tsx`
checks the reason once it's long enough and runs the countdown. Recent reasons: the doorway reports "proceeded" +
reason → the background keeps the last 3 in `chrome.storage.local` (`recentReasons`, this computer only) → they
ride along in `DoorwayContext.recentReasons` to every jup.ag tab.

**Read first:** `apps/extension/lib/reason-quality.ts`, then `Paused` in `apps/extension/ui/cards.tsx`.

**Change it yourself.** The wait is `PROCEED_WAIT_SECONDS` in `cards.tsx`; the word count, run length and how many
recent reasons count are the three constants at the top of `reason-quality.ts`; the hints are `REASON_HINT`.

## Card details: two sentences per rule

**What it does.** Under "Details" (and "+N more rules") a card now shows, for each rule that fired, exactly two
sentences: what you asked for, then what this trade does. "You asked Tilt to pause trades above 5x leverage. This one
is 6x." The old readback line, your quoted words and the "Now: …" line are gone from cards; your own words appear
only in My rules → tap a rule → "Why I set this". Rule sentences everywhere are shorter too: "leverage is above 5x ·
opens and adds" (same for risk and capital committed). Presentation only: the checker's decisions are untouched.

**How data flows.** `computeFacts` also returns a small `display` object (position move since entry, old and new stop)
that nothing decides from → `decide.ts` keeps it on each `ActionResult` → `firedViews` in `lib/fired.ts` calls
`detailSentences(rule, values, display)` → `RuleList` in `ui/cards.tsx` prints it. If a number a template needs is
missing, it prints the plain short readback of the rule instead, never a guess.

**Read first:** `packages/core/src/facts/details.ts` (one template per fact, all in one table).

**Change it yourself.** Reword one fact's sentences in its `TEMPLATES` entry (e.g. `day_loss_pct`); the test for it is
in `packages/core/test/details.test.ts`. The short rule form is `scopeWords` in `facts/catalog.ts`.

## Polish: starter rules in the chat, plain suggestion cards

**What it does.** "What should my first rules be?" now answers inside the coach chat with the 5 starter rules as
cards (change a strength, remove any, then "Add these N rules"; nothing is saved before that). Saved starter rules
carry `starter: true`, so My rules can offer "Remove all starter rules" (one confirm; deletes only tagged rules, each
logged with the reason "Removed all starter rules"). With 0 rules and no coach messages ever, the question is a chip
above the input; otherwise it lives only in the Ideas menu, whose first item is "Suggest ideas based on my track
record" (with no trade history the coach says so and points to the starter rules). Suggestion cards show one plain
sentence per fact (no "Show example" button), and the "3× · 30 d" label has a hover tooltip.

**How data flows.** Chip/Ideas → `CoachChat.ask` → `GET /v1/coach/starter-pack` (starter rules the trader isn't
already covered for) → cards under the reply → `POST /v1/coach/starter-pack` saves them through the normal confirm
path with the tag. Status tab's "Set up your first rules" opens the Coach tab with `autoAsk` set to the same question.

**Read first:** `apps/extension/ui/coach/CoachChat.tsx` (search `firstRun`), then `apps/server/src/coach/starter-pack.ts`.

**Change it yourself.** The suggestion sentences are `PLAIN_REASON` in `apps/server/src/coach/blocks.ts`; the starter
rules are the `STARTER_PACK` list in `starter-pack.ts`.

## Coach: make a rule stricter, in place

**What it does.** "Make my 5x rule a block" shows a card "Remind → Block" with Confirm / Cancel. Confirm raises the same rule's
strength; nothing else changes. Several possible rules = small options, you pick one, then its Confirm card shows. No
matching rule, or a request to loosen or turn one off, gets one fixed sentence and no card.

**How data flows.** AI calls `propose_tighten(fact, value?, to)` → `buildTightenCards` (proposals.ts) finds the rules and
only builds a card where `to` is stronger → Confirm → `confirmStored` → `tightenStrength` (routes/rules.ts) re-checks
against the rule in the database (409 if not stronger) and logs "Tightened by coach: remind → block".

**Read first:** `apps/server/src/coach/proposals.ts` (`buildTightenCards`).

**Change it yourself.** The fixed sentences are `FIXED_TIGHTEN` in `coach/coach.ts`.
