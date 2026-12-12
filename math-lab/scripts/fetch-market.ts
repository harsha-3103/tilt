// pnpm fetch:market [--refresh-snapshot] [--refresh-history]
// Fills math-lab/.cache with Stage 1's data. Prints the real-call count; a warm rerun costs 0.
import { createCoinGecko } from "../src/data/coingecko";
import { loadMarketData } from "../src/data/market";

const cg = createCoinGecko();
const args = new Set(process.argv.slice(2));
const data = await loadMarketData(cg, {
  refreshSnapshot: args.has("--refresh-snapshot"),
  refreshHistory: args.has("--refresh-history"),
  log: (s) => console.log(s),
});
console.log(`as-of ${new Date(data.asOf).toISOString()}`);
console.log(`CoinGecko calls this run: ${cg.stats.real} real, ${cg.stats.cached} from cache`);
