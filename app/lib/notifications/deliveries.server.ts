import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db } from "~/db";
import { outboxEvents, OutboxStatus, refundRequests } from "~/db/schema";
import { EMAIL_WORKFLOW, isEmail } from "./email.server";
import { connectToKnock, describeKnockError } from "./knock.server";
import { prepareOnce } from "./prepared.server";

// Finds out which refund emails never arrived. Knock taking one says nothing
// about that: it retries for 30 minutes, and a bounce can come hours later.

const CHECK_EVERY_MS = 5 * 60_000;

export function nextDeliveryCheck(now: Date) {
  return new Date(now.getTime() + CHECK_EVERY_MS).toISOString();
}

const dueCheck = prepareOnce(() =>
  db
    .select({ id: outboxEvents.id })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, OutboxStatus.Accepted),
        isNull(outboxEvents.undeliveredAt),
        lte(outboxEvents.checkDeliveryAt, sql.placeholder("now"))
      )
    )
    .limit(1)
    .prepare()
);

/**
 * Asks Knock which emails weren't delivered, if any of ours is due a check. We
 * ask about each until its event is deleted, which is also as far back as
 * Knock's log goes: 30 days.
 */
export async function checkDeliveries(now: Date) {
  if (!dueCheck().get({ now: now.toISOString() })) return;

  const knock = connectToKnock();
  if (!knock) return;

  // One question covers every email, so they are all next due together.
  db.update(outboxEvents)
    .set({ checkDeliveryAt: nextDeliveryCheck(now) })
    .where(
      and(
        eq(outboxEvents.status, OutboxStatus.Accepted),
        isNotNull(outboxEvents.checkDeliveryAt)
      )
    )
    .run();

  try {
    for await (const eventId of knock.undelivered(EMAIL_WORKFLOW)) {
      recordUndelivered(eventId, now);
    }
  } catch (error) {
    console.error(
      `[notifications] Couldn't check which emails were delivered: ${describeKnockError(error)}`
    );
  }
}

function recordUndelivered(eventId: string, now: Date) {
  db.transaction((tx) => {
    // Developers share an environment at Knock, so it may not be ours.
    const event = tx
      .select()
      .from(outboxEvents)
      .where(
        and(eq(outboxEvents.id, eventId), isNull(outboxEvents.undeliveredAt))
      )
      .get();
    if (!event) return;
    tx.update(outboxEvents)
      .set({ undeliveredAt: now.toISOString() })
      .where(eq(outboxEvents.id, eventId))
      .run();
    showAsUndelivered(event, true);
  });
}

/**
 * Sets whether the refund review screen says that this email didn't arrive. Does
 * nothing for a Notification.
 */
export function showAsUndelivered(
  event: typeof outboxEvents.$inferSelect,
  undelivered: boolean
) {
  const { type } = event;
  const requestId = event.payload.refund_request_id;
  if (!isEmail(type) || typeof requestId !== "number") return;

  const isThisOne = eq(refundRequests.id, requestId);
  const request = db
    .select({ undeliveredEmails: refundRequests.undeliveredEmails })
    .from(refundRequests)
    .where(isThisOne)
    .get();
  if (!request) return;

  const others = request.undeliveredEmails.filter((other) => other !== type);
  db.update(refundRequests)
    .set({ undeliveredEmails: undelivered ? [...others, type] : others })
    .where(isThisOne)
    .run();
}
