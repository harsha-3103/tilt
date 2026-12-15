// Market conditions in one line for the Status tab ("Extreme fear · BTC volatility high"), from the
// CoinGecko weather the background already has. Display only: the checker reads the same data itself.

export interface AssetConditions {
  volatility: string | null;
  trend: string | null;
  mood: string | null;
}
export interface Conditions {
  /** CoinGecko's fear & greed label ("Extreme Fear"), when the server sent one. */
  fearGreed?: string;
  assets: Record<string, AssetConditions>;
}

const MOOD: Record<string, string> = { extreme_fear: "Extreme fear", fear: "Fear", neutral: "Neutral mood", greed: "Greed", extreme_greed: "Extreme greed" };
/** "Extreme_fear" / "EXTREME FEAR" -> "Extreme fear": stored enum values never reach the screen. */
export const sentence = (s: string) => {
  const t = s.replace(/_/g, " ").trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** The one-line summary. Mood first (fear & greed, else the most common asset mood), then the most notable volatility. */
export function conditionsLine(c: Conditions | undefined, order: string[] = ["BTC", "SOL", "ETH"]): string {
  if (!c || !Object.keys(c.assets).length) return c?.fearGreed ? sentence(c.fearGreed) : "No market data yet";
  const parts: string[] = [];
  const moods = Object.values(c.assets).flatMap((a) => (a.mood ? [a.mood] : []));
  const common = moods.sort((a, b) => moods.filter((m) => m === b).length - moods.filter((m) => m === a).length)[0];
  const mood = c.fearGreed ? sentence(c.fearGreed) : common ? (MOOD[common] ?? sentence(common)) : undefined;
  if (mood) parts.push(mood);
  const high = order.find((a) => c.assets[a]?.volatility === "high");
  const low = order.every((a) => !c.assets[a] || c.assets[a]!.volatility === "low");
  parts.push(high ? `${high} volatility high` : low ? "Volatility low" : "Volatility normal");
  return parts.join(" · ");
}

/** Words for one asset's row: "volatility high · trending up · fear". */
export function assetLine(a: AssetConditions): string {
  return [a.volatility && `volatility ${a.volatility}`, a.trend && (a.trend === "ranging" ? "ranging" : `trending ${a.trend}`), a.mood && (MOOD[a.mood] ?? sentence(a.mood)).toLowerCase()].filter(Boolean).join(" · ");
}
