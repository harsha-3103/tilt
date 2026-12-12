// Small shared pieces: the one-line "what this means" tooltip, the "show your work" expander, formatting.
import type { ReactNode } from "react";

export function Info({ text }: { text: string }) {
  return (
    <span className="info" tabIndex={0} aria-label={text}>
      i<span className="tip">{text}</span>
    </span>
  );
}

export function Work({ children, title = "Show your work" }: { children: ReactNode; title?: string }) {
  return (
    <details className="work">
      <summary>{title}</summary>
      <div className="body">{children}</div>
    </details>
  );
}

export const Pill = ({ v }: { v: string | null | undefined }) => <span className={`pill ${v ?? "unknown"}`}>{(v ?? "unknown").replace(/_/g, " ")}</span>;

export const pct = (x: number | null | undefined, d = 1) => (x == null ? "unknown" : `${(x * 100).toFixed(d)}%`);
export const num = (x: number | null | undefined, d = 2) => (x == null ? "unknown" : x.toFixed(d));
export const usdM = (x: number) => `$${(x / 1e6).toLocaleString(undefined, { maximumFractionDigits: 0 })}M`;
export const when = (t: number | null | undefined) => (t == null ? "unknown" : new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC");
export const ago = (ms: number | null | undefined) => {
  if (ms == null) return "unknown";
  const m = Math.round(ms / 60_000);
  return m < 90 ? `${m} min` : `${(ms / 3_600_000).toFixed(1)} h`;
};
export const ordinal = (n: number) => {
  const r = Math.round(n);
  const s = r % 100 >= 11 && r % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][r % 10] ?? "th");
  return `${r}${s}`;
};

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
