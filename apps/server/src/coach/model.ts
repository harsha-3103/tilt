// The one door to the AI. Everything else in the coach talks to `CoachModel`, so tests swap in a
// fake (test/coach-fake.ts) and no test can ever call the real API.
//
// The real one: Anthropic's Messages API. The key comes from ANTHROPIC_API_KEY (server env only) and
// is never logged; usage (tokens in/out/cached) is logged per call so the cost is visible.
import Anthropic from "@anthropic-ai/sdk";
import { COACH_EFFORT, COACH_MAX_TOKENS, COACH_TIMEOUT_MS, coachLimits } from "../config";

export const DEFAULT_COACH_MODEL = "claude-opus-5-5";

export interface CoachRequest {
  /** "user" or "demo": only used to label the usage log line. */
  route: "user" | "demo";
  system: Anthropic.TextBlockParam[];
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
}

/** The parts of a reply the coach reads. `content` is passed back unchanged in a tool loop. */
export interface CoachReply {
  content: Anthropic.ContentBlockParam[];
  stopReason: string | null;
}

export interface CoachModel {
  readonly name: string;
  send(req: CoachRequest): Promise<CoachReply>;
}

/** One log line per call. Numbers only: never the key, never the trader's text. */
export function logUsage(model: string, route: string, u: Anthropic.Usage | undefined) {
  console.log(
    JSON.stringify({
      coach_usage: {
        model,
        route,
        input: u?.input_tokens ?? 0,
        output: u?.output_tokens ?? 0,
        cacheRead: u?.cache_read_input_tokens ?? 0,
        cacheWrite: u?.cache_creation_input_tokens ?? 0,
      },
    }),
  );
}

/** `fetch` is only for tests (a stub network): the real server never passes it. */
export function anthropicModel(apiKey: string, model = DEFAULT_COACH_MODEL, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): CoachModel {
  // maxRetries 0: a retry would double the wait past the timeout. A failure shows the "resting" line instead.
  const client = new Anthropic({ apiKey, timeout: opts.timeoutMs ?? COACH_TIMEOUT_MS, maxRetries: 0, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  return {
    name: model,
    async send(req) {
      const res = await client.messages.create({
        model,
        max_tokens: COACH_MAX_TOKENS,
        // Opus 5.5 defaults to medium; set it so a default change can't silently move cost.
        output_config: { effort: COACH_EFFORT },
        system: req.system,
        tools: req.tools,
        messages: req.messages,
      });
      logUsage(model, req.route, res.usage);
      return { content: res.content as Anthropic.ContentBlockParam[], stopReason: res.stop_reason };
    },
  };
}

/** From env: a model when ANTHROPIC_API_KEY is set, else undefined (the coach then rests). */
export function coachModelFromEnv(env: Record<string, string | undefined> = process.env): CoachModel | undefined {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!key) return undefined;
  return anthropicModel(key, env.COACH_MODEL?.trim() || DEFAULT_COACH_MODEL, { timeoutMs: coachLimits(env).timeoutMs });
}
