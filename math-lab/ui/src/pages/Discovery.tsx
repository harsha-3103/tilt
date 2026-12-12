import { Fragment, useEffect, useState } from "react";
import type { DiscoveryResult, Label, TestResult } from "../../../src/core/discovery/engine";
import { getJson, Info, num, pct, Work } from "../bits";

interface Data {
  builtAt: number;
  descriptiveOnly: string[];
  wallets: { label: string; isOwner: boolean; result: DiscoveryResult }[];
}

const LABEL_STYLE: Record<Label, string> = { "not enough data": "unknown", "early sign": "", pattern: "high" };
export const LabelPill = ({ v }: { v: Label }) => <span className={`pill ${LABEL_STYLE[v]}`}>{v}</span>;
const rate = (x: number, n: number) => (n ? `${x} of ${n} (${pct(x / n, 0)})` : "none");

export function DiscoveryPage() {
  const [d, setD] = useState<Data>();
  const [err, setErr] = useState<string>();
  const [i, setI] = useState(1); // Wallet A is the main case study
  const [open, setOpen] = useState<string>();
  useEffect(() => {
    getJson<Data>("/api/discovery").then(setD, (e) => setErr(String(e)));
  }, []);
  if (err) return <main><div className="card bad">{err}</div></main>;
  if (!d) return <main><div className="card">Loading…</div></main>;
  const w = d.wallets[Math.min(i, d.wallets.length - 1)]!;
  const r = w.result;
  const patterns = r.tests.filter((t) => t.coach.label === "pattern").length;

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>Discovery · the 8 tests · Stage 3</h2>
            <p className="sub" style={{ margin: 0 }}>Does a situation at open go with more bad outcomes for this trader? Bad = lost half the collateral or more, or liquidated. Observational, from the trader's own history; never a prediction.</p>
          </div>
          <div className="seg">{d.wallets.map((x, k) => <button key={x.label} className={k === i ? "on" : ""} onClick={() => { setI(k); setOpen(undefined); }}>{x.label}</button>)}</div>
        </div>
      </div>

      <div className="card">
        <div className="grid4">
          <div className="stat"><div className="label">Closed episodes <Info text="Episodes with a known outcome. Open or incomplete ones sit out." /></div><div className="big">{r.closedKnown}</div><div className="small">{r.badTotal} bad · {r.sessions} sessions · {r.weeks} weeks</div></div>
          <div className="stat"><div className="label">Base rate p0 <Info text="(bad + 0.5) ÷ (episodes + 1): the trader's own bad-outcome rate, smoothed so it's never exactly 0 or 1. Both groups are shrunk toward it with weight m = 10." /></div><div className="big">{pct(r.p0)}</div><div className="small">({r.badTotal} + 0.5) ÷ ({r.closedKnown} + 1)</div></div>
          <div className="stat"><div className="label">Patterns found</div><div className="big">{patterns}</div><div className="small">of 8 tests · luck check B = {r.B.toLocaleString()} shuffles</div></div>
          <div className="stat"><div className="label">Descriptive only <Info text="Tests that failed the null simulation (or couldn't be checked in it) can never become a pattern. See the Simulations page." /></div><div className="big" style={{ fontSize: 22 }}>{d.descriptiveOnly.join(", ") || "none"}</div><div className="small">from 1,000 simulated null histories</div></div>
        </div>
      </div>

      <div className="card">
        <h2>The 8 tests</h2>
        <p className="sub">Click a row for the gate-by-gate reasoning and the coach JSON.</p>
        <table>
          <thead>
            <tr>
              <th>Test</th><th>Label</th>
              <th className="num">Bad when yes <Info text="Observed: bad episodes ÷ episodes where the condition held at open." /></th>
              <th className="num">Bad otherwise</th>
              <th className="num">Shrunk yes / no <Info text="(bad + 10·p0) ÷ (n + 10). Small groups are pulled toward the trader's base rate." /></th>
              <th className="num">Comparison score <Info text="P(θ_yes > θ_no) from the two shrunk Beta posteriors. A ranking score, not a calibrated probability." /></th>
              <th className="num">p <Info text="One-sided week-stratified permutation test (labels shuffled only within the same calendar week). Shown only when the test is testable." /></th>
              <th>BH</th><th>Both halves</th>
            </tr>
          </thead>
          <tbody>
            {r.tests.map((t) => (
              <Fragment key={t.coach.test_id}>
                <tr onClick={() => setOpen(open === t.coach.test_id ? undefined : t.coach.test_id)} style={{ cursor: "pointer", background: open === t.coach.test_id ? "var(--page)" : undefined }}>
                  <td><b>{t.coach.test_id}</b> {t.coach.condition}</td>
                  <td><LabelPill v={t.coach.label} /></td>
                  <td className="num">{rate(t.coach.bad_in, t.coach.n_in)}</td>
                  <td className="num">{rate(t.coach.bad_out, t.coach.n_out)}</td>
                  <td className="num">{pct(t.coach.shrunk_in)} / {pct(t.coach.shrunk_out)}</td>
                  <td className="num">{t.coach.comparison_score === null ? <span className="muted">n/a</span> : num(t.coach.comparison_score)}</td>
                  <td className="num">{t.coach.p === null ? <span className="muted" title={t.untestableWhy ?? ""}>untestable</span> : t.coach.p.toFixed(4)}</td>
                  <td>{t.coach.bh_pass ? <span className="ok">pass</span> : "no"}</td>
                  <td>{t.coach.stable_halves === null ? <span className="muted">can't judge</span> : t.coach.stable_halves ? "same" : "no"}</td>
                </tr>
                {open === t.coach.test_id && <tr><td colSpan={9}><Detail t={t} total={r.closedKnown} /></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>What the coach would say</h2>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.55 }}>
          {r.tests.map((t) => <li key={t.coach.test_id}><b>{t.coach.test_id}</b> <LabelPill v={t.coach.label} /> {t.coach.sentence}</li>)}
        </ul>
        <p className="sub" style={{ marginTop: 10 }}>Template sentences only restate the counts. "Early sign" never comes with a rule suggestion; a "pattern" suggests a remind-level rule, unticked (pre-ticked only with ≥ 50 episodes).</p>
      </div>
    </main>
  );
}

function Detail({ t, total }: { t: TestResult; total: number }) {
  return (
    <div style={{ padding: "8px 4px", position: "sticky", left: 0, maxWidth: "calc(100vw - 110px)", whiteSpace: "normal" }}>
      <h3 style={{ marginTop: 0 }}>Gates for "pattern"</h3>
      <table>
        <tbody>
          <tr><td>≥ 5 in the group (else "not enough data")</td><td>{t.coach.n_in >= 5 ? <span className="ok">pass</span> : <span className="bad">no</span>}</td><td>{t.coach.n_in} in the group</td></tr>
          {t.gates.map((g) => <tr key={g.name}><td>{g.name}</td><td>{g.pass ? <span className="ok">pass</span> : <span className="bad">no</span>}</td><td>{g.detail}</td></tr>)}
        </tbody>
      </table>
      <div className="grid4" style={{ marginTop: 10 }}>
        <div className="stat"><div className="label">Eligible</div><div className="small">{t.eligible} closed episodes had a known value for this condition; {t.nullLabels} were unknown and sat out.</div></div>
        <div className="stat"><div className="label">Luck check</div><div className="small">{t.perm ? <>T = {num((t.tObs ?? 0) * 100, 1)} points · {t.perm.B.toLocaleString()} within-week shuffles · {t.perm.informativeWeeks} informative of {t.perm.weeks} weeks · {t.perm.weeksBySession} weeks shuffled by whole session · p = (1 + hits) ÷ (B + 1) = {t.perm.p.toFixed(4)}</> : t.untestableWhy}</div></div>
        <div className="stat"><div className="label">Chronological halves</div><div className="small">{t.halves ? <>first: T {t.halves.first.t === null ? "n/a" : num(t.halves.first.t * 100, 1) + " pts"} ({t.halves.first.nIn} in) · second: T {t.halves.second.t === null ? "n/a" : num(t.halves.second.t * 100, 1) + " pts"} ({t.halves.second.nIn} in)</> : "n/a"}</div></div>
        <div className="stat"><div className="label">Suggestion</div><div className="small">{t.coach.suggestion ? `remind-level rule, ${t.coach.suggestion.preTicked ? "pre-ticked" : "unticked"} (${total} episodes)` : "none: only a pattern suggests a rule"}</div></div>
      </div>
      <Work title="Coach JSON">
        <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{JSON.stringify(t.coach, null, 1)}</pre>
      </Work>
    </div>
  );
}
