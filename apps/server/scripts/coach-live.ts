// OPT-IN live check of the coach against the REAL Anthropic API (costs a few cents).
//   pnpm --filter @tilt/server coach:live            asks the demo trader's coach 3 questions
//   pnpm --filter @tilt/server coach:live "question" asks one question
// Needs ANTHROPIC_API_KEY in the environment (or .env). Prints the replies, the cards' readbacks
// and one usage line per call. Never prints the key. Tests never run this.
import { randomUUID } from "node:crypto";
import type { Findings } from "@tilt/core";
import DEMO_FINDINGS from "@tilt/core/demo/findings.json";
import DEMO_SNAPSHOT from "@tilt/core/demo/snapshot.json";
import { DEMO_PAGE_RULES } from "@tilt/core/demo-rules";
import { loadEnv } from "../src/env";
import { runTurn } from "../src/coach/coach";
import { buildContext } from "../src/coach/context";
import { coachModelFromEnv } from "../src/coach/model";

loadEnv();
const model = coachModelFromEnv();
if (!model) {
  console.error("ANTHROPIC_API_KEY is not set: nothing to check. (Set it in .env or the shell, then run again.)");
  process.exit(1);
}

const weather = Object.fromEntries(Object.entries(DEMO_SNAPSHOT.assets).map(([s, a]) => [s, { price: a.price, hourAt: a.hourAt, volatility: a.volatility, trend: a.trend, mood: a.mood }]));
const context = buildContext({ findings: DEMO_FINDINGS.findings as unknown as Findings, rules: DEMO_PAGE_RULES, weather, declarations: {} });
const questions = process.argv.slice(2).length ? [process.argv.slice(2).join(" ")] : ["Explain my record", "Block me above 10x leverage", "Stop me trading on Fridays"];

for (const q of questions) {
  const t0 = Date.now();
  const r = await runTurn({ model, route: "demo", context, history: [], userText: q, activeRules: DEMO_PAGE_RULES, newId: randomUUID });
  console.log(`\n=== ${q}  (${Date.now() - t0} ms, model ${model.name})`);
  if (r.resting) {
    console.log("RESTING: the call failed (key, credit, timeout or refusal). Check the error line above.");
    continue;
  }
  console.log(r.reply);
  for (const c of r.cards) console.log(`  [card ${c.kind}] ${c.oldReadback ? `${c.oldReadback} -> ` : ""}${c.readbacks[c.selected]}  options: ${c.options.join("/")}${c.capped ? " (capped)" : ""}`);
  for (const m of r.cantTrack) console.log(`  [can't track] ${m.wish}${m.closestFact ? ` (closest: ${m.closestFact})` : ""}`);
  if (r.guard.retried) console.log(`  [guard] retried; removed ${r.guard.removed.length} sentence(s)`);
}
