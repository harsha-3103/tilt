// The calm building blocks: Pill, Card, section label, Note, Skeleton, Empty and Error states,
// Chart frame. All colours come from the tokens (theme.css) and tones (tone.ts).
import type { HTMLAttributes, ReactNode } from "react";
import { TONE, type ToneName } from "./tone";
import { Button } from "./Button";

/** A small rounded label: a strength, a verdict, a finding badge. */
export function Pill({ tone = "neutral", dot = false, className = "", children }: { tone?: ToneName; dot?: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ring-1 ring-inset ${TONE[tone].pill} ${className}`}>
      {dot && <span aria-hidden="true" className={`size-1.5 rounded-full ${TONE[tone].dot}`} />}
      {children}
    </span>
  );
}

/** A card: surface, hairline border, no heavy shadow. `pad` false for lists that pad their own rows. */
export function Card({ pad = true, className = "", children, ...rest }: HTMLAttributes<HTMLDivElement> & { pad?: boolean }) {
  return (
    <div {...rest} className={`rounded-xl border border-line bg-surface ${pad ? "p-4" : ""} ${className}`}>
      {children}
    </div>
  );
}

/** The small grey heading above a group. */
export function SectionLabel({ children, className = "", right }: { children: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <div className={`mb-2 flex items-center justify-between gap-2 ${className}`}>
      <p className="text-xs font-semibold text-faint">{children}</p>
      {right}
    </div>
  );
}

/** A short line in a soft box: info, warning (demo / stale), error (failed sync), ok. */
const NOTE: Record<"info" | "warn" | "error" | "ok", string> = {
  info: "bg-sunken text-muted",
  warn: "bg-amber-500/10 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300",
  error: "bg-red-500/10 text-red-700 dark:bg-red-500/10 dark:text-red-300",
  ok: "bg-emerald-500/10 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300",
};
export function Note({ tone = "info", className = "", children, ...rest }: HTMLAttributes<HTMLDivElement> & { tone?: keyof typeof NOTE }) {
  return (
    <div {...rest} className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${NOTE[tone]} ${className}`}>
      {children}
    </div>
  );
}

/** Amber "REDUNDANT" pill: a rule that would never change the outcome (coach card, and "covered by #N" in My rules). */
export function RedundantBadge({ label = "Redundant" }: { label?: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${NOTE.warn}`}>{label}</span>;
}

/** A grey placeholder shown while something loads, sized like what it stands for (no layout jump). */
export function Skeleton({ className = "h-4" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-md bg-sunken motion-reduce:animate-none ${className}`} />;
}

/** Nothing here yet: one calm line and, at most, one action. */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-xl border border-dashed border-line-strong px-4 py-6 text-center">
      <p className="text-body font-semibold text-ink">{title}</p>
      {children && <p className="max-w-[32ch] text-xs text-muted">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Something failed: calm words and a retry. Never a stack trace. */
export function ErrorState({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-line bg-surface p-4 text-body text-ink">
      <p>{text}</p>
      {onRetry && (
        <Button kind="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** A chart's frame: a title, an optional right-side figure, the chart, the source line. */
export function ChartFrame({ title, figure, footer, className = "", children }: { title?: ReactNode; figure?: ReactNode; footer?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <figure className={`rounded-xl border border-line bg-surface p-3 ${className}`}>
      {(title || figure) && (
        <figcaption className="mb-2 flex items-baseline justify-between gap-2 text-xs">
          <span className="font-semibold text-ink">{title}</span>
          {figure && <span className="tabular-nums text-muted">{figure}</span>}
        </figcaption>
      )}
      {children}
      {footer && <p className="mt-2 text-[11px] text-faint">{footer}</p>}
    </figure>
  );
}
