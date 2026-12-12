// pnpm stage3: simulations (calibrated on Wallet A) → per-test gate → the 8-test engine on all wallets.
// Writes .cache/results/sims.json and .cache/results/discovery.json. No API calls.
import { readJson, writeJson } from "../src/data/cache";
import { rowsOf, runDiscovery, TESTS, type TestId } from "../src/core/discovery/engine";
import { calibrateNull, calibrateStress, nullHistory, runNull, runPlanted, stressHistory, templateOf, B_SIM, STRESS_PHI, PLANT_PREVALENCE } from "../src/core/discovery/sim";
import type { WalletResult } from "../src/report/wallet";

const N_NULL = 1000;
const N_PLANT = 500;
const t0 = Date.now();
const w = readJson<{ results: WalletResult[] }>("results/wallets.json");
if (!w) throw new Error("run pnpm stage2 first");
const A = w.results.find((r) => r.label === "Wallet A")!;

const tpl = templateOf(rowsOf(A.episodes, A.facts));
const nullPar = calibrateNull(tpl);
const stressPar = calibrateStress(tpl);
console.log("Wallet A template:", tpl.rows.length, "closed episodes; base bad rate", tpl.baseBad.toFixed(3));
TESTS.forEach((t, k) =>
  console.log(`  ${t.id} prevalence ${tpl.prevalence[k]!.toFixed(2)} · label lag-1 target ${tpl.acLabel[k]?.toFixed(2) ?? "n/a"} → φ ${nullPar.phiLabel[k]!.toFixed(2)} (achieved ${nullPar.achievedLabel[k]!.toFixed(2)}) · stress loading ${stressPar.wLabel[k]!.toFixed(2)}`),
);
console.log(`  outcome lag-1 target ${tpl.acOutcome.toFixed(2)} → φ ${nullPar.phiOutcome.toFixed(2)} (achieved ${nullPar.achievedOutcome.toFixed(2)}) · stress loading ${stressPar.wOutcome.toFixed(2)}`);

const nullRun = runNull(N_NULL, (r) => nullHistory(tpl, nullPar, r), 100_000);
const stressRun = runNull(N_NULL, (r) => stressHistory(tpl, stressPar, r), 200_000);
const show = (name: string, run: typeof nullRun) => {
  console.log(`\n${name}: ${run.histories} histories; any "pattern" in ${(run.anyPatternRate * 100).toFixed(1)}% (family target ≤ 10%)`);
  for (const t of run.tests)
    console.log(`  ${t.id}: testable ${t.testable} · p ≤ 0.05 in ${t.rawRate === null ? "n/a" : (t.rawRate * 100).toFixed(1) + "%"} (limit ${t.limit === null ? "n/a" : (t.limit * 100).toFixed(1) + "%"}) → ${t.pass === null ? "couldn't check" : t.pass ? "pass" : "FAIL"} · pattern ${(t.patternRate * 100).toFixed(1)}%`);
};
show("NULL (gates the tests)", nullRun);
show("STRESS: within-week confounding (informational, does not gate)", stressRun);

// A test that failed the null, or couldn't be checked in Wallet A's structure, stays descriptive only.
const descriptiveOnly = new Set<TestId>(nullRun.tests.filter((t) => t.pass !== true).map((t) => t.id));
console.log("\ndescriptive only:", [...descriptiveOnly].join(", ") || "none");

const planted = [
  ...[20, 50, 100, 300].map((n) => runPlanted(tpl, nullPar, n, 0.2, N_PLANT, 300_000 + n * 1000)),
  ...[50, 100].map((n) => runPlanted(tpl, nullPar, n, 0.3, N_PLANT, 400_000 + n * 1000)),
];
console.log("\nPLANTED (prevalence 25%):");
for (const c of planted)
  console.log(`  +${c.delta.toFixed(2)} at ${c.size}: pattern ${(c.power * 100).toFixed(1)}% · ≥ early sign ${(c.earlyOrBetter * 100).toFixed(1)}% · right direction ${(c.direction * 100).toFixed(1)}% · testable ${(c.testable * 100).toFixed(1)}%`);

writeJson("results/sims.json", {
  builtAt: Date.now(),
  settings: { histories: N_NULL, plantedHistories: N_PLANT, B: B_SIM, stressPhi: STRESS_PHI, plantPrevalence: PLANT_PREVALENCE, template: "Wallet A" },
  template: { episodes: tpl.rows.length, baseBad: tpl.baseBad, prevalence: tpl.prevalence, acLabel: tpl.acLabel, acOutcome: tpl.acOutcome },
  nullPar,
  stressPar,
  null: nullRun,
  stress: stressRun,
  descriptiveOnly: [...descriptiveOnly],
  planted,
});

const discovery = w.results.map((r) => ({ label: r.label, isOwner: r.isOwner, result: runDiscovery(r.episodes, r.facts, { seed: 7, descriptiveOnly }) }));
for (const d of discovery) {
  console.log(`\n== ${d.label}: ${d.result.closedKnown} closed, ${d.result.badTotal} bad, p0 ${d.result.p0.toFixed(3)}, ${d.result.sessions} sessions, ${d.result.weeks} weeks`);
  for (const t of d.result.tests) {
    const c = t.coach;
    console.log(`  ${c.test_id} ${c.label.padEnd(15)} in ${c.bad_in}/${c.n_in} out ${c.bad_out}/${c.n_out} · score ${c.comparison_score?.toFixed(2) ?? "—"} · p ${c.p?.toFixed(4) ?? "—"} · BH ${c.bh_pass} · stable ${c.stable_halves}`);
  }
}
writeJson("results/discovery.json", { builtAt: Date.now(), descriptiveOnly: [...descriptiveOnly], wallets: discovery });
console.log(`\n${((Date.now() - t0) / 1000).toFixed(1)} s, 0 API calls`);
