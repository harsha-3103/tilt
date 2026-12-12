// The first account value seen each local day (owner's decision, 12 Dec): the base for day_loss_pct.
// Stored once per trader + time zone + day; later values the same day never replace it. Until a value
// has been seen today, day_loss_pct stays unknown (its rules are skipped). Labelled "since first seen today".
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { dayStartValues } from "../db/schema";

/** The calendar day containing t in timeZone, as YYYY-MM-DD. Throws on a bad zone. */
export function localDay(t: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

export function createDayStart(db: Db, now: () => number = Date.now) {
  return {
    /** Record `accountValueUsd` if it's the first today, then return today's first value (if any). */
    async get(userId: string, timeZone: string, accountValueUsd: number | undefined): Promise<{ accountValueUsd: number; firstSeenAt: number } | undefined> {
      const t = now();
      const day = localDay(t, timeZone);
      if (accountValueUsd !== undefined && Number.isFinite(accountValueUsd) && accountValueUsd > 0) {
        await db.insert(dayStartValues).values({ userId, timeZone, day, accountValueUsd, firstSeenAt: new Date(t) }).onConflictDoNothing();
      }
      const [row] = await db
        .select()
        .from(dayStartValues)
        .where(and(eq(dayStartValues.userId, userId), eq(dayStartValues.timeZone, timeZone), eq(dayStartValues.day, day)))
        .limit(1);
      return row ? { accountValueUsd: row.accountValueUsd, firstSeenAt: row.firstSeenAt.getTime() } : undefined;
    },
  };
}

export type DayStart = ReturnType<typeof createDayStart>;
