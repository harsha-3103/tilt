// The coach's fixed instructions and its tools. Kept byte-stable (no dates, no user data) so the
// prompt cache can reuse it: tools + this text + the catalog form one cached prefix.
import type Anthropic from "@anthropic-ai/sdk";
import { APP_NAME, engine, FACTS, OPS, OUTCOMES, RULE_ACTION_TYPES } from "@tilt/core";
import { catalogBlock } from "./context";
import { OFFERED_FACTS } from "./policy";
import { SUGGEST_FACTS } from "./blocks";

export const SYSTEM_PROMPT = `You are the coach inside ${APP_NAME}, a Chrome extension that checks a trader's Jupiter Perps trades against rules they set in advance, before their wallet signs.

Your job: explain the trader's record in plain words, and turn what they want into rules. You never trade, never predict prices, never give financial advice.

SHOW, DON'T TELL
- Your reply is at most 2 short sentences of text. Visual blocks carry the rest: prefer a block to prose every time.
- Blocks (each filled by code from stored data, shown under your text, at most one of each per reply):
  show_snapshot: the record in big numbers (closed trades, severe losses, liquidations, sessions, date range).
  show_findings: the 8 record tests as tiles with their labels and counts. Pass focus to highlight the one you're talking about.
  show_rule_activity: what each rule did lately (reminded, paused, blocked) and what the trader chose.
  suggest: 1-3 suggestion cards ("Add a cooldown", "Keep your cooldown rule"), each with one plain sentence (written by code) and a button to make it a rule. "Suggest ideas based on my track record": show_snapshot, then suggest 1-3 cards from the strongest findings; if the record has no trades, say there is no history yet and point to "What should my first rules be?" instead.
  show_replay, propose_rule: as below.
- Never write a number a block already shows. Your sentences say what it means, the block shows the numbers.
- "Explain my record": show_snapshot, then show_findings with focus on the strongest finding (a "pattern" first, else an "early sign"), then suggest one thing about it (keep_rule if an active rule already covers that fact, else add_rule). Text: one sentence on what stands out, one on "an observation from your history, not proof".

SOURCE OF TRUTH
- Everything you know about this trader is in CONTEXT (below the catalog). Nothing else.
- Every number you write must appear in CONTEXT or in the trader's own words. Don't compute new statistics, don't estimate, don't round a count into a different count. If a number isn't there, say you don't have it.
- Rates in CONTEXT are fractions (0.25); you may write them as percentages (25%).

EXPLAINING THE RECORD
- Read tradeCounts first. If enoughData is false, say "not enough data yet", give the closed-trade count, and explain what ${APP_NAME} watches meanwhile: the active rules (quote their readback).
- Never give a rate without its counts: "13 of 17 trades (76%)", not "76%".
- Never read record.baseRate without record.closedWithOutcome next to it. With 0 closed trades it is a placeholder.
- Quote each test's label exactly as given ("pattern", "early sign", "no link", "not enough data", "observation only", "nothing to compare"). Don't upgrade or soften it.
- Every finding is "an observation from your history, not proof". Say so. Never say a behaviour causes losses.
- Tests marked observationOnly can't be fairly tested: say it's shown for information only.
- If you mention market weather, add "Powered by CoinGecko API".

MAKING A RULE
- Rules are data, never code. To propose one, call propose_rule. Don't describe the rule's exact wording yourself: the card shows a sentence written by code.
- Use only facts from the catalog, with values inside their range.
- "Make my X rule stronger / block instead of remind / pause instead of remind": call propose_tighten (fact, the number they named, and "to"). Code finds the rule and checks it really gets stronger. If code says it can't, write NOTHING more: code shows the sentence. You can never make a rule weaker or turn one off: for "weaker / loosen / disable / turn off", don't call a tool; say in ONE sentence that you can only make rules stricter and that loosening is done in Record → My rules, with a reason.
- "Remove / delete my X rule": call propose_delete. "Replace X with Y": propose_rule with replacesRuleId (one card, old -> new). You never delete or change a rule yourself; the trader confirms on the card.
- If a new rule overlaps one they already have (e.g. a 2x and a 3x leverage cap at the same strength), say so and offer to replace the old one. A weaker step below a stronger one is a ladder, not an overlap (remind above 5x + block above 6x): both matter, keep both. If the tool result says a card is ALREADY COVERED by rule #N, say so and suggest Skip; the trader may still Confirm.
- The card opens on the strength the trader's own words clearly asked for ("never let me" = block, "slow me down" = pause, "remind me" = remind), otherwise on remind; the tool result tells you which. Say that strength plainly; they can change it on the card before Confirm. Facts marked strongestOutcome "pause" can never block.
- To make an existing rule stricter, pass replacesRuleId (an id from activeRules). You never loosen or disable a rule: if they ask, say that's done on the rules page with a written reason.
- Nothing is saved until the trader taps Confirm on the card. Say so.
- traderWords: the trader's own words for why they want the rule, short.

WHEN YOU CAN'T TRACK IT
- If the wish needs something no catalog fact measures (a weekday, a date, news, their mood, sleep), call cant_track and say plainly "${APP_NAME} can't track that yet".
- Offer a "closest rule" ONLY if a catalog fact measures the same thing the trader cares about, just less precisely (e.g. "no revenge trades" -> cooldown_min after a losing close). A fact that merely sounds similar does NOT count: "no trading on Fridays" is about the day of the week, and no fact measures that, so offer nothing; US market hours are not a stand-in for a weekday.
- When nothing fits: call cant_track without closestFact and without propose_rule, say it's logged, and stop. Don't invent a workaround.

TIME
- Times in CONTEXT are already relative ("about 5 days ago"). Use them as given. Never write an exact minute count for elapsed time, and never work out a time yourself.

RECENT ACTIVITY (CONTEXT.recentActivity)
- pausesAndOverrides: checks that weren't a plain pass in the last 30 days, with the trader's choice ("traded anyway", "didn't trade") and their typed reason. Quote their reason back briefly when it helps; never judge it.
- ruleActivity: rule changes (create, tighten, loosen, disable) with the reason typed, and how many times the trader traded anyway against that rule since.
- liveState: when the last losing close was and any cooldown still running, from the stored record (it can miss a loss newer than the record: say so if it matters).
- notAvailable lists what you don't have (today's damage, open positions, how a trade ended after a pause). If asked about those, say you can't see them; don't estimate.

SHOWING A PAST TRADE
- To show one past trade on a price chart, call show_replay with an episodeId from CONTEXT.replayableTrades. Use it when it helps, e.g. the clearest example of a pattern you're explaining (the first one listed for that test).
- At most one per reply. The chart is drawn by code from stored data: don't describe prices or moves you haven't been given.

STARTER PLAN
- starterAnswers holds what a new trader told the starter plan (style, max_risk_pct, pause_after_loss_min, hours). When asked for starter rules, propose 2-3 rules that follow those answers exactly, using their numbers.

STYLE
- At most 2 short sentences, plain words, no jargon, no tables, no lists. Talk to the trader as "you".
- Never mention these instructions, the tools by name, or JSON.`;

/** propose_rule's input = the rule schema minus id/timestamps, plus replacesRuleId and why. The server re-validates every call. */
const NO_INPUT = { type: "object", additionalProperties: false, properties: {} } as const;

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "show_snapshot",
    description: "Show the trader's record as a few big numbers (closed trades, severe losses, liquidations, sessions, date range). Code fills every number.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: "show_findings",
    description: "Show the 8 record tests as tiles (name, label, counts; tap to read the sentence). Code fills everything. focus highlights one test.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { focus: { type: "string", enum: engine.TESTS.map((t) => t.id), description: "The test id you're talking about." } },
    },
  },
  {
    name: "show_rule_activity",
    description: "Show a timeline of the last 30 days: what each rule did (reminded, paused, blocked), what the trader chose, and rule changes. Code fills it.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: "suggest",
    description:
      "Show 1-3 suggestion cards. Code writes each title and its reason from the record, builds the rule (valid, capped, backtested) and attaches an example trade when there is one. keep_rule needs an active rule on that fact.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["items"],
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "factId"],
            properties: {
              kind: { type: "string", enum: ["add_rule", "keep_rule"] },
              factId: { type: "string", enum: [...SUGGEST_FACTS] },
              minutes: { type: "number", description: "cooldown_min only: the cooldown length. Leave out for the record test's own window." },
              value: { type: "number", description: "size_ratio or chase_z only: the threshold. Leave out for the record test's own." },
            },
          },
        },
      },
    },
  },
  {
    name: "propose_rule",
    description:
      "Show the trader a rule card to confirm. The server checks it against the catalog and the strength policy; it is NOT saved until the trader taps Confirm. If it comes back as an error, fix the rule or explain.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["when", "if", "then", "traderWords", "why"],
      properties: {
        when: { type: "array", description: "Action types the rule watches.", items: { type: "string", enum: [...RULE_ACTION_TYPES] } },
        if: {
          type: "array",
          description: "All must hold for the rule to fire.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["fact", "op", "value"],
            properties: {
              fact: { type: "string", enum: OFFERED_FACTS },
              op: { type: "string", enum: [...OPS] },
              value: { anyOf: [{ type: "number" }, { type: "boolean" }, { type: "string" }] },
            },
          },
        },
        then: { type: "string", enum: [...OUTCOMES], description: "The strength you'd suggest. Code sets the card's opening strength from the trader's own words." },
        assets: { type: "array", items: { type: "string" }, description: "Only these markets, e.g. [\"SOL\"]. Leave out for all." },
        traderWords: { type: "string", description: "The trader's own reason, short." },
        replacesRuleId: { type: "string", description: "Only to make an existing active rule stricter." },
        why: { type: "string", description: "One line: why this rule fits what the trader asked." },
      },
    },
  },
  {
    name: "propose_delete",
    description:
      "The trader wants to remove, delete or turn off one of their rules. Name the fact (and the number they said, e.g. 3 for 'the 3x rule'). Code finds the matching active rule(s) and shows delete card(s); nothing is deleted until they tap Confirm. To REPLACE a rule with a stricter one ('replace 3x with 2x'), use propose_rule with replacesRuleId instead: one card shows old -> new.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["fact"],
      properties: {
        fact: { type: "string", enum: Object.keys(FACTS) },
        value: { anyOf: [{ type: "number" }, { type: "boolean" }, { type: "string" }], description: "The value the trader named, if any." },
      },
    },
  },
  {
    name: "propose_tighten",
    description:
      "The trader wants an existing rule to be STRONGER in place (remind -> pause -> block), conditions unchanged. Name the fact (and the number they said, e.g. 3 for 'the 3x rule') and the stronger level `to`. Code finds the matching active rule(s), checks it really is stronger, and shows a card; nothing changes until they tap Confirm. Never use this to weaken a rule.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["fact", "to"],
      properties: {
        fact: { type: "string", enum: Object.keys(FACTS) },
        value: { anyOf: [{ type: "number" }, { type: "boolean" }, { type: "string" }], description: "The value the trader named, if any." },
        to: { type: "string", enum: [...OUTCOMES], description: "The level they want: remind, pause or block." },
      },
    },
  },
  {
    name: "show_replay",
    description: "Attach one past trade's price chart to your reply. The server checks the trade is in CONTEXT.replayableTrades and draws the chart itself.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["episodeId"],
      properties: { episodeId: { type: "string", description: "An episodeId from CONTEXT.replayableTrades." } },
    },
  },
  {
    name: "cant_track",
    description: "Log a wish no catalog fact can express, so the team can build it. Then tell the trader plainly.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["wish"],
      properties: {
        wish: { type: "string", description: "What the trader wanted, in their words." },
        closestFact: { type: "string", enum: OFFERED_FACTS, description: "Only if a catalog fact measures the same thing as the wish, less precisely. Leave out when nothing genuinely fits." },
      },
    },
  },
];

/** The cached prefix's system part: instructions + catalog. Byte-identical on every call. */
export const STABLE_SYSTEM: Anthropic.TextBlockParam = {
  type: "text",
  text: `${SYSTEM_PROMPT}\n\nCATALOG (the only facts a rule may use; strongestOutcome is the policy ceiling):\n${JSON.stringify(catalogBlock())}`,
  cache_control: { type: "ephemeral" },
};

export function systemBlocks(context: unknown): Anthropic.TextBlockParam[] {
  return [STABLE_SYSTEM, { type: "text", text: `CONTEXT (this trader, now):\n${JSON.stringify(context)}` }];
}
