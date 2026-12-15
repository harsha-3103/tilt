# Tilt

Tilt is a Chrome extension that checks your Jupiter Perps trade the moment you click, before your wallet signs.
It compares the trade with rules you set in advance and with your own trading record, then reminds you, makes you pause, or stops the trade.

## Try it in 10 seconds

**https://tiltserver-production.up.railway.app/demo/**

No install, no wallet, nothing signed. It runs the real checker on made-up trades and a made-up trader.

## Install the extension

**From the zip** (download: _[link to be added]_):

1. Unzip `tilt-extension.zip` into a folder (it contains `manifest.json` directly).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder, the one holding `manifest.json`.
4. Open jup.ag and trade as usual.

**Or build it yourself** (needs Node 24 and pnpm 12; run from the repo root):

1. `pnpm install`
2. `pnpm --filter @tilt/extension build`
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Click **Load unpacked** and choose `apps/extension/.output/chrome-mv3`.
5. Open jup.ag and trade as usual. Tilt works in the background; its popup opens from the toolbar.

## How it works

1. **Market weather.** Prices, volatility, trend, Fear & Greed mood, trending coins and derivatives crowding come from CoinGecko, refreshed by our server.
2. **Your live trade facts.** At the click, Tilt reads the transaction Jupiter is about to send (market, side, size, leverage, stop) and works out facts such as risk and whether it has a stop.
3. **Your record.** Tilt reads your past Jupiter Perps history and tests it for patterns of your own, such as opening soon after a loss. Each finding shows its counts and ends with "An observation from your history, not proof."
4. **Your rules.** Each rule is plain data: WHEN a market or trade condition holds, THEN do one of three things:
   - **Remind:** a note, and the trade goes through.
   - **Pause:** the trade is stopped once, you write a reason, and you click again.
   - **Block:** the trade is stopped.

Rules are data (JSON checked against a schema), checked by ordinary code. An AI never writes the code that decides.

## AI coach

_[section to be written]_

## Safety promises

- Tilt never holds your keys.
- It never builds or changes a transaction.
- It never moves funds.
- Closing a position, reducing it, or tightening a stop is never paused or blocked.
- The coach can tighten a rule in place after you confirm. It can never loosen or disable one.
- A transaction Tilt can't read is let through, with a note that it couldn't read it.
- A green check releases your request straight away. A pause or block rejects it immediately and shows why; it is never held waiting for you to decide.
- Privacy: a card can show counts from your record (for example "13 of 17 had a severe loss"), so the jup.ag page can see those counts, but never your wallet address. All of it comes from public on-chain data.

## Honest limits

- Jupiter Perps SOL, ETH and BTC markets only, today.
- A stop sent as a separate request from the open isn't seen at the click.
- Two record tests, "no stop at open" and "loss streak today", are observation only. They can't be fairly tested on history, so they are never shown as an early sign or a pattern.
- Your record needs enough trades. Under 5 trades in a group, Tilt says it is not enough to say anything yet.

## Roadmap

- Jupiter's new markets, including tokenized stocks such as SPCX and SKHYNIX.
- More venues.
- A mobile companion.

## CoinGecko usage

Powered by CoinGecko API

Pro API, called from our server only (your browser never sees the key). Endpoints in use:

| Endpoint | Used for |
|---|---|
| `/simple/price` | live SOL, ETH and BTC prices |
| `/coins/{id}/market_chart` (`days=1`) | last 24 h of prices |
| `/coins/{id}/market_chart/range` | hourly prices for volatility and trend |
| `/derivatives/underlyings` | funding rate and open interest (crowding) |
| `/search/trending` | trending coins |
| `/global/fear_and_greed_chart` (`days=1` and `days=max`) | market mood, now and over history |
| `/onchain/networks/solana/pools/{pool}/ohlcv/minute` | one-minute SOL candles, to price past trades for your record |
| `/onchain/wallets/{wallet}/balances` | wallet token value, part of your account value (risk as a % of account) |

CoinGecko data is shown with attribution and never used to train models.

## Demo video

_[link to be added]_
