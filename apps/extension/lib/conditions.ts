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

/** What a word means, for colour only. The screen maps these to the theme's tones (ui/ConditionsText). */
export type Meaning = "high" | "good" | "bad" | "muted" | "plain";
export interface Part {
  text: string;
  meaning: Meaning;
}
const key = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, "_");
export const volatilityMeaning = (v: string | null | undefined): Meaning => ((v = v && key(v)) === "high" ? "high" : v === "low" ? "muted" : "plain");
export const trendMeaning = (t: string | null | undefined): Meaning => ((t = t && key(t)) === "up" ? "good" : t === "down" ? "bad" : t === "ranging" ? "muted" : "plain");
export const moodMeaning = (m: string | null | undefined): Meaning => ((m = m && key(m)) === "extreme_fear" || m === "extreme_greed" ? "bad" : m === "fear" || m === "greed" ? "high" : m === "neutral" ? "muted" : "plain");

/** The summary as coloured pieces. Mood first (fear & greed, else the most common asset mood), then the most notable volatility. */
export function conditionsParts(c: Conditions | undefined, order: string[] = ["BTC", "SOL", "ETH"]): Part[] {
  if (!c || !Object.keys(c.assets).length) return [{ text: c?.fearGreed ? sentence(c.fearGreed) : "No market data yet", meaning: c?.fearGreed ? moodMeaning(c.fearGreed) : "plain" }];
  const parts: Part[] = [];
  const moods = Object.values(c.assets).flatMap((a) => (a.mood ? [a.mood] : []));
  const common = moods.sort((a, b) => moods.filter((m) => m === b).length - moods.filter((m) => m === a).length)[0];
  const mood = c.fearGreed ? sentence(c.fearGreed) : common ? (MOOD[common] ?? sentence(common)) : undefined;
  if (mood) parts.push({ text: mood, meaning: moodMeaning(c.fearGreed ?? common) });
  const high = order.find((a) => c.assets[a]?.volatility === "high");
  const low = order.every((a) => !c.assets[a] || c.assets[a]!.volatility === "low");
  parts.push(high ? { text: `${high} volatility high`, meaning: "high" } : low ? { text: "Volatility low", meaning: "muted" } : { text: "Volatility normal", meaning: "plain" });
  return parts;
}

/** The one-line summary as plain text (tests, tooltips). */
export const conditionsLine = (c: Conditions | undefined, order?: string[]) => conditionsParts(c, order).map((p) => p.text).join(" · ");

/** One asset's row as coloured pieces: "volatility high", "trending up", "fear". */
export function assetParts(a: AssetConditions): Part[] {
  const out: Part[] = [];
  if (a.volatility) out.push({ text: `volatility ${a.volatility}`, meaning: volatilityMeaning(a.volatility) });
  if (a.trend) out.push({ text: a.trend === "ranging" ? "ranging" : `trending ${a.trend}`, meaning: trendMeaning(a.trend) });
  if (a.mood) out.push({ text: (MOOD[a.mood] ?? sentence(a.mood)).toLowerCase(), meaning: moodMeaning(a.mood) });
  return out;
}

/** Words for one asset's row: "volatility high · trending up · fear". */
export const assetLine = (a: AssetConditions) => assetParts(a).map((p) => p.text).join(" · ");
