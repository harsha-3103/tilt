// One coach turn: ask the model -> check its rule cards -> check its numbers -> retry once or strip.
// Pure of storage: the routes load history/context and save what comes back. Any failure of the
// model (no key, timeout, no credit, refusal) becomes `resting`, never an exception.
import type Anthropic from "@anthropic-ai/sdk";
import { APP_NAME, type CoachBlock, type CoachCard, type Rule } from "@tilt/core";
import { catalogBlock, type CoachContext } from "./context";
import { systemBlocks, TOOLS } from "./prompt";
import { buildCard, buildDeleteCards, buildTightenCards, cardNumbers } from "./proposals";
import { intentStrength } from "./policy";
import { Allowed, collectNumbers, limitSentences, numbersIn, strip, unbacked } from "./guard";
import { blockNumbers, findingsBlock, ruleActivityBlock, snapshotBlock, suggestBlock, type BlockSources } from "./blocks";
import type { CoachModel } from "./model";
import { CANT_TRACK_WISH_CHARS, COACH_MAX_ROUNDS as MAX_ROUNDS, COACH_MAX_SENTENCES } from "../config";


export interface TurnInput {
  model: CoachModel | undefined;
  route: "user" | "demo";
  context: CoachContext;
  /** Earlier messages, oldest first (already capped to the last 50). */
  history: { role: "user" | "assistant"; text: string }[];
  userText: string;
  activeRules: readonly Rule[];
  newId: () => string;
  /** Trades show_replay may name: this trader's own (or the demo trader's consistent ones). Absent = none. */
  replayable?: ReadonlySet<string>;
  /** Stored data the visual blocks are filled from. Absent = every block tool answers "not shown". */
  sources?: BlockSources;
}

export interface TurnResult {
  reply: string;
  cards: CoachCard[];
  cantTrack: { wish: string; closestFact: string | null }[];
  /** The one trade the coach chose to show (checked against `replayable`), or null. The route builds its chart. */
  replayId: string | null;
  /** Visual blocks the coach chose, filled by code. The guard doesn't read them: they hold no AI text. */
  blocks: CoachBlock[];
  /** What the honesty guard did. */
  guard: { retried: boolean; removed: { numbers: string[]; sentence: string }[] };
  /** Sentences cut because the reply ran past COACH_MAX_SENTENCES (logged). */
  trimmed: number;
  resting: boolean;
}

interface Attempt {
  text: string;
  cards: CoachCard[];
  cantTrack: TurnResult["cantTrack"];
  replayId: string | null;
  blocks: CoachBlock[];
  /** Set by code when a tighten request had no match, or would loosen: this sentence is the whole reply. */
  fixed?: string;
}

/** What the trader is told when a "make it stricter" request can't become a card. Written by code. */
export const FIXED_TIGHTEN = {
  none: "I couldn't find a rule like that. You can see all your rules in Record → My rules.",
  loosen: "I can only make rules stricter. To loosen or turn one off, use Record → My rules, where you'll give a reason.",
  same: "That rule is already at that level.",
} as const;

class Resting extends Error {}

async function attempt(i: TurnInput, model: CoachModel, correction?: string): Promise<Attempt> {
  const userContent: Anthropic.TextBlockParam[] = [{ type: "text", text: i.userText }];
  if (correction) userContent.push({ type: "text", text: correction });
  const messages: Anthropic.MessageParam[] = [...i.history.map((h) => ({ role: h.role, content: h.text })), { role: "user", content: userContent }];
  const system = systemBlocks(i.context);
  const out: Attempt = { text: "", cards: [], cantTrack: [], replayId: null, blocks: [] };
  const sources: BlockSources = i.sources ?? { findings: null };
  /** One block of each type per reply: a second call is refused, not stacked. */
  const addBlock = (b: CoachBlock): string => {
    if (out.blocks.some((x) => x.type === b.type)) return "Not shown: one of these per reply, and one is already attached.";
    out.blocks.push(b);
    return "Shown below your text, filled by code from stored data. Don't repeat its numbers in your text.";
  };
  const texts: string[] = [];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const r = await model.send({ route: i.route, system, tools: TOOLS, messages });
    if (r.stopReason === "refusal") throw new Resting("refusal");
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const b of r.content) {
      if (b.type === "text" && b.text.trim()) texts.push(b.text.trim());
      if (b.type !== "tool_use") continue;
      if (b.name === "propose_rule") {
        // The card opens on the strength the trader's own words ask for (code reads them, not the AI).
        const made = buildCard(b.input, i.activeRules, i.newId(), intentStrength(i.userText));
        if (made.ok) out.cards.push(made.card);
        results.push({
          type: "tool_result",
          tool_use_id: b.id,
          is_error: !made.ok,
          content: made.ok
            ? `Card shown${made.card.kind === "tighten" ? ` as a REPLACEMENT of "${made.card.oldReadback}" (old -> new on one card)` : ""}. Choices for the trader: ${made.card.options.join(", ")} (opens on ${made.card.selected}${made.card.intent ? `, set from their words "${made.card.intent.words}"` : ""}${made.card.capped ? `; capped at ${made.card.ceiling} by policy` : ""}). Not saved until they tap Confirm.${made.card.overlaps?.length ? ` It OVERLAPS active rule(s): ${made.card.overlaps.map((o) => `"${o.readback}"`).join(", ")}. Say so plainly and offer to remove the old one (propose_delete).` : ""}${made.card.coveredBy?.[made.card.selected] ? ` At ${made.card.selected} it is ALREADY COVERED by active rule #${made.card.coveredBy[made.card.selected]!.number} "${made.card.coveredBy[made.card.selected]!.readback}": it would add nothing. Say so plainly and suggest Skip; the trader may still Confirm.` : ""}`
            : `Not shown: ${made.error}`,
        });
      } else if (b.name === "propose_delete") {
        // Code finds the rule(s) the trader means among their ACTIVE rules; nothing is deleted until Confirm.
        const made = buildDeleteCards(b.input, i.activeRules, i.newId);
        if (made.ok) out.cards.push(...made.cards);
        results.push({
          type: "tool_result",
          tool_use_id: b.id,
          is_error: !made.ok,
          content: !made.ok
            ? `Not shown: ${made.error}`
            : made.cards.length === 1
              ? `One match: a delete card is shown for "${made.cards[0]!.oldReadback}". Nothing is deleted until they tap Confirm.`
              : `${made.cards.length} rules could match, shown as numbered cards: ${made.cards.map((c) => `${c.number}. ${c.oldReadback}`).join(" | ")}. Ask which one they mean; nothing is deleted until they tap Confirm on one.`,
        });
      } else if (b.name === "propose_tighten") {
        // Code finds the rule(s) and checks the direction. Weaker or equal = no card, and a fixed sentence replaces the reply.
        const made = buildTightenCards(b.input, i.activeRules, i.newId);
        if (made.ok) out.cards.push(...made.cards);
        else if (made.reason !== "invalid") out.fixed = FIXED_TIGHTEN[made.reason];
        results.push({
          type: "tool_result",
          tool_use_id: b.id,
          is_error: !made.ok,
          content: !made.ok
            ? `Not shown: ${made.error}. Code will show the trader the right sentence; don't add to it.`
            : made.cards.length === 1
              ? `One match: a card is shown for "${made.cards[0]!.oldReadback}". Nothing changes until they tap Confirm.`
              : `${made.cards.length} rules could match, shown as options to pick from: ${made.cards.map((c) => `${c.number}. ${c.oldReadback}`).join(" | ")}. Nothing changes until they pick one and tap Confirm.`,
        });
      } else if (b.name === "cant_track") {
        const input = (b.input ?? {}) as { wish?: unknown; closestFact?: unknown };
        const wish = typeof input.wish === "string" ? input.wish.slice(0, CANT_TRACK_WISH_CHARS) : "";
        if (wish) out.cantTrack.push({ wish, closestFact: typeof input.closestFact === "string" ? input.closestFact : null });
        results.push({ type: "tool_result", tool_use_id: b.id, content: "Logged for the team." });
      } else if (b.name === "show_replay") {
        const id = (b.input as { episodeId?: unknown } | null)?.episodeId;
        // Code decides: only a trade on the allowed list, and only one per reply. The chart is built by the route.
        let content: string;
        let isError = true;
        if (out.replayId !== null) content = "Not shown: one replay per reply, and one is already attached.";
        else if (typeof id !== "string" || !i.replayable?.has(id)) content = "Not shown: that isn't one of this trader's replayable trades. Use an episodeId from CONTEXT.replayableTrades.";
        else {
          out.replayId = id;
          isError = false;
          content = "Replay attached below your reply (drawn by code from stored data). Don't describe prices from it.";
        }
        results.push({ type: "tool_result", tool_use_id: b.id, is_error: isError, content });
      } else if (b.name === "show_snapshot" || b.name === "show_findings" || b.name === "show_rule_activity") {
        const built =
          b.name === "show_snapshot" ? snapshotBlock(b.input, sources) : b.name === "show_findings" ? findingsBlock(b.input, sources) : ruleActivityBlock(b.input, sources, i.activeRules);
        const content = built.ok ? addBlock(built.block) : `Not shown: ${built.error}`;
        results.push({ type: "tool_result", tool_use_id: b.id, is_error: !content.startsWith("Shown"), content });
      } else if (b.name === "suggest") {
        const made = suggestBlock(b.input, sources, i.activeRules, i.newId);
        const added = made.block ? addBlock(made.block) : null;
        const ok = added?.startsWith("Shown") ?? false;
        results.push({ type: "tool_result", tool_use_id: b.id, is_error: !ok, content: [ok ? added : added ?? "Nothing shown.", ...made.notes].join("\n") });
      } else {
        results.push({ type: "tool_result", tool_use_id: b.id, is_error: true, content: "Unknown tool." });
      }
    }
    if (r.stopReason !== "tool_use" || !results.length) break;
    // The model's content (thinking blocks included) goes back unchanged, then the tool results.
    messages.push({ role: "assistant", content: r.content }, { role: "user", content: results });
  }
  out.text = texts.join("\n\n");
  return out;
}

/** Where numbers may come from: context, catalog, the trader's own words, this turn's cards. */
function allowedFor(i: TurnInput, cards: CoachCard[], blocks: CoachBlock[]): Allowed {
  const sources = collectNumbers(i.context);
  collectNumbers(catalogBlock(), sources);
  for (const h of i.history) if (h.role === "user") for (const w of numbersIn(h.text)) sources.push(w.value);
  for (const w of numbersIn(i.userText)) sources.push(w.value);
  for (const c of cards) sources.push(...cardNumbers(c));
  for (const b of blocks) sources.push(...blockNumbers(b));
  return new Allowed(sources);
}

const RESTING: TurnResult = { reply: "", cards: [], cantTrack: [], replayId: null, blocks: [], guard: { retried: false, removed: [] }, trimmed: 0, resting: true };

/** The style rule, enforced by code: at most COACH_MAX_SENTENCES of text. Extra sentences are cut and logged (count only). */
function short(i: TurnInput, text: string): { reply: string; trimmed: number } {
  const r = limitSentences(text, COACH_MAX_SENTENCES);
  if (r.dropped) console.log(JSON.stringify({ coach_trim: { route: i.route, dropped: r.dropped } }));
  return { reply: r.text, trimmed: r.dropped };
}

/** What the coach says above a redundant card: the card explains why, so the chat doesn't. */
export const REDUNDANT_REPLY = "This is already covered by one of your rules.";

/** One redundant proposal = one short sentence in the chat (enforced by code, not left to the AI). */
export async function runTurn(i: TurnInput): Promise<TurnResult> {
  const { fixed, ...r } = (await runTurnInner(i)) as TurnResult & { fixed?: string };
  if (fixed && !r.resting) return { ...r, reply: fixed };
  const [only] = r.cards;
  if (!r.resting && r.cards.length === 1 && only!.kind === "new" && only!.coveredBy?.[only!.selected]) return { ...r, reply: REDUNDANT_REPLY };
  return r;
}

async function runTurnInner(i: TurnInput): Promise<TurnResult> {
  if (!i.model) return RESTING;
  const model = i.model;
  let first: Attempt;
  try {
    first = await attempt(i, model);
  } catch (e) {
    if (!(e instanceof Resting)) console.error("coach: model call failed:", e instanceof Error ? e.name : "unknown");
    return RESTING;
  }

  const bad = unbacked(first.text, allowedFor(i, first.cards, first.blocks));
  if (!bad.length) return { ...short(i, first.text), ...pick(first), guard: { retried: false, removed: [] }, resting: false };

  // One retry, told exactly which numbers had no source.
  const correction = `[${APP_NAME} checker] Your previous answer used numbers that are not in CONTEXT or the trader's words: ${bad.join(", ")}. Answer again using only numbers from CONTEXT, or leave the number out.`;
  let final = first;
  try {
    final = await attempt(i, model, correction);
  } catch {
    // The retry failed: fall back to the first answer, cleaned below.
  }
  const allowed = allowedFor(i, final.cards, final.blocks);
  const cleaned = strip(final.text, allowed);
  const removed = cleaned.removed.map((sentence) => ({ sentence, numbers: unbacked(sentence, allowed) }));
  // With blocks on screen, an empty text is fine: the blocks speak. Without any, say so plainly.
  const reply = cleaned.text || (final.blocks.length ? "" : "I couldn't say that with numbers I can check. Ask me again in other words.");
  return { ...short(i, reply), ...pick(final), guard: { retried: true, removed }, resting: false };
}

/**
 * Cards that survive an "I can't track that". The closest rule must be genuinely related:
 *   - a wish logged with no closestFact = nothing fits, so no card at all;
 *   - with a closestFact, only cards that use that fact.
 * Code, not just the prompt, so an unrelated "workaround" card can never reach the trader.
 */
export function relatedCards(cards: CoachCard[], cantTrack: TurnResult["cantTrack"]): CoachCard[] {
  if (!cantTrack.length) return cards;
  const closest = new Set(cantTrack.map((m) => m.closestFact));
  if (closest.has(null)) return [];
  return cards.filter((c) => c.rule.if.some((cond) => closest.has(cond.fact)));
}

const pick = (a: Attempt) => ({ ...(a.fixed ? { fixed: a.fixed } : {}), cards: relatedCards(a.cards, a.cantTrack), cantTrack: a.cantTrack, replayId: a.replayId, blocks: a.blocks });
