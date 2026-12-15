import { COINGECKO_CREDIT, COINGECKO_URL } from "@tilt/core/attribution";

/** The CoinGecko credit as a link. Other text (e.g. the demo's "synthetic" line) stays plain. */
export function Credit({ text = COINGECKO_CREDIT }: { text?: string }) {
  if (text !== COINGECKO_CREDIT) return <>{text}</>;
  return (
    <a href={COINGECKO_URL} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted underline-offset-2 hover:text-ink">
      {text}
    </a>
  );
}
