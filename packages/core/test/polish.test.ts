// Safety-polish checks: findings wording, the severe-loss outcome in the findings JSON, fact categories,
// and the popup's freshness re-check.
import { describe, expect, it } from "vitest";
import { FACT_CATEGORIES, FACTS, factsByCategory, type FactId } from "../src/facts/catalog";
import { FINDING_TAIL, SEVERE_LOSS_DEFINITION, TESTS, sentence } from "../src/engine/record/engine";
import { freshnessNow, type AssetFreshness } from "../src/freshness";
import { findingBadge, DESCRIPTIVE_ONLY, OBSERVATION_ONLY_NOTE } from "../src/engine/findings";

const T1 = TESTS[0]!;
const T4 = TESTS[3]!;
const T5 = TESTS[4]!;
const say = (label: "not enough data" | "early sign" | "pattern", si: number, ni: number, so: number, no: number) =>
  sentence(T1, { label, severe_loss_in: si, n_in: ni, severe_loss_out: so, n_out: no });

describe("findings wording", () => {
  const all = [
    say("not enough data", 1, 3, 10, 40),
    say("early sign", 0, 9, 5, 40), // the group did better: reverse link
    say("early sign", 2, 10, 8, 40), // same rate
    say("early sign", 4, 9, 10, 60),
    say("pattern", 6, 12, 10, 80),
    sentence(T1, { label: "early sign", severe_loss_in: 3, n_in: 9, severe_loss_out: 0, n_out: 0 }),
  ];

  it("every finding ends with the same tail, and none says 'cause'", () => {
    for (const s of all) {
      expect(s.endsWith(FINDING_TAIL)).toBe(true);
      expect(s).not.toMatch(/caus/i);
    }
    expect(FINDING_TAIL).toBe("An observation from your history, not proof.");
  });

  it("counts sit next to every rate", () => {
    expect(say("early sign", 4, 9, 10, 60)).toContain("4 of 9 trades (44%)");
    expect(say("early sign", 4, 9, 10, 60)).toContain("10 of 60 trades (17%)");
  });

  it("a higher rate is 'associated with … in your history'", () => {
    expect(say("early sign", 4, 9, 10, 60)).toMatch(/in your history this is associated with more severe-loss outcomes/);
    expect(say("pattern", 6, 12, 10, 80)).toMatch(/In your history this is associated with more severe-loss outcomes/);
  });

  it("no link or a reverse link is neutral: never 'associated with more', never a warning", () => {
    for (const s of [say("early sign", 0, 9, 5, 40), say("early sign", 2, 10, 8, 40)]) {
      expect(s).toMatch(/no link to report/);
      expect(s).not.toMatch(/associated with more|Early sign|Pattern|warning/i);
    }
  });

  it("the outcome is defined word for word", () => {
    expect(SEVERE_LOSS_DEFINITION).toBe("lost at least 50% of the collateral committed, or liquidated");
    expect(say("early sign", 4, 9, 10, 60)).toContain(`severe-loss outcome (${SEVERE_LOSS_DEFINITION})`);
  });

  it("day_loss_pct is labelled as daily trading damage (realised)", () => {
    expect(FACTS.day_loss_pct.label).toBe("Daily trading damage (realised)");
  });
});

describe("fact categories", () => {
  it("every fact has one of the six categories", () => {
    for (const id of Object.keys(FACTS) as FactId[]) expect(FACT_CATEGORIES).toContain(FACTS[id].category);
    expect([...FACT_CATEGORIES]).toEqual(["Timing", "Exposure", "Momentum", "Discipline", "Drawdown", "Market"]);
  });
  it("grouping keeps every listed fact exactly once, in category order", () => {
    const groups = factsByCategory((f) => !f.legacy);
    const listed = groups.flatMap((g) => g.facts.map((f) => f.id));
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual((Object.keys(FACTS) as FactId[]).filter((id) => !FACTS[id].legacy).sort());
    expect(groups.map((g) => g.category)).toEqual(FACT_CATEGORIES.filter((c) => groups.some((g) => g.category === c)));
    expect(groups.find((g) => g.category === "Drawdown")!.facts.map((f) => f.id)).toEqual(["day_loss_pct"]);
  });
});

describe("freshness re-check in the popup (server's limits, re-applied at display time)", () => {
  const T = 1_000_000_000;
  const f: AssetFreshness = {
    updatedAt: T,
    source: "CoinGecko",
    status: "usable",
    parts: { price: { at: T, limitMs: 180_000, ok: true }, weather: { at: T - 3_600_000, limitMs: 3 * 3_600_000, ok: true } },
  };
  it("usable until the price passes its limit, then stale (exactly at the limit is still usable)", () => {
    expect(freshnessNow(f, T + 180_000).status).toBe("usable");
    const later = freshnessNow(f, T + 180_001);
    expect(later.status).toBe("stale");
    expect(later.reason).toMatch(/price too old/);
  });
  it("no data at all stays unavailable", () => {
    const none: AssetFreshness = { source: "CoinGecko", status: "unavailable", parts: { price: { limitMs: 180_000, ok: false }, weather: { limitMs: 10_800_000, ok: false } } };
    expect(freshnessNow(none, T).status).toBe("unavailable");
  });
});

// The badge and the sentence must never disagree: each badge maps to exactly one sentence branch.
describe("finding badge matches the sentence", () => {
  const SAYS: Record<string, RegExp> = {
    "not enough data": /not enough to say anything yet/,
    "nothing to compare": /nothing to compare them with/,
    "no link": /no link to report/,
    "early sign": /Early sign:/,
    pattern: /held up under the luck check/,
  };
  const labels = ["not enough data", "early sign", "pattern"] as const;

  it("on every label × count combination (reverse, flat, worse, no comparison)", () => {
    let n = 0;
    for (const label of labels)
      for (const [si, ni, so, no] of [[0, 9, 5, 40], [2, 10, 8, 40], [4, 9, 10, 60], [6, 12, 10, 80], [3, 9, 0, 0], [1, 3, 10, 40], [5, 5, 0, 20], [0, 8, 0, 30]] as const) {
        const c = { id: "T1" as const, label, severe_loss_in: si, n_in: ni, severe_loss_out: so, n_out: no };
        const badge = findingBadge(c);
        const s = sentence(T1, c);
        expect(s, `${badge}: ${s}`).toMatch(SAYS[badge]!);
        // and no other branch's words
        for (const [b, re] of Object.entries(SAYS)) if (b !== badge) expect(s).not.toMatch(re);
        n++;
      }
    expect(n).toBe(24);
  });

  it("T4 and T5 say 'observation only' in both badge and sentence, never 'early sign' or 'pattern'", () => {
    expect(DESCRIPTIVE_ONLY).toEqual(["T4", "T5"]);
    for (const t of [T4, T5])
      for (const label of ["early sign", "pattern"] as const) {
        const c = { id: t.id, label, severe_loss_in: 4, n_in: 9, severe_loss_out: 10, n_out: 60 };
        expect(findingBadge(c)).toBe("observation only");
        const s = sentence(t, c);
        expect(s).toMatch(/Observation only:/);
        expect(s).toContain(OBSERVATION_ONLY_NOTE);
        expect(s).not.toMatch(/Early sign|held up under the luck check/);
        expect(s.endsWith(FINDING_TAIL)).toBe(true);
      }
    // the other branches are untouched for these tests
    expect(findingBadge({ id: "T4", label: "early sign", severe_loss_in: 0, n_in: 9, severe_loss_out: 5, n_out: 40 })).toBe("no link");
    expect(findingBadge({ id: "T5", label: "not enough data", severe_loss_in: 1, n_in: 3, severe_loss_out: 10, n_out: 40 })).toBe("not enough data");
    // a testable test still says early sign
    expect(findingBadge({ id: "T1", label: "early sign", severe_loss_in: 4, n_in: 9, severe_loss_out: 10, n_out: 60 })).toBe("early sign");
  });

  it("reverse or flat direction says 'no link', never 'early sign'", () => {
    expect(findingBadge({ id: "T1", label: "early sign", severe_loss_in: 0, n_in: 9, severe_loss_out: 5, n_out: 40 })).toBe("no link");
    expect(findingBadge({ id: "T1", label: "early sign", severe_loss_in: 2, n_in: 10, severe_loss_out: 8, n_out: 40 })).toBe("no link");
    expect(findingBadge({ id: "T1", label: "early sign", severe_loss_in: 4, n_in: 9, severe_loss_out: 10, n_out: 60 })).toBe("early sign");
  });
});
