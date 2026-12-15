// One stored trade -> its replay chart, for the Record tab and the coach's show_replay. Code only:
// the trade's stored events + hourly CoinGecko prices (priceHours: fetched once, then stored).
// Fails open: no price service, or CoinGecko trouble, gives the chart's "No price data for this period".
import { buildReplay, replayWindow, type PricePoint, type RecordTrade, type ReplayChart } from "@tilt/core";
import type { PriceHours } from "./priceHours";

export async function chartFor(trade: RecordTrade, priceHours: PriceHours | undefined, log: (m: string) => void = (m) => console.log(`[replay] ${m}`)): Promise<ReplayChart> {
  let prices: PricePoint[] = [];
  try {
    if (priceHours) {
      const w = replayWindow(trade);
      prices = await priceHours.series(trade.asset, w.from, w.to);
    }
  } catch (e) {
    log(`prices failed: ${String(e).slice(0, 200)}`);
  }
  return buildReplay(trade, prices, "coingecko");
}
