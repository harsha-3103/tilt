// A grey placeholder bar shown while something loads, instead of "…" or "Loading…".
export function Skeleton({ className = "h-4" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-md bg-zinc-200 dark:bg-zinc-800 ${className}`} />;
}
