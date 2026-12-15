// One coach turn: ask the model -> check its rule cards -> check its numbers -> retry once or strip.
// Pure of storage: the routes load history/context and save what comes back. Any failure of the
// model (no key, timeout, no credit, refusal) becomes `resting`, never an exception.
import type Anthropic from "@anthropic-ai/sdk";
import { APP_NAME, type CoachCard, type Rule } from "@tilt/core";
import { catalogBlock, type CoachContext } from "./context";
import { systemBlocks, TOOLS } from "./prompt";
import { buildCard, cardNumbers } from "./proposals";
import { Allowed, collectNumbers, numbersIn, strip, unbacked } from "./guard";
import type { CoachModel } from "./model";
import { CANT_TRACK_WISH_CHARS, COACH_MAX_ROUNDS as MAX_ROUNDS } from "../config";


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
}

export interface TurnResult {
  reply: string;
  cards: CoachCard[];
  cantTrack: { wish: string; closestFact: string | null }[];
  /** The one trade the coach chose to show (checked against `replayable`), or null. The route builds its chart. */
  replayId: string | null;
  /** What the honesty guard did. */
  guard: { retried: boolean; removed: { numbers: string[]; sentence: string }[] };
  resting: boolean;
}

interface Attempt {
  text: string;
  cards: CoachCard[];
  cantTrack: TurnResult["cantTrack"];
  replayId: string | null;
}

class Resting extends Error {}

async function attempt(i: TurnInput, model: CoachModel, correction?: string): Promise<Attempt> {
  const userContent: Anthropic.TextBlockParam[] = [{ type: "text", text: i.userText }];
  if (correction) userContent.push({ type: "text", text: correction });
  const messages: Anthropic.MessageParam[] = [...i.history.map((h) => ({ role: h.role, content: h.text })), { role: "user", content: userContent }];
  const system = systemBlocks(i.context);
  const out: Attempt = { text: "", cards: [], cantTrack: [], replayId: null };
  const texts: string[] = [];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const r = await model.send({ route: i.route, system, tools: TOOLS, messages });
    if (r.stopReason === "refusal") throw new Resting("refusal");
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const b of r.content) {
      if (b.type === "text" && b.text.trim()) texts.push(b.text.trim());
      if (b.type !== "tool_use") continue;
      if (b.name === "propose_rule") {
        const made = buildCard(b.input, i.activeRules, i.newId());
        if (made.ok) out.cards.push(made.card);
        results.push({
          type: "tool_result",
          tool_use_id: b.id,
          is_error: !made.ok,
          content: made.ok
            ? `Card shown. Choices for the trader: ${made.card.options.join(", ")} (starts on ${made.card.selected}${made.card.capped ? `; capped at ${made.card.ceiling} by policy` : ""}). Not saved until they tap Confirm.`
            : `Not shown: ${made.error}`,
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
function allowedFor(i: TurnInput, cards: CoachCard[]): Allowed {
  const sources = collectNumbers(i.context);
  collectNumbers(catalogBlock(), sources);
  for (const h of i.history) if (h.role === "user") for (const w of numbersIn(h.text)) sources.push(w.value);
  for (const w of numbersIn(i.userText)) sources.push(w.value);
  for (const c of cards) sources.push(...cardNumbers(c));
  return new Allowed(sources);
}

const RESTING: TurnResult = { reply: "", cards: [], cantTrack: [], replayId: null, guard: { retried: false, removed: [] }, resting: true };

export async function runTurn(i: TurnInput): Promise<TurnResult> {
  if (!i.model) return RESTING;
  const model = i.model;
  let first: Attempt;
  try {
    first = await attempt(i, model);
  } catch (e) {
    if (!(e instanceof Resting)) console.error("coach: model call failed:", e instanceof Error ? e.name : "unknown");
    return RESTING;
  }

  const bad = unbacked(first.text, allowedFor(i, first.cards));
  if (!bad.length) return { reply: first.text, ...pick(first), guard: { retried: false, removed: [] }, resting: false };

  // One retry, told exactly which numbers had no source.
  const correction = `[${APP_NAME} checker] Your previous answer used numbers that are not in CONTEXT or the trader's words: ${bad.join(", ")}. Answer again using only numbers from CONTEXT, or leave the number out.`;
  let final = first;
  try {
    final = await attempt(i, model, correction);
  } catch {
    // The retry failed: fall back to the first answer, cleaned below.
  }
  const allowed = allowedFor(i, final.cards);
  const cleaned = strip(final.text, allowed);
  const removed = cleaned.removed.map((sentence) => ({ sentence, numbers: unbacked(sentence, allowed) }));
  const reply = cleaned.text || "I couldn't say that with numbers I can check. Ask me again in other words.";
  return { reply, ...pick(final), guard: { retried: true, removed }, resting: false };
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

const pick = (a: Attempt) => ({ cards: relatedCards(a.cards, a.cantTrack), cantTrack: a.cantTrack, replayId: a.replayId });
