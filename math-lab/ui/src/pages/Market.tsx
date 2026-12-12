import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { HourRow } from "../../../src/core/market/replay";
import type { AssetResult, MarketResult } from "../../../src/report/market";
import type { PeriodStats } from "../../../src/report/market-stats";
import { ago, getJson, Info, num, ordinal, pct, Pill, usdM, when, Work } from "../bits";

type AssetSummary = Omit<AssetResult, "rows"> & { hours: number };
type Summary = Omit<MarketResult, "assets"> & { assets: AssetSummary[]; calls: { real: number; cached: number }; fgRaw: { day: number; value: number }[] };

const RANGES = [
  { id: "30d", days: 30, step: 1 },
  { id: "90d", days: 90, step: 2 },
  { id: "360d", days: 360, step: 6 },
  { id: "720d", days: 720, step: 12 },
] as const;
type BandAxis = "vol" | "trend" | "zone";

const BAND_FILL: Record<string, string> = {
  high: "var(--red-band)", low: "var(--blue-band)", normal: "transparent",
  up: "var(--blue-band)", down: "var(--red-band)", ranging: "transparent",
  extreme_fear: "#f6b3b3", fear: "var(--red-band)", neutral: "transparent", greed: "var(--blue-band)", extreme_greed: "#9dc8f7",
  unknown: "#e2e2e2",
};

export function MarketPage() {
  const [sum, setSum] = useState<Summary>();
  const [err, setErr] = useState<string>();
  const [asset, setAsset] = useState("SOL");
  const [range, setRange] = useState<(typeof RANGES)[number]>(RANGES[1]);
  const [band, setBand] = useState<BandAxis>("vol");
  const [rows, setRows] = useState<HourRow[]>([]);
  const [sel, setSel] = useState<number>();

  useEffect(() => {
    getJson<Summary>("/api/market").then(setSum, (e) => setErr(String(e)));
  }, []);
  const a = sum?.assets.find((x) => x.asset === asset);
  useEffect(() => {
    if (!sum) return;
    const from = sum.asOf - range.days * 86_400_000;
    getJson<HourRow[]>(`/api/market/${asset}/rows?step=${range.step}&from=${from}`).then(setRows, (e) => setErr(String(e)));
  }, [sum, asset, range]);

  if (err) return <main><div className="card bad">{err}</div></main>;
  if (!sum || !a) return <main><div className="card">Loading… (first load replays 720 days × 3 assets, about a second)</div></main>;

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>Market engine · Stage 1</h2>
            <p className="sub" style={{ margin: 0 }}>
              Hourly closes up to {when(sum.asOf)} · derivatives snapshot {when(sum.snapshotAt)} ({sum.derivativesTickers.toLocaleString()} tickers, {sum.derivativesPages} pages) ·
              Fear &amp; Greed {sum.fearGreedDays} days · this load: <b>{sum.calls.real} API calls</b>, {sum.calls.cached} from cache
            </p>
          </div>
          <div className="seg">
            {sum.assets.map((x) => (
              <button key={x.asset} className={x.asset === asset ? "on" : ""} onClick={() => { setAsset(x.asset); setSel(undefined); }}>{x.asset}</button>
            ))}
          </div>
        </div>
      </div>

      <Today a={a} />
      <Crowding a={a} />
      <ReplayStats a={a} />

      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>{asset} replay, hour by hour</h2>
            <p className="sub" style={{ margin: 0 }}>Click any chart to inspect that hour below. Charts show {range.step === 1 ? "every hour" : `one hour in ${range.step}`} for speed; the inspector uses the exact hour.</p>
          </div>
          <div className="row">
            <div className="seg">{RANGES.map((r) => <button key={r.id} className={r.id === range.id ? "on" : ""} onClick={() => setRange(r)}>{r.id}</button>)}</div>
          </div>
        </div>
        <Charts rows={rows} band={band} setBand={setBand} onPick={setSel} sel={sel} fgRaw={sum.fgRaw} />
      </div>
      {sel !== undefined && <HourInspector asset={asset} t={sel} />}
      <p className="attr">Market data: Data by CoinGecko (CoinGecko API, Analyst plan). Shown for analysis only; never used to train models.</p>
    </main>
  );
}

// ---------------- Today ----------------

function Today({ a }: { a: AssetSummary }) {
  const t = a.today;
  const L = t.last;
  return (
    <div className="card">
      <h2>Today · {a.asset}</h2>
      <p className="sub">
        Judged at {when(t.t)}, the moment the cached snapshot was taken. Each axis uses only closed hours up to {when(L.t)}.
      </p>
      <div className="grid4">
        <div className="stat">
          <div className="label">Volatility <Info text="Today's EWMA hourly volatility ranked against the previous 360 days of its own values: high from the 70th percentile, low from the 30th, with hysteresis." /></div>
          <div className="big"><Pill v={L.vol} /></div>
          <div className="small">{L.volPct == null ? "percentile unknown" : `${ordinal(L.volPct)} percentile`} · typical hourly move ±{num(L.sigma! * 100, 2)}%</div>
          <Work>
            σ (EWMA, 12 h half-life) = <b>{num(L.sigma! * 100, 4)}%</b><br />
            vol_pct = 100 × (#below + ½ #equal) ÷ N = <b>{num(L.volPct, 1)}</b> with N = {L.volN.toLocaleString()} earlier hourly σ's (360 days, warm-up excluded)<br />
            Hysteresis: {L.volWhy}
          </Work>
        </div>
        <div className="stat">
          <div className="label">Trend <Info text="The 24-hour move measured in normal days of movement (the volatility from 24 h ago × √24): down below −1, ranging between, up above +1." /></div>
          <div className="big"><Pill v={L.trend} /></div>
          <div className="small">z = {num(L.z, 2)} (24 h move {L.p24 ? pct(Math.log(L.p / L.p24), 2) : "unknown"})</div>
          <Work>
            z = ln(P ÷ P₋₂₄) ÷ (σ₋₂₄ × √24)<br />= ln({num(L.p, 2)} ÷ {num(L.p24, 2)}) ÷ ({num((L.sigma24 ?? 0) * 100, 4)}% × 4.899)<br />
            = {L.p24 ? num(Math.log(L.p / L.p24), 5) : "?"} ÷ {L.sigma24 ? num(L.sigma24 * Math.sqrt(24), 5) : "?"} = <b>{num(L.z, 3)}</b><br />
            Hysteresis: {L.trendWhy}
          </Work>
        </div>
        <div className="stat">
          <div className="label">Sentiment <Info text="CoinGecko's Fear & Greed index, using only the latest value already published at the decision time (a day's value appears at 03:00 UTC the next day)." /></div>
          <div className="big"><Pill v={L.zone} /></div>
          <div className="small">value {L.fg ?? "unknown"} · day {L.fgDay ? when(L.fgDay).slice(0, 10) : "?"}</div>
          <Work>
            Published-value rule: the {L.fgDay ? when(L.fgDay).slice(0, 10) : "?"} value became available at 03:00 UTC the next day.<br />
            /global right now says: <b>{t.sentimentGlobal.value ?? "?"}</b> ({t.sentimentGlobal.sentiment ?? "?"}), updated {when(t.sentimentGlobal.updatedAt)}. Shown for comparison; the axis uses the published-value rule.
          </Work>
        </div>
        <div className="stat">
          <div className="label">Crowding <Info text="Info only: a market-wide funding reading from the four big centralised venues. Never used in rules, plans or statistics." /></div>
          <div className="big"><Pill v={t.crowding.reading} /></div>
          <div className="small">{t.crowding.label}</div>
        </div>
      </div>
      <h3>Freshness <Info text="Each source is judged against its own schedule; a stale source nulls only its own axes." /></h3>
      <table>
        <thead><tr><th>Source</th><th>Data time</th><th className="num">Age at judgement</th><th className="num">Limit</th><th>Status</th><th>Rule</th></tr></thead>
        <tbody>
          {t.freshness.map((f) => (
            <tr key={f.source}>
              <td>{f.source}</td><td>{when(f.at)}</td><td className="num">{ago(f.ageMs)}</td><td className="num">{ago(f.limitMs)}</td>
              <td className={f.fresh ? "ok" : "bad"}>{f.fresh ? "fresh" : "stale"}</td><td className="muted">{f.rule}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sub" style={{ marginTop: 8 }}>
        Wall-clock age of the snapshot right now: {ago(Date.now() - t.t)}. The lab replays cached data; it never polls.
      </p>
    </div>
  );
}

// ---------------- Crowding (info only) ----------------

function Crowding({ a }: { a: AssetSummary }) {
  const c = a.today.crowding;
  const rows = c.crossCheck ? [...c.venues, c.crossCheck] : c.venues;
  return (
    <div className="card">
      <h2>Crowding · {a.asset} <Pill v={c.reading} /> <span className="pill">{c.label}</span></h2>
      <p className="sub">
        Funding reading only: never used in rules, the playbook or statistics. F = open-interest-weighted median of the four predicted-rate venues, each converted to % per 8 h, no venue weighted above 40%, at least 3 venues needed.
        Wording: high above +0.03%, negative below −0.01% per 8 h.
      </p>
      <table>
        <thead>
          <tr>
            <th>Venue</th><th>Ticker used <Info text="Per venue, the perpetual with the largest open interest gives the rate." /></th>
            <th className="num">Interval</th><th className="num">Raw rate (%/interval)</th><th className="num">Rate %/8h</th>
            <th className="num">Open interest</th><th className="num">OI share</th><th className="num">Weight used <Info text="The OI share after capping every venue at 40%; the excess goes to the other venues in proportion to their size." /></th><th>Included?</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.exchangeId} className={v.exchangeId === "hyperliquid" ? "dropped" : v.included ? "" : "dropped"}>
              <td>{v.venue}</td><td className="mono">{v.symbol}</td><td className="num">{v.intervalH} h</td>
              <td className="num">{v.rawRate ?? "—"}</td><td className="num">{num(v.rate8h, 5)}</td><td className="num">{usdM(v.oiUsd)}</td>
              <td className="num">{v.rawShare == null ? "—" : pct(v.rawShare)}</td><td className="num">{v.weight == null ? "—" : pct(v.weight)}</td>
              <td>{v.exchangeId === "hyperliquid" ? "cross-check only (settled 1 h rate)" : v.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid4" style={{ marginTop: 12 }}>
        <div className="stat"><div className="label">F, predicted venues <Info text="The weighted median funding rate, % per 8 h. +0.01 is the common neutral rate." /></div><div className="big">{num(c.F, 4)}</div><div className="small">{c.why}</div></div>
        <div className="stat"><div className="label">Hyperliquid cross-check <Info text="Hyperliquid's last settled hourly rate × 8, shown next to F to spot disagreement. Not part of F." /></div><div className="big">{num(c.crossCheck?.rate8h, 4)}</div><div className="small">% per 8 h</div></div>
        <div className="stat"><div className="label">Coverage <Info text="Open interest on the four venues ÷ open interest on every venue CoinGecko lists for this asset." /></div><div className="big">{pct(c.coverage)}</div><div className="small">{usdM(c.predictedOi)} of {usdM(c.allOi)}</div></div>
        <div className="stat"><div className="label">ΔOI 24 h (all venues) <Info text="CoinGecko's 24-hour open-interest change across all venues, for context." /></div><div className="big">{c.dOI24 == null ? "unknown" : `${num(c.dOI24, 2)}%`}</div><div className="small">context only</div></div>
      </div>
    </div>
  );
}

// ---------------- Replay stats ----------------

function ReplayStats({ a }: { a: AssetSummary }) {
  const ps: PeriodStats[] = [a.stats.warm, a.stats.early, a.stats.all];
  const sh = (p: PeriodStats, k: "vol" | "trend" | "sentiment", s: string) => pct(p[k].shares[s] ?? 0);
  return (
    <div className="card">
      <h2>Replay statistics · {a.asset}</h2>
      <p className="sub">
        {a.series.rawPoints.toLocaleString()} points from 8 chained 90-day requests → {a.hours.toLocaleString()} hourly closes ({a.series.duplicatesDropped} window-boundary duplicates dropped, {a.series.misaligned} misaligned, {a.series.gaps.length} gaps).
        Fully warmed up from {when(a.stats.warmFrom)}: the 360-day baseline lies entirely after the first 48 h warm-up.
      </p>
      <table>
        <thead>
          <tr><th>Period</th><th>Axis</th><th className="num">Shares of hours</th><th className="num">Label changes per day (mean / max) <Info text="Changes between two known buckets, per UTC day. Target: at most 3 on every day." /></th><th className="num">Days over 3</th></tr>
        </thead>
        <tbody>
          {ps.flatMap((p) => [
            <tr key={p.label + "v"}><td rowSpan={3}><b>{p.label}</b><br /><span className="muted">{when(p.from).slice(0, 10)} → {when(p.to).slice(0, 10)}</span></td>
              <td>Volatility</td><td className="num">high {sh(p, "vol", "high")} · normal {sh(p, "vol", "normal")} · low {sh(p, "vol", "low")} · unknown {sh(p, "vol", "unknown")}<br /><span className="muted">plain cut-offs: high {pct(p.volPlain.high ?? 0)} · low {pct(p.volPlain.low ?? 0)}</span></td>
              <td className="num">{num(p.vol.changes.meanPerDay)} / {p.vol.changes.maxPerDay}</td><td className={`num ${p.vol.changes.daysOver3 ? "bad" : "ok"}`}>{p.vol.changes.daysOver3} of {p.vol.changes.days} ({pct(p.vol.changes.shareDaysWithin3)} of days ≤ 3)</td></tr>,
            <tr key={p.label + "t"}><td>Trend</td><td className="num">up {sh(p, "trend", "up")} · ranging {sh(p, "trend", "ranging")} · down {sh(p, "trend", "down")} · unknown {sh(p, "trend", "unknown")}</td>
              <td className="num">{num(p.trend.changes.meanPerDay)} / {p.trend.changes.maxPerDay}</td><td className={`num ${p.trend.changes.daysOver3 ? "bad" : "ok"}`}>{p.trend.changes.daysOver3} of {p.trend.changes.days} ({pct(p.trend.changes.shareDaysWithin3)} of days ≤ 3)</td></tr>,
            <tr key={p.label + "s"}><td>Sentiment</td><td className="num">{["extreme_fear", "fear", "neutral", "greed", "extreme_greed", "unknown"].map((z) => `${z.replace("_", " ")} ${sh(p, "sentiment", z)}`).join(" · ")}</td>
              <td className="num">{num(p.sentiment.changes.meanPerDay)} / {p.sentiment.changes.maxPerDay}</td><td className={`num ${p.sentiment.changes.daysOver3 ? "bad" : "ok"}`}>{p.sentiment.changes.daysOver3} of {p.sentiment.changes.days}</td></tr>,
          ])}
        </tbody>
      </table>
      <h3>Trend vs the noise baseline <Info text="If price were pure noise and √24 scaling exact, z would be beyond +1 16% of the time, inside 68%, below −1 16%, and sd(z) would be 1." /></h3>
      <table>
        <thead><tr><th>Period</th><th className="num">z &gt; +1</th><th className="num">inside ±1</th><th className="num">z &lt; −1</th><th className="num">sd(z)</th><th className="num">raw ±1 crossings / day <Info text="How often raw z crosses ±1 without hysteresis: the flicker the state machine has to absorb." /></th></tr></thead>
        <tbody>
          <tr className="muted"><td>pure noise</td><td className="num">15.9%</td><td className="num">68.3%</td><td className="num">15.9%</td><td className="num">1.00</td><td className="num">—</td></tr>
          {ps.map((p) => (
            <tr key={p.label}><td>{p.label}</td><td className="num">{pct(p.trendNoise.above1)}</td><td className="num">{pct(p.trendNoise.inside)}</td><td className="num">{pct(p.trendNoise.below1)}</td><td className="num">{num(p.trendNoise.sdZ)}</td><td className="num">{num(p.trendNoise.rawCrossingsPerDay)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------- Charts ----------------

function runs(rows: HourRow[], key: (r: HourRow) => string) {
  const out: { x1: number; x2: number; v: string }[] = [];
  for (const r of rows) {
    const v = key(r);
    const last = out.at(-1);
    if (last && last.v === v) last.x2 = r.t;
    else {
      if (last) last.x2 = r.t;
      out.push({ x1: r.t, x2: r.t, v });
    }
  }
  return out.filter((x) => BAND_FILL[x.v] !== "transparent");
}

const dateTick = (t: number) => new Date(t).toISOString().slice(5, 10);
const tooltipLabel = (t: unknown) => when(Number(t));

function Charts({ rows, band, setBand, onPick, sel, fgRaw }: { rows: HourRow[]; band: BandAxis; setBand: (b: BandAxis) => void; onPick: (t: number) => void; sel?: number; fgRaw: { day: number; value: number }[] }) {
  const bands = useMemo(() => runs(rows, (r) => (band === "vol" ? r.vol : band === "trend" ? r.trend : (r.zone ?? "unknown"))), [rows, band]);
  if (!rows.length) return <p className="sub">Loading rows…</p>;
  const x0 = rows[0]!.t;
  const x1 = rows.at(-1)!.t;
  const data = rows.map((r) => ({ ...r, sigmaPct: r.sigma == null || r.warmup ? null : r.sigma * 100 }));
  const fgData = fgRaw.filter((p) => p.day >= x0 - 86_400_000 && p.day <= x1);
  const common = {
    data,
    syncId: "mkt",
    margin: { top: 8, right: 16, bottom: 0, left: 8 },
    onClick: (s: { activeLabel?: string | number }) => s?.activeLabel != null && onPick(Number(s.activeLabel)),
  };
  const xAxis = <XAxis dataKey="t" type="number" scale="time" domain={[x0, x1]} tickFormatter={dateTick} stroke="var(--axis)" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />;
  const grid = <CartesianGrid stroke="var(--grid)" vertical={false} />;
  const selLine = sel !== undefined ? <ReferenceLine x={sel} stroke="var(--ink)" strokeDasharray="3 3" /> : null;
  const legendFor: Record<BandAxis, [string, string][]> = {
    vol: [["high", "high"], ["low", "low"], ["unknown", "unknown"]],
    trend: [["up", "up"], ["down", "down"], ["unknown", "unknown"]],
    zone: [["extreme_fear", "extreme fear"], ["fear", "fear"], ["greed", "greed"], ["extreme_greed", "extreme greed"]],
  };

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", marginTop: 12 }}>
        <h3 style={{ margin: 0 }}>Price (hourly close, USD), shaded by bucket</h3>
        <div className="row">
          <div className="legend">{legendFor[band].map(([k, l]) => <span key={k}><i style={{ background: BAND_FILL[k] }} />{l}</span>)}<span>unshaded = {band === "vol" ? "normal" : band === "trend" ? "ranging" : "neutral"}</span></div>
          <div className="seg">
            {(["vol", "trend", "zone"] as const).map((b) => <button key={b} className={b === band ? "on" : ""} onClick={() => setBand(b)}>{b === "vol" ? "Volatility" : b === "trend" ? "Trend" : "Sentiment"}</button>)}
          </div>
        </div>
      </div>
      <ResponsiveContainer width="100%" height={260}>
        <LineChart {...common}>
          {bands.map((b, i) => <ReferenceArea key={i} x1={b.x1} x2={b.x2} fill={BAND_FILL[b.v]} fillOpacity={0.9} ifOverflow="hidden" />)}
          {grid}{xAxis}
          <YAxis domain={["auto", "auto"]} stroke="var(--axis)" tick={{ fontSize: 11, fill: "var(--ink-2)" }} width={60} />
          <Tooltip labelFormatter={tooltipLabel} formatter={(v) => [`$${Number(v).toFixed(2)}`, "close"]} />
          <Line dataKey="p" stroke="var(--ink)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
          {selLine}
        </LineChart>
      </ResponsiveContainer>

      <h3>EWMA hourly volatility σ (%) <Info text="Typical size of one hour's move, weighting recent hours more (12-hour half-life). Warm-up hours are not drawn." /></h3>
      <ResponsiveContainer width="100%" height={160}>
        <LineChart {...common}>
          {grid}{xAxis}
          <YAxis stroke="var(--axis)" tick={{ fontSize: 11, fill: "var(--ink-2)" }} width={60} tickFormatter={(v) => `${v.toFixed(2)}%`} />
          <Tooltip labelFormatter={tooltipLabel} formatter={(v) => [`${Number(v).toFixed(3)}%`, "σ"]} />
          <Line dataKey="sigmaPct" stroke="var(--series-1)" strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls={false} />
          {selLine}
        </LineChart>
      </ResponsiveContainer>

      <h3>Volatility percentile vs the trailing 360 days <Info text="Where today's σ ranks among the previous 360 days of σ. Dashed lines: enter high 70 / exit 60, enter low 30 / exit 40." /></h3>
      <ResponsiveContainer width="100%" height={160}>
        <LineChart {...common}>
          {grid}{xAxis}
          <YAxis domain={[0, 100]} ticks={[0, 30, 40, 60, 70, 100]} stroke="var(--axis)" tick={{ fontSize: 11, fill: "var(--ink-2)" }} width={60} />
          <ReferenceLine y={70} stroke="var(--critical)" strokeDasharray="4 3" />
          <ReferenceLine y={60} stroke="var(--critical)" strokeDasharray="1 3" />
          <ReferenceLine y={30} stroke="var(--series-1)" strokeDasharray="4 3" />
          <ReferenceLine y={40} stroke="var(--series-1)" strokeDasharray="1 3" />
          <Tooltip labelFormatter={tooltipLabel} formatter={(v) => [Number(v).toFixed(1), "vol_pct"]} />
          <Line dataKey="volPct" stroke="var(--series-1)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
          {selLine}
        </LineChart>
      </ResponsiveContainer>

      <h3>Trend z (24 h) <Info text="The 24-hour move divided by what a normal day's move was before it began. Dashed: enter at ±1; dotted: exit at ±0.8. Dwell 6 h." /></h3>
      <ResponsiveContainer width="100%" height={160}>
        <LineChart {...common}>
          {grid}{xAxis}
          <YAxis domain={[-4, 4]} allowDataOverflow ticks={[-4, -1, 0, 1, 4]} stroke="var(--axis)" tick={{ fontSize: 11, fill: "var(--ink-2)" }} width={60} />
          <ReferenceLine y={1} stroke="var(--series-1)" strokeDasharray="4 3" />
          <ReferenceLine y={0.8} stroke="var(--series-1)" strokeDasharray="1 3" />
          <ReferenceLine y={-1} stroke="var(--critical)" strokeDasharray="4 3" />
          <ReferenceLine y={-0.8} stroke="var(--critical)" strokeDasharray="1 3" />
          <ReferenceLine y={0} stroke="var(--axis)" />
          <Tooltip labelFormatter={tooltipLabel} formatter={(v) => [Number(v).toFixed(2), "z"]} />
          <Line dataKey="z" stroke="var(--ink)" strokeWidth={1.2} dot={false} isAnimationActive={false} />
          {selLine}
        </LineChart>
      </ResponsiveContainer>

      <h3>Fear &amp; Greed <Info text="Solid: the value a trader could actually see at that hour (published 03:00 UTC the next day). Dashed: the value plotted on the day it describes, which nobody could see that day." /></h3>
      <div className="legend"><span><i style={{ background: "var(--ink)" }} />usable value (as published)</span><span><i style={{ background: "var(--series-2)" }} />value on the day it describes</span></div>
      <ResponsiveContainer width="100%" height={180}>
        <LineChart {...common}>
          {grid}{xAxis}
          <YAxis domain={[0, 100]} ticks={[0, 30, 45, 55, 70, 100]} stroke="var(--axis)" tick={{ fontSize: 11, fill: "var(--ink-2)" }} width={60} />
          <Tooltip labelFormatter={tooltipLabel} />
          <Line data={fgData.map((p) => ({ t: p.day, fgDay: p.value }))} dataKey="fgDay" name="value on its day" stroke="var(--series-2)" strokeDasharray="4 3" strokeWidth={1.5} dot={false} isAnimationActive={false} type="stepAfter" />
          <Line dataKey="fg" name="usable value" stroke="var(--ink)" strokeWidth={1.5} dot={false} isAnimationActive={false} type="stepAfter" />
          {selLine}
        </LineChart>
      </ResponsiveContainer>
    </>
  );
}

// ---------------- Hour inspector ----------------

interface HourDetail {
  row: HourRow;
  prev: HourRow | null;
  ewma: { lambda: number; prevSigma: number | null; r: number | null; formula: string; check: number | null };
  percentile: { n: number; below: number; equal: number; referenceFrom: number | null; referenceTo: number | null; formula: string };
  trend: { formula: string; p: number; p24: number | null; sigma24: number | null; logMove: number | null; yardstick: number | null };
}

function HourInspector({ asset, t }: { asset: string; t: number }) {
  const [d, setD] = useState<HourDetail>();
  useEffect(() => {
    getJson<HourDetail>(`/api/market/${asset}/hour/${t}`).then(setD);
  }, [asset, t]);
  if (!d) return <div className="card">Loading hour…</div>;
  const r = d.row;
  return (
    <div className="card">
      <h2>Hour inspector · {asset} · {when(r.t)}</h2>
      <p className="sub">Every intermediate number behind this hour's labels. Inputs are only data up to this hour.</p>
      <div className="grid4">
        <div className="stat">
          <div className="label">1. Hourly return</div>
          <div className="small">r = ln(Pₕ ÷ Pₕ₋₁) = ln({num(r.p, 4)} ÷ {num(d.prev?.p, 4)})</div>
          <div className="big">{r.r == null ? "none" : pct(r.r, 3)}</div>
        </div>
        <div className="stat">
          <div className="label">2. EWMA volatility</div>
          <div className="small">{d.ewma.formula}, λ = {num(d.ewma.lambda, 5)}<br />√({num(d.ewma.lambda, 4)} × {num(d.ewma.prevSigma, 6)}² + {num(1 - d.ewma.lambda, 4)} × {num(d.ewma.r, 6)}²)</div>
          <div className="big">{r.sigma == null ? "none" : pct(r.sigma, 4)}</div>
          <div className="small">{r.warmup ? "warm-up: not usable" : "usable"} · recomputed: {d.ewma.check == null ? "n/a" : pct(d.ewma.check, 4)}</div>
        </div>
        <div className="stat">
          <div className="label">3. Percentile</div>
          <div className="small">{d.percentile.formula}<br />= 100 × ({d.percentile.below.toLocaleString()} + 0.5 × {d.percentile.equal}) ÷ {d.percentile.n.toLocaleString()}<br />reference {when(d.percentile.referenceFrom).slice(0, 10)} → {when(d.percentile.referenceTo)}</div>
          <div className="big">{num(r.volPct, 1)}</div>
          <div className="small">bucket <Pill v={r.vol} /> · {r.volWhy}</div>
        </div>
        <div className="stat">
          <div className="label">4. Trend z</div>
          <div className="small">{d.trend.formula}<br />= {num(d.trend.logMove, 5)} ÷ ({num(d.trend.sigma24, 6)} × 4.899 = {num(d.trend.yardstick, 5)})</div>
          <div className="big">{num(r.z, 3)}</div>
          <div className="small">bucket <Pill v={r.trend} /> · {r.trendWhy}</div>
        </div>
        <div className="stat">
          <div className="label">5. Sentiment</div>
          <div className="small">Latest Fear &amp; Greed published by this hour: day {r.fgDay ? when(r.fgDay).slice(0, 10) : "none"}</div>
          <div className="big">{r.fg ?? "unknown"}</div>
          <div className="small"><Pill v={r.zone} /></div>
        </div>
      </div>
    </div>
  );
}
