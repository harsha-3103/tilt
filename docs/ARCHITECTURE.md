# Tilt architecture (v1)

## One paragraph
The extension sits between jup.ag and the wallet. When jup.ag asks Phantom to sign a Jupiter Perps
transaction, the doorway decodes it into a standard Action, computes facts, and checks the trader's rules
using data mirrored into the page (rules, positions, CoinGecko market snapshot). Green = signing continues
in milliseconds. A broken rule = the request is rejected and a short warning shows. The server prepares data
(CoinGecko snapshots, trade history, Loss Autopsy), runs the AI coach, stores rules, and watches the chain
for trades made without the extension.

## Parts
| Part | Where | Job |
|---|---|---|
| Doorway (content script, MAIN world) | jup.ag page | hook wallet sign calls, decode, check, reject or release, show warning |
| Bridge (content script, ISOLATED world) | jup.ag page | relay page <-> extension background |
| Background worker | extension | session, sync context from server every 60 s, mirror it into the page, report verdicts |
| Popup / side panel | extension | status + rule cards + theme / coach chat + autopsy report |
| packages/core | extension AND server | Action type, Jupiter adapter, 15 facts, rule schema, checker, read-back |
| API + jobs | server (Railway) | auth, rules, context, chat, verdicts; market snapshot 60 s, history import, autopsy, watcher 30 s, outcomes, memos |
| Database | Neon Postgres | users, sessions, rules, rule_changes, trades, trade_events, market_snapshots, verdicts, outcomes, findings, chat_messages, onchain_logs |
| Web page | served by server | Phantom sign-in -> hands session to extension; install guide; judge mode |

## The standard Action (venue-neutral)
{ venue, type: open|add|reduce|close|set_stop|move_stop|set_target|move_target|cancel_order|unknown, asset, side,
  sizeUsd, collateralUsd, collateralToken, collateralAmount, leverage, stopPrice?, prevStopPrice?, targetPrice?,
  prevTargetPrice?, contextMissing, note?, txSignature?, raw }
Rules and facts only ever see this, never Jupiter-specific fields. A new venue = a new adapter.
asset "unknown" = market not in markets.ts (never guessed). contextMissing = label or prev price needed the
trader's positions and we didn't have them. Code: packages/core/src/action.ts.

## Jupiter Perps instructions (decoded from real mainnet txs, 9 Dec)
Program PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu, one pool (JLP 5BUwFW4n...), custodies SOL/ETH/BTC +
USDC/USDT/JUPUSD collateral (list: packages/core/src/adapters/jupiter/markets.ts). Values are 6-decimal USD.
Instruction tags = first 8 bytes of sha256("global:<snake_name>"); the current IDL has no explicit discriminators.
| Instruction | Tag | Action |
|---|---|---|
| instantIncreasePosition (sizeUsdDelta, collateralTokenDelta?, side, priceSlippage, requestTime) | a47e44b6dfa640b7 | open (no position) / add |
| instantIncreasePositionPreSwap (amountIn, minAmountOut) | c52656a5c71726ea | pays collateral in USDC; pairs with the next increase |
| instantDecreasePosition2 (collateralUsdDelta, sizeUsdDelta, priceSlippage, entirePosition?, ...) | a2bfc83e8b3eb011 | close if entirePosition, else reduce |
| instantCreateTpsl (triggerPrice, triggerAboveThreshold, entirePosition, ...) | 7562427f1e3249b9 | long: below = stop, above = target (short: reversed) |
| closePositionRequest3 (no args) | 7a822112d32ca13a | + instantCreateTpsl = move_stop / move_target; alone = cancel_order |
| setTokenLedger, swapWithTokenLedger (minAmountOut) | e455b9704e4f4d02 / 8b8deec529d3ac13 | helpers, not actions |
| anything else on the program | | unknown ("couldn't read this trade") |
- Asset + side come from the position account address (a PDA of owner, pool, custody, collateral custody, side):
  it is always in the message, while custody accounts usually sit in address lookup tables we can't read offline.
- Each trade also has Ed25519SigVerify + program DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e (Jupiter server co-sign).
- After signing, jup.ag POSTs the signed tx to perps-api.jup.ag/v1/transaction/execute.
- Not yet seen live: partial reduce, take-profit, PreSwap, shorts. Tests cover them with modified real fixtures.

## Rules
WHEN <action types> IF <fact> <op> <value> [AND ...] THEN remind | pause | block, plus the trader's own words.
v1 facts (17, catalog: packages/core/src/facts/catalog.ts): action type, asset, side, leverage (resulting position),
size, risk % of account, has stop, stop moved away %, adding to loser, losses today, minutes since last loss,
run-up 1h/4h, stop vs volatility, crowding (funding + OI), trending, US market open. Later: Heat score, market state.
Missing input = fact undefined = rule "skipped: missing data", never fired. Unknown action = "unreadable".
Safety: never block exits/reductions/tighter stops (close, reduce, set_stop, move_stop closer: enforced in
check.ts before any rule runs). cancel_order is NOT exempt: cancelling the only stop leaves the position unprotected. Tightening is instant. Loosening/disabling is instant by default but needs a typed reason, shows the rule's receipts, and is logged (rule_changes) with time + recent context so the coach can spot loosening habits. Optional cool-down per trader (off / 15 min / 1 h / 24 h).

## CoinGecko (Analyst key, server only)
OHLC/market chart ranges, derivatives underlyings + tickers, global fear & greed chart, wallet token balances,
trending search, simple price, RWA (tokenized stocks). Confirm each on the key before relying on it.
