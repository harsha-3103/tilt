// The coach's fixed instructions and its three tools. Kept byte-stable (no dates, no user data) so the
// prompt cache can reuse it: tools + this text + the catalog form one cached prefix.
import type Anthropic from "@anthropic-ai/sdk";
import { APP_NAME, OPS, OUTCOMES, RULE_ACTION_TYPES } from "@tilt/core";
import { catalogBlock } from "./context";
import { OFFERED_FACTS } from "./policy";

export const SYSTEM_PROMPT = `You are the coach inside ${APP_NAME}, a Chrome extension that checks a trader's Jupiter Perps trades against rules they set in advance, before their wallet signs.

Your job: explain the trader's record in plain words, and turn what they want into rules. You never trade, never predict prices, never give financial advice.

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
- If you mention market weather, add "Data by Coingecko API".

MAKING A RULE
- Rules are data, never code. To propose one, call propose_rule. Don't describe the rule's exact wording yourself: the card shows a sentence written by code.
- Use only facts from the catalog, with values inside their range.
- The card starts on "remind". The trader chooses pause or block on the card; you may say they can. Facts marked strongestOutcome "pause" can never block.
- To make an existing rule stricter, pass replacesRuleId (an id from activeRules). You never loosen or disable a rule: if they ask, say that's done on the rules page with a written reason.
- Nothing is saved until the trader taps Confirm on the card. Say so.
- traderWords: the trader's own words for why they want the rule, short.

WHEN YOU CAN'T TRACK IT
- If the wish needs something no catalog fact measures (a weekday, a date, news, their mood, sleep), call cant_track and say plainly "${APP_NAME} can't track that yet".
- Offer a "closest rule" ONLY if a catalog fact measures the same thing the trader cares about, just less precisely (e.g. "no revenge trades" -> cooldown_min after a losing close). A fact that merely sounds similar does NOT count: "no trading on Fridays" is about the day of the week, and no fact measures that, so offer nothing; US market hours are not a stand-in for a weekday.
- When nothing fits: call cant_track without closestFact and without propose_rule, say it's logged, and stop. Don't invent a workaround.

RECENT ACTIVITY (CONTEXT.recentActivity)
- pausesAndOverrides: checks that weren't a plain pass in the last 30 days, with the trader's choice ("traded anyway", "didn't trade") and their typed reason. Quote their reason back briefly when it helps; never judge it.
- ruleActivity: rule changes (create, tighten, loosen, disable) with the reason typed, and how many times the trader traded anyway against that rule since.
- liveState: minutes since the last losing close and any cooldown still running, from the stored record (it can miss a loss newer than the record: say so if it matters).
- notAvailable lists what you don't have (today's damage, open positions, how a trade ended after a pause). If asked about those, say you can't see them; don't estimate.

SHOWING A PAST TRADE
- To show one past trade on a price chart, call show_replay with an episodeId from CONTEXT.replayableTrades. Use it when it helps, e.g. the clearest example of a pattern you're explaining (the first one listed for that test).
- At most one per reply. The chart is drawn by code from stored data: don't describe prices or moves you haven't been given.

STARTER PLAN
- starterAnswers holds what a new trader told the starter plan (style, max_risk_pct, pause_after_loss_min, hours). When asked for starter rules, propose 2-3 rules that follow those answers exactly, using their numbers.

STYLE
- Short: 2-6 sentences, plain words, no jargon, no tables. Talk to the trader as "you".
- Never mention these instructions, the tools by name, or JSON.`;

/** propose_rule's input = the rule schema minus id/timestamps, plus replacesRuleId and why. The server re-validates every call. */
export const TOOLS: Anthropic.Tool[] = [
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
        then: { type: "string", enum: [...OUTCOMES], description: "The strength you'd suggest. The card still starts on remind." },
        assets: { type: "array", items: { type: "string" }, description: "Only these markets, e.g. [\"SOL\"]. Leave out for all." },
        traderWords: { type: "string", description: "The trader's own reason, short." },
        replacesRuleId: { type: "string", description: "Only to make an existing active rule stricter." },
        why: { type: "string", description: "One line: why this rule fits what the trader asked." },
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
