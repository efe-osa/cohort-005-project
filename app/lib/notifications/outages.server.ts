import { and, eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { outages } from "~/db/schema";
import { raiseAlert, type Alert } from "./alerts.server";
import { prepareOnce } from "./prepared.server";

/** Whether the developer has been told about it, and it isn't over yet. */
export function isKnownOutage(area: string, key: string) {
  const outage = db
    .select()
    .from(outages)
    .where(and(eq(outages.area, area), eq(outages.key, key)))
    .get();
  return outage !== undefined;
}

const outagesIn = prepareOnce(() =>
  db
    .select()
    .from(outages)
    .where(eq(outages.area, sql.placeholder("area")))
    .prepare()
);

/**
 * Tells the developer once about each thing that is broken. Call it at every run
 * of the job, also when nothing is.
 *
 * An outage is over once it's no longer failing and something in its area has
 * worked since. Failing alone isn't enough to go by: events that are given up on
 * leave nothing failing, although nothing has been fixed.
 */
export function trackOutages(
  area: string,
  found: {
    /** What is failing now, each under a key that stays the same meanwhile. */
    failing: { key: string; alert: Alert }[];
    /** When something in the area last worked, if it ever did. */
    lastWorkedAt: () => string | null;
  },
  now: Date
) {
  const { failing } = found;
  const known = outagesIn().all({ area });
  const past = known.filter(({ key }) => !failing.some((f) => f.key === key));

  if (failing.length === 0 && past.length === 0) return;

  db.transaction((tx) => {
    for (const { key, alert } of failing) {
      if (!known.some((outage) => outage.key === key)) raiseAlert(alert, now);
      const lastFailedAt = now.toISOString();
      tx.insert(outages)
        .values({ area, key, lastFailedAt })
        .onConflictDoUpdate({
          target: [outages.area, outages.key],
          set: { lastFailedAt },
        })
        .run();
    }

    const workedAt = past.length > 0 ? found.lastWorkedAt() : null;
    for (const { key, lastFailedAt } of past) {
      if (workedAt === null || workedAt <= lastFailedAt) continue;
      tx.delete(outages)
        .where(and(eq(outages.area, area), eq(outages.key, key)))
        .run();
    }
  });
}
