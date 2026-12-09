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
{ venue, type: open|add|reduce|close|set_stop|move_stop|set_target|move_target, asset, side,
  sizeUsd, collateralUsd, leverage, stopPrice?, prevStopPrice?, targetPrice?, txSignature?, raw }
Rules and facts only ever see this, never Jupiter-specific fields. A new venue = a new adapter.

## Jupiter Perps instructions seen live on jup.ag (8 Dec)
- instantIncreasePosition (open/add; params: sizeUsdDelta, collateralTokenDelta|null, side, priceSlippage, requestTime)
- instantCreateTpsl (set stop/target; triggerPrice, triggerAboveThreshold=false on a long = stop-loss)
- closePositionRequest3 (disc 7a822112d32ca13a) + instantCreateTpsl = MOVE a stop (cancel old, create new)
- instantDecreasePosition2 (disc a2bfc83e8b3eb011) = close/reduce
- setTokenLedger; unknown 8b8deec529d3ac13 (with close); unknown c52656a5c71726ea (open with USDC collateral)
- Each trade also has Ed25519SigVerify + program DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e (Jupiter server co-sign)
- After signing, jup.ag POSTs the signed tx to perps-api.jup.ag/v1/transaction/execute
- Values are 6-decimal USD. Program: PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu
Get the CURRENT IDL first (anchor idl fetch, or Helius describeProgram); the community IDL in reference/ is older.

## Rules
WHEN <action types> IF <fact> <op> <value> [AND ...] THEN info | warn | block, plus the trader's own words.
v1 facts: action type, asset, side, leverage, risk % of account, has stop, stop moved away %, adding to loser,
losses today, minutes since last loss, run-up 1h/4h, stop vs volatility, crowding (funding + OI), trending,
US market open. Later: Heat score, market state.
Safety: never block exits/reductions/tighter stops. Tightening is instant. Loosening/disabling is instant by default but needs a typed reason, shows the rule's receipts, and is logged (rule_changes) with time + recent context so the coach can spot loosening habits. Optional cool-down per trader (off / 15 min / 1 h / 24 h).

## CoinGecko (Analyst key, server only)
OHLC/market chart ranges, derivatives underlyings + tickers, global fear & greed chart, wallet token balances,
trending search, simple price, RWA (tokenized stocks). Confirm each on the key before relying on it.
