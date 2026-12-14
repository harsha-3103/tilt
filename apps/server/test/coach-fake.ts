// A scripted stand-in for the AI. Every coach test uses this: no test can call the real API.
// Each call takes the next scripted step: a reply (text and/or tool calls) or an error to throw.
import type Anthropic from "@anthropic-ai/sdk";
import type { CoachModel, CoachReply, CoachRequest } from "../src/coach/model";

export type Step =
  | { text?: string; tools?: { name: string; input: unknown }[]; stop?: string }
  | { throw: Error };

export class FakeModel implements CoachModel {
  readonly name = "fake";
  readonly calls: CoachRequest[] = [];
  private i = 0;
  constructor(private readonly steps: Step[]) {}

  async send(req: CoachRequest): Promise<CoachReply> {
    // Copy: the coach appends to `messages` after this call.
    this.calls.push({ ...req, messages: [...req.messages] });
    const step = this.steps[this.i++];
    if (!step) throw new Error("FakeModel: no more scripted steps");
    if ("throw" in step) throw step.throw;
    const content: Anthropic.ContentBlockParam[] = [];
    if (step.text) content.push({ type: "text", text: step.text });
    (step.tools ?? []).forEach((t, k) => content.push({ type: "tool_use", id: `toolu_${this.i}_${k}`, name: t.name, input: t.input }));
    return { content, stopReason: step.stop ?? (step.tools?.length ? "tool_use" : "end_turn") };
  }

  get used() {
    return this.i;
  }
}

/** A propose_rule input: max leverage. */
export const leverageRule = (value = 10, then = "block") => ({
  when: ["open", "add"],
  if: [{ fact: "leverage", op: ">", value }],
  then,
  traderWords: "Above 10x I gamble.",
  why: "You asked for a leverage cap.",
});
