import { useEffect, useState } from "react";
import { getJson, when } from "../bits";

interface VitestJson {
  numPassedTests?: number;
  numFailedTests?: number;
  numTotalTests?: number;
  testResults?: { name: string; assertionResults: { ancestorTitles: string[]; title: string; status: string }[] }[];
  error?: string;
}

/** SPEC-MAP.md rows: | Spec section | What | Code | Tests (describe blocks, ";"-separated) | Stage |. */
function parseMap(md: string) {
  return md
    .split("\n")
    .filter((l) => l.startsWith("|") && !l.startsWith("| ---") && !l.startsWith("| Spec section"))
    .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
    .filter((c) => c.length >= 5);
}

export function SpecPage() {
  const [d, setD] = useState<{ markdown: string; tests: VitestJson; testedAt: number }>();
  const [busy, setBusy] = useState(false);
  const load = (rerun = false) => {
    setBusy(true);
    getJson<typeof d>(`/api/spec-map${rerun ? "?rerun=1" : ""}`).then((x) => { setD(x); setBusy(false); });
  };
  useEffect(() => load(), []);
  if (!d) return <main><div className="card">Running the test suite…</div></main>;
  const all = (d.tests.testResults ?? []).flatMap((f) => f.assertionResults);
  const status = (describe: string) => {
    const hits = all.filter((a) => a.ancestorTitles[0]?.startsWith(describe));
    return { n: hits.length, pass: hits.filter((h) => h.status === "passed").length };
  };
  const rows = parseMap(d.markdown);
  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>Spec coverage</h2>
            <p className="sub" style={{ margin: 0 }}>
              Every spec section → the function that implements it → the tests that prove it. Tests run live: {d.tests.numPassedTests ?? 0} passed, {d.tests.numFailedTests ?? 0} failed of {d.tests.numTotalTests ?? 0} (run {when(d.testedAt)}).
            </p>
          </div>
          <button onClick={() => load(true)} disabled={busy}>{busy ? "running…" : "Re-run tests"}</button>
        </div>
        {d.tests.error && <p className="bad">{d.tests.error}</p>}
      </div>
      <div className="card">
        <table>
          <thead><tr><th>Spec section</th><th>What</th><th>Code</th><th>Tests</th><th>Stage</th></tr></thead>
          <tbody>
            {rows.map((c, i) => {
              const tests = c[3]!.split(";").map((s) => s.trim()).filter(Boolean).filter((s) => s !== "—");
              return (
                <tr key={i}>
                  <td>{c[0]}</td><td>{c[1]}</td><td className="mono">{c[2]}</td>
                  <td>
                    {tests.length === 0 ? <span className="muted">not yet</span> : tests.map((t) => {
                      const s = status(t);
                      const ok = s.n > 0 && s.pass === s.n;
                      return <div key={t}><span className={ok ? "ok" : "bad"}>{ok ? "✓" : "✗"}</span> {t} <span className="muted">({s.pass}/{s.n})</span></div>;
                    })}
                  </td>
                  <td>{c[4]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
