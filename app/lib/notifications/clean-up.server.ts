import { and, asc, eq, lte, or, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  knockDeletions,
  outboxEvents,
  OutboxStatus,
  pushBrowsers,
  pushSubscriptions,
  pushTypesOff,
  users,
} from "~/db/schema";
import {
  connectToKnock,
  describeKnockError,
  missingKnockSettings,
} from "./knock.server";
import type { Transaction } from "./outbox.server";
import { prepareOnce } from "./prepared.server";
import { gapAfter, givesUpAt } from "./retries.server";

// Removes someone's Notification data when their account goes.

const DAY_MS = 24 * 60 * 60_000;

// Knock allows 5 a second. The rest wait for the next run, a second later.
const DELETIONS_PER_RUN = 5;

/**
 * Deletes someone's Notification data from Cadence, and has the job delete it
 * at Knock. Call it in the transaction that deletes the account, before the
 * account itself: these rows point to it, and it holds their Knock id. Safe to
 * repeat.
 */
export function deleteNotificationData(
  tx: Transaction,
  userId: number,
  now: Date
) {
  const user = tx
    .select({ knockId: users.knockId })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!user) return;
  const { knockId } = user;

  // Pushes still to be sent go with the subscriptions.
  tx.delete(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .run();
  tx.delete(pushBrowsers).where(eq(pushBrowsers.userId, userId)).run();
  tx.delete(pushTypesOff).where(eq(pushTypesOff.userId, userId)).run();
  removeFromEvents(tx, knockId, now);

  // Again in 24 hours, because an event that is still being retried, or that is
  // on its way to Knock right now, can bring them back there until then.
  const deletion = {
    finalFrom: new Date(now.getTime() + DAY_MS).toISOString(),
    firstTriedAt: null,
    nextTryAt: now.toISOString(),
  };
  tx.insert(knockDeletions)
    .values({ knockId, ...deletion })
    .onConflictDoUpdate({ target: knockDeletions.knockId, set: deletion })
    .run();
}

/**
 * Takes someone out of the events in the outbox, and deletes those that were
 * for nobody else. They stay a recipient of a shared event that Knock may
 * already have had, because it refuses a repeat with different recipients.
 */
function removeFromEvents(tx: Transaction, knockId: string, now: Date) {
  const isNamed = (
    column: typeof outboxEvents.recipients | typeof outboxEvents.pushRecipients
  ) => sql`instr(${column}, ${knockId}) > 0`;
  const events = tx
    .select()
    .from(outboxEvents)
    .where(
      or(isNamed(outboxEvents.recipients), isNamed(outboxEvents.pushRecipients))
    )
    .all();

  for (const event of events) {
    const isThisOne = eq(outboxEvents.id, event.id);
    const others = event.recipients.filter((id) => id !== knockId);
    if (others.length === 0) {
      tx.delete(outboxEvents).where(isThisOne).run();
      continue;
    }
    const mayBeRepeated =
      event.status === OutboxStatus.Pending &&
      event.firstTriedAt !== null &&
      now < givesUpAt(event.firstTriedAt);
    tx.update(outboxEvents)
      .set({
        recipients: mayBeRepeated ? event.recipients : others,
        // Knock never sees these.
        pushRecipients: event.pushRecipients?.filter((id) => id !== knockId),
      })
      .where(isThisOne)
      .run();
  }
}

const dueDeletions = prepareOnce(() =>
  db
    .select()
    .from(knockDeletions)
    .where(lte(knockDeletions.nextTryAt, sql.placeholder("now")))
    .orderBy(asc(knockDeletions.nextTryAt))
    .limit(DELETIONS_PER_RUN)
    .prepare()
);

/** Deletes people at Knock whose data is gone from Cadence. Part of the job. */
export async function deletePeopleAtKnock(now: Date) {
  const due = dueDeletions().all({ now: now.toISOString() });
  if (due.length === 0) return;

  const knock = connectToKnock();
  if (!knock) return;

  await Promise.all(
    due.map(async ({ knockId, finalFrom, ...deletion }) => {
      // Matches nothing if the clean-up was run again while Knock was answering,
      // which starts it over.
      const isThisOne = and(
        eq(knockDeletions.knockId, knockId),
        eq(knockDeletions.finalFrom, finalFrom)
      );
      const update = (values: Partial<typeof knockDeletions.$inferInsert>) =>
        db.update(knockDeletions).set(values).where(isThisOne).run();

      // Never given up on, unlike an event: a repeat does no harm.
      const firstTriedAt = deletion.firstTriedAt ?? now.toISOString();
      const nextTry = new Date(now.getTime() + gapAfter(firstTriedAt, now));
      update({ firstTriedAt, nextTryAt: nextTry.toISOString() });

      try {
        await knock.deletePerson(knockId);
      } catch (error) {
        console.error(
          `[notifications] Couldn't delete someone at Knock: ${describeKnockError(error)}. Trying again at ${nextTry.toISOString()}`
        );
        return;
      }

      if (now.toISOString() < finalFrom) {
        update({ firstTriedAt: null, nextTryAt: finalFrom });
        return;
      }
      db.transaction(
        (tx) => {
          const { changes } = tx.delete(knockDeletions).where(isThisOne).run();
          // Nothing is being retried any more, so they can go from every event.
          if (changes > 0) removeFromEvents(tx, knockId, now);
        },
        { behavior: "immediate" }
      );
    })
  );
}

const USAGE = `Usage:
  npm run notifications:clean-up <email>    Delete someone's Notification data

Run it just before deleting their account. It can't be undone.`;

/** What `npm run notifications:clean-up` does. The server can stay up. */
export function cleanUpCommand(
  args: string[],
  { now } = { now: new Date() }
): { ok: boolean; output: string } {
  const [email, ...rest] = args;
  if (!email || rest.length > 0) return { ok: false, output: USAGE };

  const found = db.transaction(
    (tx) => {
      const user = tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .get();
      if (user) deleteNotificationData(tx, user.id, now);
      return user !== undefined;
    },
    { behavior: "immediate" }
  );
  if (!found)
    return { ok: false, output: `No account has the email ${email}.` };

  const missing = missingKnockSettings();
  const atKnock =
    missing.length === 0
      ? "The server now deletes it at Knock, and again in 24 hours."
      : `Knock isn't set up here, so nothing is deleted there until it is. Missing: ${missing.join(", ")}`;
  return {
    ok: true,
    output: `Deleted their Notification data from Cadence. ${atKnock}
Delete the account now. If it stays, new Notifications are saved for it as before.`,
  };
}
