// The Paused card's reason checks (lib/reason-quality.ts): no AI, just the obvious ways around it.
import { describe, expect, it } from "vitest";
import { REASON_RECENT, reasonIssue, rememberReason } from "../lib/reason-quality";

const GOOD = "SOL reclaimed the daily level and I sized down to half";

describe("reasonIssue", () => {
  it("a real reason passes", () => {
    expect(reasonIssue(GOOD)).toBeUndefined();
  });
  it("needs 6 different words: repeating one word doesn't count", () => {
    expect(reasonIssue("trust me trust me trust me trust me")).toBe("few-words");
    expect(reasonIssue("one two three four five")).toBe("few-words");
    expect(reasonIssue("one two three four five six")).toBeUndefined();
  });
  it("5 of the same character in a row is key-mashing; 4 is fine", () => {
    expect(reasonIssue(`${GOOD} aaaaa`)).toBe("repeated-chars");
    expect(reasonIssue(`${GOOD}!!!!!`)).toBe("repeated-chars");
    expect(reasonIssue(`${GOOD} hmmm`)).toBeUndefined();
    expect(reasonIssue(`${GOOD}     and more`)).toBeUndefined(); // spaces aren't mashing
  });
  it("not the same as one of the last 3 reasons (case and spacing ignored); the 4th back is fine", () => {
    expect(reasonIssue(`  ${GOOD.toUpperCase()}  `, ["other", GOOD])).toBe("same-as-recent");
    expect(reasonIssue(GOOD, ["a", "b", "c", GOOD])).toBeUndefined();
  });
});

describe("rememberReason", () => {
  it("newest first, at most 3", () => {
    expect(rememberReason(["c", "b", "a"], "d")).toEqual(["d", "c", "b"]);
    expect(rememberReason([], "a")).toHaveLength(1);
    expect(REASON_RECENT).toBe(3);
  });
});
