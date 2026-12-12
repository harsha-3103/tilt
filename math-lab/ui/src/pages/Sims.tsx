import { useEffect, useState } from "react";
import { TESTS } from "../../../src/core/discovery/engine";
import type { NullParams, NullRun, PlantedCell, StressParams } from "../../../src/core/discovery/sim";
import { getJson, Info, num, pct } from "../bits";

interface Sims {
  builtAt: number;
  settings: { histories: number; plantedHistories: number; B: number; stressPhi: number; plantPrevalence: number; template: string };
  template: { episodes: number; baseBad: number; prevalence: number[]; acLabel: (number | null)[]; acOutcome: number };
  nullPar: NullParams;
  stressPar: StressParams;
  null: NullRun;
  stress: NullRun;
  descriptiveOnly: string[];
  planted: PlantedCell[];
}

const verdict = (pass: boolean | null) => (pass === null ? <span className="muted">couldn't check</span> : pass ? <span className="ok">pass</span> : <span className="bad">fail</span>);

function RateTable({ run, gate }: { run: NullRun; gate: boolean }) {
  return (
    <table>
      <thead>
        <tr><th>Test</th><th className="num">Histories where testable</th><th className="num">p ≤ 0.05 <Info text="Share of testable null histories with a raw permutation p ≤ 0.05. Nominal is 5%; the limit adds 2 standard errors of Monte Carlo noise." /></th><th className="num">Limit</th><th>{gate ? "Verdict" : "Within limit?"}</th><th className="num">Labelled "pattern" <Info text="Share of ALL histories where this test got the full pattern label (BH, stability and every other gate)." /></th></tr>
      </thead>
      <tbody>
        {run.tests.map((t) => (
          <tr key={t.id}><td>{t.id} {TESTS.find((x) => x.id === t.id)!.name}</td><td className="num">{t.testable.toLocaleString()}</td><td className="num">{t.rawRate === null ? "n/a" : pct(t.rawRate)}</td><td className="num">{t.limit === null ? "n/a" : pct(t.limit)}</td><td>{verdict(t.pass)}</td><td className="num">{pct(t.patternRate)}</td></tr>
        ))}
        <tr><td colSpan={5}><b>Any of the 8 labelled "pattern"</b> (target ≤ q = 10%)</td><td className="num"><b className={run.anyPatternRate <= 0.1 ? "ok" : "bad"}>{pct(run.anyPatternRate)}</b></td></tr>
      </tbody>
    </table>
  );
}

export function SimsPage() {
  const [s, setS] = useState<Sims>();
  const [err, setErr] = useState<string>();
  useEffect(() => {
    getJson<Sims>("/api/sims").then(setS, (e) => setErr(String(e)));
  }, []);
  if (err) return <main><div className="card bad">{err}</div></main>;
  if (!s) return <main><div className="card">Loading…</div></main>;
  const t = s.template;
  return (
    <main>
      <div className="card">
        <h2>Simulations · can the engine be fooled? · Stage 3</h2>
        <p className="sub" style={{ margin: 0 }}>
          Fake histories with Wallet A's real structure ({t.episodes} closed episodes, its weeks, sessions and which facts were unknown), {s.settings.histories.toLocaleString()} per run, {s.settings.B} shuffles each. Reproducible: every run uses fixed seeds.
        </p>
      </div>

      <div className="card">
        <h2>1 · Null: no link between the situation and the outcome <Info text="Labels and outcomes are each autocorrelated within the week (AR(1)), but generated independently. Any 'finding' here is a false positive. This run decides which tests stay descriptive only." /></h2>
        <p className="sub">This decides the gate. A test whose false-positive rate is above the limit, or that couldn't be checked, can never become a "pattern" on a real wallet. <b>Descriptive only: {s.descriptiveOnly.join(", ") || "none"}.</b></p>
        <RateTable run={s.null} gate />
      </div>

      <div className="card">
        <h2>2 · Within-week confounding stress test (informational, does not gate) <Info text="One shared within-week 'regime' series (AR(1), φ = 0.9) raises both the chance a label is on and the chance of a bad outcome. Within a week labels are then NOT exchangeable, which breaks the permutation test's assumption. Shows how badly a shared drift could fool it." /></h2>
        <p className="sub">If a stretch of the week both makes a situation more common and makes losses more common, the luck check can't tell that apart from a real effect. Read these rates as a warning about what the engine cannot rule out, not as a verdict. T3, T6 and T7 get no loading on the shared regime (calibration below), so this test says nothing about them.</p>
        <RateTable run={s.stress} gate={false} />
      </div>

      <div className="card">
        <h2>3 · Planted effect: does it find a real one?</h2>
        <p className="sub">The in-group's bad rate is set higher than the rest by +20 points (and +30 at two sizes), with {pct(s.settings.plantPrevalence, 0)} of episodes in the group, noise from the null generator, and the other 7 tests null. {s.settings.plantedHistories} histories per row, each a random stretch of Wallet A's real structure.</p>
        <table>
          <thead><tr><th className="num">Episodes</th><th className="num">Effect</th><th className="num">Labelled "pattern" (power)</th><th className="num">At least "early sign"</th><th className="num">Right direction (T &gt; 0)</th><th className="num">Testable</th></tr></thead>
          <tbody>{s.planted.map((c) => <tr key={`${c.size}-${c.delta}`}><td className="num">{c.size}</td><td className="num">+{(c.delta * 100).toFixed(0)} pts</td><td className="num"><b>{pct(c.power)}</b></td><td className="num">{pct(c.earlyOrBetter)}</td><td className="num">{pct(c.direction)}</td><td className="num">{pct(c.testable)}</td></tr>)}</tbody>
        </table>
      </div>

      <div className="card">
        <h2>Calibration to Wallet A</h2>
        <p className="sub">The autocorrelation strength is tuned so the fake labels and outcomes repeat from one episode to the next (in the same week) as often as Wallet A's do. T6–T8 are held fixed within a session by design; for T6 and T7 that alone already repeats more than Wallet A does, so their extra AR(1) strength is 0 and they come out stickier than real. T4 has no "no" episodes in Wallet A, so it can't be simulated from Wallet A at all.</p>
        <table>
          <thead><tr><th>Series</th><th className="num">Share "yes"</th><th className="num">Wallet A lag-1 autocorrelation</th><th className="num">AR(1) φ (null)</th><th className="num">Generator achieves</th><th className="num">Stress loading on shared regime</th></tr></thead>
          <tbody>
            {TESTS.map((x, k) => (
              <tr key={x.id}><td>{x.id} {x.name}{k >= 5 ? " (session-fixed)" : ""}</td><td className="num">{pct(t.prevalence[k])}</td><td className="num">{num(t.acLabel[k])}</td><td className="num">{num(s.nullPar.phiLabel[k])}</td><td className="num">{num(s.nullPar.achievedLabel[k])}</td><td className="num">{num(s.stressPar.wLabel[k])}</td></tr>
            ))}
            <tr><td><b>Outcome (bad)</b></td><td className="num">{pct(t.baseBad)}</td><td className="num">{num(t.acOutcome)}</td><td className="num">{num(s.nullPar.phiOutcome)}</td><td className="num">{num(s.nullPar.achievedOutcome)}</td><td className="num">{num(s.stressPar.wOutcome)}</td></tr>
          </tbody>
        </table>
      </div>
    </main>
  );
}
