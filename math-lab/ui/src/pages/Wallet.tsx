import { Fragment, useEffect, useState } from "react";
import type { Episode } from "../../../src/core/episodes/episodes";
import type { EpisodeFacts } from "../../../src/core/facts/episode-facts";
import { roundTripFees } from "../../../src/core/facts/live";
import type { WalletResult } from "../../../src/report/wallet";
import { getJson, Info, num, pct, Pill, when, Work } from "../bits";

const TESTS: { key: keyof EpisodeFacts; id: string; label: string; tip: string }[] = [
  { key: "t1", id: "T1", label: "cooldown", tip: "Opened less than 15 minutes after a net-losing close." },
  { key: "t2", id: "T2", label: "size jump", tip: "Opening size at least 2× the median of the previous (up to 19) opening sizes; needs 5 earlier openings." },
  { key: "t3", id: "T3", label: "chase", tip: "chase_z > 2: trading hard in the direction of the last hour's move. Historical: SOL only, from May 2026." },
  { key: "t4", id: "T4", label: "no stop", tip: "No full stop created within 2 minutes of the open (before any other action)." },
  { key: "t5", id: "T5", label: "loss streak", tip: "At least 2 net-losing closes earlier the same day (trader's timezone; UTC for public wallets)." },
  { key: "t6", id: "T6", label: "vol high", tip: "The volatility bucket at the last completed hour was HIGH." },
  { key: "t7", id: "T7", label: "against trend", tip: "Long while the trend was down, or short while it was up." },
  { key: "t8", id: "T8", label: "extreme mood", tip: "Latest published Fear & Greed ≤ 30 or ≥ 71." },
];

const tri = (v: unknown) => (v === true ? <b>yes</b> : v === false ? <span className="muted">no</span> : <span className="pill unknown">unknown</span>);
// A tiny negative that rounds to zero prints without a sign (no "−$0.000000").
const money = (x: number | null | undefined, d = 2) =>
  x == null ? "unknown" : `${x < 0 && Number(Math.abs(x).toFixed(d)) > 0 ? "−" : ""}$${Math.abs(x).toFixed(d)}`;
const short = (s: string) => (s.length > 10 ? `${s.slice(0, 6)}…` : s);

/** Descriptive R (never tested): net PnL ÷ planned risk, when a stop existed at open. */
function rOf(e: Episode): number | null {
  if (e.stopAtOpen === null || e.netPnl === null || !(e.openPrice > 0)) return null;
  const planned = e.openingNotional * (Math.abs(e.openPrice - e.stopAtOpen) / e.openPrice) + roundTripFees(e.openingNotional);
  return planned > 0 ? e.netPnl / planned : null;
}

export function WalletPage() {
  const [d, setD] = useState<{ builtAt: number; results: WalletResult[] }>();
  const [err, setErr] = useState<string>();
  const [i, setI] = useState(0);
  const [open, setOpen] = useState<string>();
  useEffect(() => {
    getJson<typeof d>("/api/wallets").then(setD, (e) => setErr(String(e)));
  }, []);
  if (err) return <main><div className="card bad">{err}</div></main>;
  if (!d) return <main><div className="card">Loading wallets…</div></main>;
  const w = d.results[i]!;
  const eps = [...w.episodes].reverse();
  const closed = w.episodes.filter((e) => e.status !== "open");
  const known = closed.filter((e) => e.bad !== null);
  const h = w.history;
  const c = w.checks;

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>Wallet · episodes and facts · Stage 2</h2>
            <p className="sub" style={{ margin: 0 }}>Built {when(d.builtAt)} from Jupiter Perps transactions read through Helius. Public wallets are shown anonymised.</p>
          </div>
          <div className="seg">{d.results.map((r, k) => <button key={r.label} className={k === i ? "on" : ""} onClick={() => { setI(k); setOpen(undefined); }}>{r.label}</button>)}</div>
        </div>
      </div>

      {w.isOwner && (
        <div className="note">
          <b>Proof point: history shows exactly what was signed, and blocked actions are correctly absent.</b> The 8 Dec stop at $58 → cancelled and recreated at $55 (your pre-Tilt hold test) is on chain, as are the cancels.
          The later $55 → $52 move never appears: Tilt blocked it live, so Phantom never signed it and it never reached the chain.
        </div>
      )}

      <div className="card">
        <h2>What history we have</h2>
        <div className="grid4">
          <div className="stat"><div className="label">Transactions <Info text="Every transaction that touched one of this wallet's Jupiter position accounts, from the very first." /></div><div className="big">{h.txCount.toLocaleString()}</div><div className="small">{h.failed} failed (changed nothing) · {h.unreadable} unreadable</div></div>
          <div className="stat"><div className="label">History complete? <Info text="All position accounts paged back to their first signature, every transaction fetched, nothing capped." /></div><div className="big">{h.complete ? <span className="ok">yes</span> : <span className="bad">no</span>}</div><div className="small">{when(h.firstTx).slice(0, 10)} → {when(h.lastTx).slice(0, 10)}</div></div>
          <div className="stat"><div className="label">Episodes <Info text="One episode = first open → full close or liquidation, on one position account." /></div><div className="big">{w.episodes.length}</div><div className="small">{c.completeness.complete} with complete history · {closed.length} closed</div></div>
          <div className="stat"><div className="label">Bad outcomes <Info text="v3 primary outcome: lost half the collateral or more (net, after fees), or liquidated." /></div><div className="big">{known.filter((e) => e.bad).length} of {known.length}</div><div className="small">{closed.filter((e) => e.liquidated).length} liquidations · {known.filter((e) => e.anyLoss).length} with any net loss</div></div>
        </div>
        <h3>Position accounts with activity</h3>
        <table>
          <thead><tr><th>Market</th><th>Side</th><th>Collateral</th><th className="num">Signatures</th><th>Paged to first?</th><th>First → last</th></tr></thead>
          <tbody>
            {h.positions.filter((p) => p.signatures > 0).map((p) => (
              <tr key={p.address}><td>{p.asset}</td><td>{p.side}</td><td>{p.collateral}</td><td className="num">{p.signatures}</td><td>{p.complete ? "yes" : <span className="bad">no</span>}</td><td>{when(p.firstTime).slice(0, 10)} → {when(p.lastTime).slice(0, 10)}</td></tr>
            ))}
          </tbody>
        </table>
        {(h.notes.length > 0 || Object.keys(c.completeness.reasons).length > 0) && (
          <>
            <h3>Gaps</h3>
            <ul style={{ fontSize: 13, margin: 0 }}>
              {h.notes.map((n) => <li key={n}>{n}</li>)}
              {Object.entries(c.completeness.reasons).map(([r, k]) => <li key={r}>{k} episode(s): {r}</li>)}
            </ul>
          </>
        )}
        {c.crossCheck && (
          <p className="sub" style={{ marginTop: 10 }}>
            <b>Cross-check against the wallet's own signature list:</b> {c.crossCheck.walletSignatures} signatures, {c.crossCheck.perpsInWalletList} touch Jupiter Perps, <b>{c.crossCheck.missingFromPositions} missing</b> from the position-account history. {c.crossCheck.note}
          </p>
        )}
      </div>

      <div className="card">
        <h2>Checks</h2>
        <table>
          <tbody>
            <tr><td>PnL reconciliation <Info text="Our net PnL (paid out − collateral in) vs Jupiter's own event fields (signed pnlDelta − every fee), per closed episode." /></td>
              <td>{c.reconciliation.episodes} closed episodes · largest difference <b>{money(c.reconciliation.maxAbsResidual, 6)}</b> · Σ ours {money(c.reconciliation.sumNet)} vs Σ Jupiter {money(c.reconciliation.sumJupiter)}</td></tr>
            <tr><td>Entry price <Info text="Our tracked average entry vs the entry Jupiter reports on every reduce and close." /></td><td>{c.entryPrice.compared} compared · largest difference {pct(c.entryPrice.maxRelDiff, 4)}</td></tr>
            <tr><td>Collateral-only changes <Info text="Top-ups and withdrawals: they update the episode but never start one (and v3 has no lot ledger)." /></td><td>{c.collateralOnly.actions} actions · 0 new episodes from them</td></tr>
            <tr><td>Side flips <Info text="A close on one side and an open on the other side of the same market in one transaction: split into two episodes." /></td><td>{c.sideFlips.count}</td></tr>
            <tr><td>Stop / target operations</td><td>{Object.entries(c.stopOps).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Account value now <Info text="v3: wallet value (CoinGecko onchain balances) + perps equity (open positions at today's price). Needed for risk_pct, collateral_exposure_pct and day_loss_pct." /></h2>
        <div className="grid4">
          <div className="stat"><div className="label">Wallet (onchain balances)</div><div className="big">{money(w.accountValue.walletUsd)}</div></div>
          <div className="stat"><div className="label">Perps equity</div><div className="big">{money(w.accountValue.perpsEquityUsd)}</div></div>
          <div className="stat"><div className="label">Account value</div><div className="big">{money(w.accountValue.totalUsd)}</div><div className="small">{w.accountValue.why} · positions as of {when(w.accountValue.at)}</div></div>
          <div className="stat"><div className="label">"Today" means</div><div className="big" style={{ fontSize: 18 }}>{w.tzLabel}</div></div>
        </div>
        <p className="sub" style={{ marginTop: 8 }}>There is no historical account value, so risk_pct, collateral_exposure_pct and day_loss_pct are unknown for past episodes. They work live at the click. Past episodes show size_ratio and the day's realised PnL instead.</p>
      </div>

      <div className="card">
        <h2>T1–T8 at open: how often each condition held</h2>
        <table>
          <thead><tr><th>Test</th><th className="num">Yes</th><th className="num">No</th><th className="num">Unknown</th><th className="num">Bad when yes</th><th className="num">Bad when no</th></tr></thead>
          <tbody>
            {TESTS.map((t) => {
              const vals = closed.map((e) => w.facts[e.id]?.[t.key]);
              const y = closed.filter((e, k) => vals[k] === true);
              const n = closed.filter((e, k) => vals[k] === false);
              const badOf = (xs: Episode[]) => { const k = xs.filter((e) => e.bad !== null); return `${k.filter((e) => e.bad).length} of ${k.length}`; };
              return (
                <tr key={t.id}><td>{t.id} {t.label} <Info text={t.tip} /></td><td className="num">{y.length}</td><td className="num">{n.length}</td><td className="num">{vals.filter((v) => v == null).length}</td><td className="num">{badOf(y)}</td><td className="num">{badOf(n)}</td></tr>
              );
            })}
          </tbody>
        </table>
        <p className="sub" style={{ marginTop: 8 }}>Counts only. Testing whether a difference is beyond luck is Stage 3.</p>
      </div>

      <div className="card">
        <h2>Episodes ({eps.length}, newest first)</h2>
        <p className="sub">Click a row for its full timeline and the work behind every fact. "unknown" means the data can't say; it is never counted as 0 or "no".</p>
        <table>
          <thead>
            <tr>
              <th>Opened (UTC)</th><th>Market</th><th>Status</th><th className="num">Opening size</th><th className="num">Collateral <Info text="Everything deposited into the episode (initial + top-ups); withdrawals not subtracted." /></th>
              <th className="num">Net PnL</th><th className="num">Fees</th><th>Bad</th><th className="num">R <Info text="Descriptive only: net PnL ÷ planned risk, when a stop existed at open." /></th>
              {TESTS.map((t) => <th key={t.id} title={t.tip}>{t.id}</th>)}<th>Complete</th>
            </tr>
          </thead>
          <tbody>
            {eps.map((e) => {
              const f = w.facts[e.id]!;
              const r = rOf(e);
              return (
                <Fragment key={e.id}>
                  <tr onClick={() => setOpen(open === e.id ? undefined : e.id)} style={{ cursor: "pointer", background: open === e.id ? "var(--page)" : undefined }}>
                    <td>{when(e.openAt).slice(0, 16)}</td><td>{e.asset} {e.side}</td><td>{e.status}</td>
                    <td className="num">{money(e.openingNotional)}</td><td className="num">{money(e.collateral)}</td><td className="num">{money(e.netPnl)}</td><td className="num">{money(e.fees)}</td>
                    <td>{e.bad === null ? <span className="pill unknown">unknown</span> : e.bad ? <b className="bad">bad</b> : "ok"}</td><td className="num">{r === null ? "—" : num(r, 2)}</td>
                    {TESTS.map((t) => <td key={t.id}>{tri(f[t.key])}</td>)}
                    <td>{e.complete ? "yes" : <span className="bad" title={e.incompleteWhy.join("; ")}>no</span>}</td>
                  </tr>
                  {open === e.id && (
                    <tr><td colSpan={10 + TESTS.length}><EpisodeDetail e={e} f={f} /></td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}

function EpisodeDetail({ e, f }: { e: Episode; f: EpisodeFacts }) {
  type Line = { t: number; what: string; detail: string };
  const lines: Line[] = [
    ...e.actions.map((a) => ({
      t: a.t,
      what: a.type,
      detail: `${a.sizeDelta ? `size ${money(a.sizeDelta)} → ${money(a.sizeAfter)} · ` : ""}${a.collateralIn ? `collateral in ${money(a.collateralIn)} · ` : ""}${a.paidOut ? `paid out ${money(a.paidOut)} · ` : ""}price ${num(a.price, 4)} · fee ${money(a.feeUsd, 4)}${a.pnlDelta !== null ? ` · Jupiter PnL ${money(a.pnlDelta, 4)}` : ""}${a.unrealisedBefore !== null ? ` · unrealised before ${money(a.unrealisedBefore, 4)}` : ""}${a.byTrader ? "" : " · by keeper"} · tx ${short(a.signature)}`,
    })),
    ...e.stops.map((s) => ({
      t: s.t,
      what: `${s.kind} ${s.op}`,
      detail: `${s.prevTrigger !== null ? `$${s.prevTrigger} → ` : ""}${s.trigger !== null ? `$${s.trigger}` : ""}${s.full ? " (whole position)" : " (partial)"}${s.byTrader ? "" : " · by Jupiter's keeper"} · tx ${short(s.signature)}`,
    })),
  ].sort((a, b) => a.t - b.t);
  return (
    // Sticky and viewport-wide, so the detail stays readable while the wide table scrolls sideways.
    <div style={{ padding: "8px 4px", position: "sticky", left: 0, maxWidth: "calc(100vw - 110px)", whiteSpace: "normal" }}>
      <h3 style={{ marginTop: 0 }}>Timeline</h3>
      <table>
        <tbody>{lines.map((l, k) => <tr key={k}><td style={{ whiteSpace: "nowrap" }}>{when(l.t).slice(5, 16)}:{new Date(l.t).toISOString().slice(17, 19)}</td><td><b>{l.what}</b></td><td>{l.detail}</td></tr>)}</tbody>
      </table>
      {!e.complete && <p className="bad" style={{ fontSize: 13 }}>Incomplete: {e.incompleteWhy.join("; ")}. Facts that need complete history are unknown.</p>}
      <div className="grid4" style={{ marginTop: 10 }}>
        <div className="stat">
          <div className="label">Outcome</div>
          <div className="small">net {money(e.netPnl, 4)} = paid out {money(e.paidOut, 4)} − collateral {money(e.collateral, 4)}<br />Jupiter's own: {money(e.jupiterPnl, 4)} (difference {money(e.reconcileResidual, 6)})<br />bad if ≤ −0.5 × collateral = {money(-0.5 * e.collateral, 4)} or liquidated → <b>{e.bad === null ? "unknown" : e.bad ? "bad" : "ok"}</b>{e.netPnlWhy ? ` (${e.netPnlWhy})` : ""}</div>
        </div>
        <div className="stat">
          <div className="label">T1 cooldown · T5 streak</div>
          <div className="small">minutes since last losing close: {f.cooldownMin === null ? "none known" : num(f.cooldownMin, 1)} → T1 {String(f.t1)}<br />net-losing closes earlier today: {f.lossesToday ?? "unknown"} · today's realised {money(f.realisedTodayUsd)} → T5 {String(f.t5)}</div>
        </div>
        <div className="stat">
          <div className="label">T2 size</div>
          <div className="small">opening size {money(e.openingNotional)} ÷ median {money(f.sizeRef.median)} of the previous {f.sizeRef.n} = {num(f.sizeRatio, 2)} → T2 {String(f.t2)}</div>
        </div>
        <div className="stat">
          <div className="label">T3 chase</div>
          <div className="small">
            {f.chase.z === null ? f.chase.why : <>side × ln({num(f.chase.pNow?.price, 4)} ÷ {num(f.chase.p60?.price, 4)}) ÷ σ {pct(f.chase.sigma, 3)} = <b>{num(f.chase.z, 2)}</b></>} → T3 {String(f.t3)}
            <br /><span className="muted">SOL from Orca SOL/USDC 1-min candles (GeckoTerminal via CoinGecko); ETH/BTC: no reliable historical source, null by spec.</span>
          </div>
        </div>
        <div className="stat">
          <div className="label">T6–T8 market at the last completed hour</div>
          <div className="small">volatility <Pill v={f.vol} /> ({num(f.volPct, 1)}th pct) · trend <Pill v={f.trend} /> (z {num(f.z, 2)}) · Fear &amp; Greed {f.fg ?? "unknown"}</div>
        </div>
        <div className="stat">
          <div className="label">Stop discipline (rules, not tested)</div>
          <div className="small">
            stop at open: {e.stopAtOpen === null ? "none" : `$${e.stopAtOpen}`} → T4 no-stop {String(f.t4)}<br />
            stop widened while underwater: {String(f.stopWidenedUnderwater)}{f.stopWideningDetail.map((d) => ` ($${d.from}→$${d.to}, mark ${num(d.mark, 3)} vs entry, underwater ${String(d.underwater)})`).join("")}<br />
            added to a loser: {String(f.addedToLoser)}
          </div>
        </div>
      </div>
      <Work title="Raw facts JSON">
        <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{JSON.stringify(f, null, 1)}</pre>
      </Work>
    </div>
  );
}
