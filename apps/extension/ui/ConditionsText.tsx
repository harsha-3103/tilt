// Market words in colour: "volatility high · ranging · extreme fear". Colour only, no pills. Each
// meaning borrows an existing tone from the theme, so nothing new is added to the palette.
import type { Meaning, Part } from "../lib/conditions";
import { TONE } from "./kit";

export const CONDITION_CLASS: Record<Meaning, string> = {
  high: TONE.pause.text, // amber
  good: TONE.pass.text, // green
  bad: TONE.block.text, // red
  muted: "text-faint",
  plain: "",
};

export function ConditionsText({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && " · "}
          <span className={CONDITION_CLASS[p.meaning]}>{p.text}</span>
        </span>
      ))}
    </>
  );
}
