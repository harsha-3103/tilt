// A tiny markdown renderer for coach replies: paragraphs, bullet and numbered lists, **bold**, `code`.
// Why our own: the coach only ever writes these few shapes, and a library would be a new dependency
// that has to be trusted with text from an AI. This builds React elements (never innerHTML), so
// nothing the reply says can inject HTML.
//
// "Reveal": when `reveal` is set, every word gets a CSS fade with a growing delay, so the reply
// appears word by word without any timers. The full text is in the page from the first moment
// (screen readers and tests see it all); only its opacity animates.
import type { ReactNode } from "react";

export interface Reveal {
  /** Milliseconds between one word and the next. */
  step: number;
}

/** About 17 ms a word, but never longer than 1.5 s in total however long the reply is. */
export const REVEAL_STEP_MS = 17;
export const REVEAL_MAX_MS = 1500;
export const wordCount = (text: string) => (text.match(/\S+/g) ?? []).length;
export function revealFor(text: string): { step: number; total: number } {
  const n = Math.max(1, wordCount(text));
  const step = Math.min(REVEAL_STEP_MS, REVEAL_MAX_MS / n);
  return { step, total: Math.round(step * n) };
}

type Counter = { n: number };

function words(text: string, reveal: Reveal | undefined, c: Counter, key: string): ReactNode {
  if (!reveal) return text;
  return text.split(/(\s+)/).map((part, i) =>
    /^\s*$/.test(part) ? (
      part
    ) : (
      <span key={`${key}-${i}`} className="tilt-word" style={{ animationDelay: `${Math.round(c.n++ * reveal.step)}ms` }}>
        {part}
      </span>
    ),
  );
}

function inline(text: string, reveal: Reveal | undefined, c: Counter): ReactNode[] {
  // Split on **bold**, *italic* and `code`; everything between is plain text.
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/).flatMap((seg, i) => {
    if (!seg) return [];
    if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) return [<strong key={i}>{words(seg.slice(2, -2), reveal, c, `b${i}`)}</strong>];
    if (seg.startsWith("*") && seg.endsWith("*") && seg.length > 2) return [<em key={i}>{words(seg.slice(1, -1), reveal, c, `i${i}`)}</em>];
    if (seg.startsWith("`") && seg.endsWith("`") && seg.length > 2)
      return [
        <code key={i} className="rounded bg-black/5 px-1 py-px font-mono text-[0.92em] dark:bg-white/10">
          {words(seg.slice(1, -1), reveal, c, `c${i}`)}
        </code>,
      ];
    return [<span key={i}>{words(seg, reveal, c, `t${i}`)}</span>];
  });
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

export function Markdown({ text, reveal }: { text: string; reveal?: Reveal }) {
  const c: Counter = { n: 0 };
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const kind = BULLET.test(line) ? "ul" : NUMBERED.test(line) ? "ol" : undefined;
    if (kind) {
      const re = kind === "ul" ? BULLET : NUMBERED;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i]!)) items.push(re.exec(lines[i++]!)![1]!);
      const Tag = kind;
      blocks.push(
        <Tag key={blocks.length} className={`${kind === "ul" ? "list-disc" : "list-decimal"} space-y-1 pl-5`}>
          {items.map((it, k) => (
            <li key={k}>{inline(it, reveal, c)}</li>
          ))}
        </Tag>,
      );
      continue;
    }
    // A paragraph runs until a blank line or a list; single line breaks inside it are kept.
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !BULLET.test(lines[i]!) && !NUMBERED.test(lines[i]!)) para.push(lines[i++]!);
    blocks.push(
      <p key={blocks.length} className="whitespace-pre-line">
        {inline(para.join("\n"), reveal, c)}
      </p>,
    );
  }
  return <div className="flex flex-col gap-2.5">{blocks}</div>;
}
