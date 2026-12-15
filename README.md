# Tilt

**A circuit breaker for your own worst trading habits, on Jupiter Perps.**

Tilt is a Chrome extension that reads a Jupiter Perps trade at the moment you click, *before your wallet signs it*, and checks it against rules you set yourself, your own trading record and live market conditions from CoinGecko. If the trade breaks a rule, Tilt reminds you, pauses you or blocks it. It never holds keys, never builds or changes a transaction and never stops you from closing a position.

- **Try demo version in your browser (no wallet, no install):** https://tiltserver-production.up.railway.app/demo/
- **Demo video (under 3 min):** https://www.loom.com/share/3a24fd40d2b2406a836466c91749eda3)
- **Track:** Long Tail: Trading & Financial Markets with CoinGecko Data (Superteam Earn)

<!-- SCREENSHOT 1: the Pause or Block card over jup.ag (the hero shot).
     Save as docs/screenshots/1-block-card.png -->
![Tilt blocking a 6x open on jup.ag](docs/screenshots/1-block-card.png)

---

## Why I built this

I trade perps. Most of my worst losses didn't come from a bad read of the market. They came from the trade *after* a loss: opening again within minutes, sizing up to win it back, moving a stop because I didn't want to take the hit. I knew the rules I should follow. I broke them anyway, because in the moment nothing stood between the impulse and the Confirm button.

Every journal and analytics tool I tried works *after* the damage is done. Tilt sits in the one place where it can still help: between the click and the signature.

## What it does

1. **Checks every trade at the click.** On jup.ag, Tilt decodes the Jupiter Perps transaction before Phantom opens: market, side, size, leverage, collateral, whether it's an open, an add, a reduction or a close, and whether a stop is attached.
2. **Applies your rules at three strengths.**
   - **Remind:** a small note at the top right that disappears after 6 seconds. The trade goes through.
   - **Pause:** the trade is rejected. To go ahead you write a short reason (filler is rejected) and wait out a 10-second countdown. That unlocks *that exact trade* for 60 seconds.
   - **Block:** the trade doesn't go through. Blocks only ever apply to your own actions, never to market conditions.
3. **Explains itself in one line.** For example, "Leverage for this trade: 6x · your limit 5x", with a bar showing value against limit. "Details" opens two plain sentences written by code, not by an AI.
4. **Learns from your record.** Tilt rebuilds your Jupiter Perps history from the chain and tests whether specific habits are actually linked to your severe losses. It only calls something a pattern after it passes several statistical checks.
5. **Has a coach you can talk to.** Ask "What does my record say?" or "Never let me go above 5x" and the coach answers from your real data and turns what you say into a rule card. Nothing is saved until you press Confirm.

<!-- SCREENSHOT 2: the coach with a rule card (ideally the REDUNDANT card or the Remind → Block tighten card).
     Save as docs/screenshots/2-coach.png -->
![The coach proposing a rule](docs/screenshots/2-coach.png)

---

## Try it

### Option A: the web demo (10 seconds, recommended for judging)

Open **https://tiltserver-production.up.railway.app/demo/**

It runs the same engine as the extension against a made-up trader: 234 SOL perps trades with one planted habit (opening a new trade within 15 minutes of a loss). You can:

- read that trader's record and the pattern Tilt found
- play scenarios from the library (oversized add, widening a losing stop, revenge trade, closing a position, and more) and see which card each one triggers
- replay past trades on a chart, including what the price did in the 72 hours after the exit
- talk to the coach (rate-limited, runs on the real model)
- switch to the new-trader view to see what someone with no history gets

The demo trader is clearly labelled as made up. Real wallets aren't shown publicly.

### Option B: install the extension

1. Download `tilt-extension.zip` from the [latest release](../../releases) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.
4. Pin Tilt, open it, and connect your Phantom wallet.
5. Go to https://jup.ag/perps. With no rules yet, the Status tab offers **Set up your first rules**, which opens the coach with five suggested starter rules. Add them, or write your own.

Tilt works on SOL, ETH and BTC perps on Jupiter. With rules in place, try opening a trade that breaks one. You don't need to sign anything to see the card.

### Option C: run it yourself

Requirements: Node 24, pnpm 12, a Postgres database (I use Neon), and API keys for CoinGecko, Helius and Anthropic.

```bash
git clone https://github.com/harsha-3103/tilt.git
cd tilt
pnpm install
cp .env.example .env        # fill in your own keys. Never commit this file.
pnpm migrate                # creates the database tables
pnpm --filter @tilt/server dev
pnpm --filter @tilt/extension build   # or: pnpm --filter @tilt/extension zip
```

Then load `apps/extension/.output/chrome-mv3` with **Load unpacked**, as in Option B. Set `TILT_SERVER_URL` in `.env` to point the extension at your local server.

Run the tests with `pnpm test` (812 tests at submission).

---

## How CoinGecko API is used

CoinGecko is what lets Tilt judge the *market* a trade is placed into, not just the trade itself. Without it, Tilt could only check your own numbers.

| What Tilt needs | What it gets from CoinGecko | Where you see it |
|---|---|---|
| **Market weather** for SOL, ETH and BTC | Price history, used to compute volatility (an exponentially weighted measure, ranked against the asset's own history) and trend | Status tab → Market conditions; the /demo weather strip; cards whose rule depends on the market |
| **Chase detection**: "am I buying after a big move?" | Recent price path before the click, turned into a z-score of the move | The "chasing a jump" rule and its card |
| **Prices for any collateral token** | On-chain token price by Solana mint address | Correct sizing and leverage when a trade is paid in USDC or another token and swapped in the same transaction |
| **Replays** | Price history around each past trade, including 72 hours after the exit | Record → My trades, and the /demo replays ("since you left") |
| **Backtests** | Historical prices, to see what a rule *would have done* on your past trades | Record → rule backtest |

Endpoint-level detail is in [`docs/COINGECKO.md`](docs/COINGECKO.md). Data is fetched by the server with the Analyst plan and cached, so the extension never holds a CoinGecko key.

Wherever CoinGecko data appears, the screen says **Powered by CoinGecko API**, linked to coingecko.com.

<!-- SCREENSHOT 3: Status tab with Market conditions expanded (SOL/ETH/BTC, coloured, "Powered by CoinGecko API").
     Save as docs/screenshots/3-market-weather.png -->
![Market conditions from CoinGecko](docs/screenshots/3-market-weather.png)

## How Solana is used

Tilt is built around a Solana program, not a generic price feed.

- **Reading the trade before it's signed.** On jup.ag, Tilt hooks the wallet's sign call and decodes the transaction with the Jupiter Perps IDL (program `PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu`). It reads the instructions (open, add, reduce, close, stop orders, pre-swap opens paid in another token) and the accounts they touch. That's how a 6x open is recognised as 6x even when it's paid in USDC and swapped to SOL in the same transaction.
- **Your record comes from the chain.** Tilt pulls your Jupiter Perps history from Solana via Helius and rebuilds every position as an episode: opens, adds, reductions, closes, liquidations, fees, profit and loss. On 599 of my own real trades, the rebuilt P&L matches the wallet to **$0.00**.
- **Phantom is the identity.** You connect your Solana wallet; your rules and record are tied to it. Tilt never asks for a private key or a seed phrase.
- **Tilt never touches the transaction.** If a trade passes, the original, unmodified transaction goes to Phantom. If it doesn't, Tilt rejects the sign request and Jupiter shows "request rejected". Tilt never builds, signs or sends anything itself.

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    J[jup.ag] -->|sign request| D[Doorway<br/>content script]
    D -->|decode + facts + checker| C[Card: remind / pause / block]
    D -->|pass: original tx| P[Phantom]
    X[Popup + side panel<br/>Status · Coach · Record]
  end
  subgraph Server [Server on Railway]
    A[Hono API] --> DB[(Postgres on Neon)]
    A --> CG[CoinGecko API]
    A --> H[Helius / Solana]
    A --> AI[Claude API: coach]
  end
  X <--> A
  D <-->|context sync| A
```

The repo is a pnpm monorepo:

| Path | What it is |
|---|---|
| `apps/extension` | Chrome MV3 extension (WXT, React, Tailwind). The "doorway" runs in the jup.ag page, intercepts the sign call and shows cards. The popup and side panel have three tabs: Status, Coach, Record. |
| `apps/server` | Hono on Node, deployed on Railway with Docker. It owns all keys, syncs on-chain history, computes market weather, runs the coach and serves `/demo`. Migrations run on deploy. |
| `apps/web` | The `/demo` site. It uses the same UI kit and the same engine as the extension. |
| `packages/core` | The shared engine: Jupiter adapter (decode + normalise), facts, the rule checker, the record tests, replays, backtests and the fixed card wording. Pure TypeScript, heavily tested. |
| `math-lab` | Simulations and real-data checks behind the claims in this README (false-alarm rate, power, P&L reconciliation). |

**Two design decisions matter most:**

1. **The decision at the click is made locally, by code.** The extension syncs your rules, weather and record facts from the server every minute (and right after a trade). When you click, the decision takes milliseconds and doesn't depend on the network or on an AI. If something can't be checked, Tilt **fails open**: the trade goes through and the card says what couldn't be checked. It never stays silent.
2. **The AI chooses; the code renders.** The coach (Claude) decides *what* to show: a snapshot, findings, a proposed rule, a replay. But every number it writes is checked against your real data before it's shown, rule text is written by code from a fixed template, and saving always requires your Confirm. The AI can't save a rule, can't loosen one and can't invent a statistic.

---

## The math

Tilt works in three layers. Each answers a different question, and they are kept separate on purpose.

### Layer 1: Market weather ("what is the market doing right now?")

- **Volatility:** an exponentially weighted moving estimate (EWMA) of recent returns, ranked as a percentile against the asset's own history. A state only changes after crossing a threshold *and* holding for 6 hours (hysteresis), so the label doesn't flicker between "high" and "normal".
- **Trend:** a z-score of the recent move, labelled trending up, trending down or ranging.
- **Mood:** market-wide fear and greed.
- **Crowding:** shown for information only. It never pauses or blocks anything.

Market facts can **remind or pause at most**. Tilt will never *block* you because of the market, only because of your own actions.

### Layer 2: Facts at the click ("what is this trade?")

Computed from the decoded transaction and your synced context: leverage (for adds, the *position's* leverage after the add), risk as a share of capital, size compared with your usual size, minutes since your last loss, a chase z-score, whether a stop is attached, whether you're adding to a loser, and today's losses. Twenty checks in six groups. If a fact can't be known (for example, a stop sent as a separate transaction), any rule that needs it is **skipped with a visible note**, never silently.

### Layer 3: Your record ("does this habit actually hurt *you*?")

This is the part I'm most careful about, because it's the easiest to get wrong. Calling an ordinary losing streak a "pattern" would be worse than saying nothing.

- **Episodes:** every position is rebuilt from the chain. A **severe loss** means losing at least 50% of the collateral, or being liquidated.
- **Eight habit tests.** Each compares how often trades *with* a habit ended in a severe loss against trades *without* it. For example: trades opened within 15 minutes of a loss.
- **Shrinkage:** rates from small groups are pulled toward your overall rate, so 3 losses out of 4 trades isn't treated as a law.
- **Permutation test, stratified by week:** the habit labels are shuffled *within each week* thousands of times. That asks whether the habit matters beyond "some weeks were just bad".
- **Benjamini–Hochberg at q = 0.10** across all tests, so running eight tests doesn't produce false findings by chance.
- **Stability:** the effect must show up in *both halves* of your history, not just one lucky stretch.

Each test ends with one honest label: **not enough data**, **early sign**, **pattern**, **no link**, or **observation only** (for two tests where the data can't support a causal claim).

**How I checked the engine:**

| Check | Result |
|---|---|
| Simulated traders with *no* bad habit | A false pattern ~5% of the time |
| Simulated traders *with* a real habit, 300 trades | Found 68% of the time |
| Same, 100 trades | Found 9% of the time. Small histories rarely prove anything, and Tilt says so. |
| 599 of my own real trades | P&L reconciles to **$0.00** |
| Three real public wallets (373, 138, 82 trades) | No pattern found. Their losses came from clustered liquidations, not a repeatable habit. Tilt correctly refused to invent one. |

The demo trader's planted habit shows up clearly: **13 of 17** trades opened within 15 minutes of a loss ended in a severe loss, against **25 of 217** otherwise.

---

## Safety promises

These are enforced in code and covered by tests. The full list of 21 is in [`docs/`](docs/) and the test suite.

- No private keys, ever. Tilt never builds, signs, sends or modifies a transaction, and never moves funds.
- **Exits are never stopped.** Closing, reducing and tightening a stop always go through. Cancelling an order or a mixed close-and-open trade gets a reminder at most.
- **Fail open, visibly.** If Tilt can't check something, the trade goes through and the card says what wasn't checked.
- **Market conditions can only remind or pause.** Only your own actions can be blocked.
- **A pause is real friction, not a speed bump:** a written reason (filler, repeated text and copy-pasted old reasons are rejected) plus a 10-second countdown. That unlocks only that exact trade, within 2%, for 60 seconds.
- **The coach can tighten a rule in place after you confirm. It can never loosen one.** Loosening or deleting a rule is done by you, in My rules, with a written reason, and is kept in the rule's history. The server rejects any coach change that isn't stricter.
- **Smart rules:** a new rule that another rule already covers is marked **Redundant** before you save it, with the reason. Rules that form a ladder (remind at 5x, block above 6x) are kept and shown together.
- Only the strictest rule shows on a card ("+2 more"), so a card never turns into a wall of text.

<!-- SCREENSHOT 4: /demo: the record page with the pattern, or a replay chart with "since you left".
     Save as docs/screenshots/4-demo-record.png -->
![The /demo record and a trade replay](docs/screenshots/4-demo-record.png)

---

## Honest limits

- **It needs history to say anything about you.** With fewer than a few hundred trades, most tests will honestly say "not enough data". Rules and market weather work from day one; personal patterns take time.
- **SOL, ETH and BTC perps on Jupiter only** for now. 
- **A stop sent as a separate transaction isn't visible at the click.** Rules about stops treat it as unknown and say so.
- **Chase history is SOL-only** in this version.
- **The math is version one.** Outcomes are binary (severe loss or not); it doesn't yet weigh *how much* a habit costs in dollars.
- **Chrome desktop only.** No mobile yet.
- **It hasn't had an external security audit.** The design keeps the attack surface small (no keys, no transaction building), but an audit is the first thing prize money would fund.
- Tested with Phantom. Other Solana wallets (Solflare, Backpack) may work but haven't been tested yet.
- When a new rule overlaps an existing one, the coach currently replaces it instead of building a ladder, and refuses if that would weaken the existing rule. Proposing ladders from chat is next.
- The record tests can't control for everything. Each test looks at one habit at a time. Tilt can't see money held outside this wallet, what share of your total portfolio a trade really risks, other positions elsewhere, or news and personal circumstances. A pattern means "this habit and your severe losses tend to go together", not "this habit caused them".

## Roadmap

- **Security audit** before any wider release.
- **More markets:** Jupiter's newer markets, including tokenized stocks, then other Solana perps venues, and more of CoinGecko's long-tail data as coverage grows. Venues plug in as adapters: `packages/core/src/adapters/jupiter` decodes and normalises Jupiter's transactions into venue-neutral facts, and the rules, record tests, coach and cards don't know which venue a trade came from. Adding a venue means a new adapter (decode, normalise, test fixtures) and a page hook for that site, not a rewrite.
- **Math v2:** continuous outcomes (how much a habit costs, not just whether it's linked to severe losses), a Bayesian "how sure are we" in place of yes/no labels, and a dollar cost per habit.
- **Your plan, per trade:** record a target and hold time when you open, and show them on the replay.
- **Replays where they matter:** "last time you did this" on the card itself, and a replay after every close.
- **Market alerts** when conditions turn extreme (depth, volatility), not just at the click.
- **Voice input** for the coach.
- **Mobile:** a Solana Seeker app.

---

## Privacy

- The server stores your wallet address, your rules and their history, Tilt's verdicts, and the trade history it rebuilds from public on-chain data.
- Coach messages, plus a summary of your record, are sent to Anthropic's API to generate replies. No keys or seed phrases exist anywhere to send.
- All API keys live only on the server (Railway variables). The extension contains none. `.env` is git-ignored and was never committed; `.env.example` lists the variable names with empty values.
- `math-lab/test/fixtures/owner-history.json` contains my own wallet's public on-chain trades. It's there so the $0.00 reconciliation can be re-run by anyone.

## Built during the hackathon

Everything in this repo was built between 1 and 15 December 2026 for the Long Tail hackathon.

---

Market data **powered by [CoinGecko API](https://www.coingecko.com/?utm_source=tilt&utm_medium=referral)**. Not financial advice: Tilt doesn't tell you what to trade, only holds you to the rules you set.
