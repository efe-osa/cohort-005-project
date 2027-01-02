import { and, asc, eq, inArray, lt, lte, or } from "drizzle-orm";
import { db } from "~/db";
import { outboxEvents, OutboxStatus, users } from "~/db/schema";
import { definitions } from "./definitions.server";
import {
  EMAIL_WORKFLOW,
  isEmail,
  logUnsentEmail,
  mayReceiveEmail,
} from "./email.server";
import { connectToKnock, describeKnockError } from "./knock.server";
import { savePushes, sendPushes } from "./pushes.server";
import { givesUpAt, nextTryAfter } from "./retries.server";

// Sent side by side, so that an event Knock is slow to answer can't hold up the
// others. The rest wait for the next run, a second later, so a run is never
// much longer than one slow answer.
const EVENTS_PER_RUN = 50;

/**
 * One run of the background job: sends the events that are due, then the pushes
 * of those that Knock accepted. Tests call this themselves, with their own clock.
 */
export async function runJob({ now }: { now: Date }) {
  const due = db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, OutboxStatus.Pending),
        lte(outboxEvents.nextTryAt, now.toISOString())
      )
    )
    .orderBy(asc(outboxEvents.nextTryAt))
    .limit(EVENTS_PER_RUN)
    .all();

  await Promise.all(
    due.map((event) =>
      sendEvent(event, now).catch((error: unknown) => {
        console.error(
          `[notifications] Couldn't handle ${event.type} ${event.id}: ${describeKnockError(error)}`
        );
      })
    )
  );

  await sendPushes(now);

  deleteOldEvents(now);
}

async function sendEvent(event: typeof outboxEvents.$inferSelect, now: Date) {
  const update = (values: Partial<typeof outboxEvents.$inferInsert>) =>
    db
      .update(outboxEvents)
      .set(values)
      .where(eq(outboxEvents.id, event.id))
      .run();

  // Checked before every try, so that Knock never sees an address that isn't
  // allowed. Nothing is kept: this isn't a failure, and it holds a reason.
  if (event.emailAddress !== null && !mayReceiveEmail(event.emailAddress)) {
    logUnsentEmail(event, "the Buyer's address isn't allowed");
    db.delete(outboxEvents).where(eq(outboxEvents.id, event.id)).run();
    return;
  }

  const knock = connectToKnock();
  if (!knock) {
    update({ status: OutboxStatus.Skipped });
    if (isEmail(event.type)) {
      logUnsentEmail(event, "Knock isn't set up here");
      // Skipped rows are never deleted, so nothing personal may stay in one.
      const { refund_request_id } = event.payload;
      update({ payload: { refund_request_id }, emailAddress: null });
    } else {
      console.info(
        `[notifications] Skipped ${event.type}, because Knock isn't set up here`,
        event.payload
      );
    }
    return;
  }

  const firstTriedAt = event.firstTriedAt ?? now.toISOString();
  if (now >= givesUpAt(firstTriedAt)) {
    update({ status: OutboxStatus.Failed });
    console.error(
      `[notifications] Gave up on ${event.type} ${event.id}. See "Failed events" in README.md`
    );
    return;
  }

  const recipients =
    event.firstTriedAt === null ? currentRecipients(event) : event.recipients;
  if (recipients.length === 0) {
    db.delete(outboxEvents).where(eq(outboxEvents.id, event.id)).run();
    return;
  }

  // Saved before sending, so that a crash part-way counts as a try. From here
  // the recipients are fixed: Knock refuses a repeat with different ones.
  update({
    recipients,
    firstTriedAt,
    nextTryAt: nextTryAfter(firstTriedAt, now).toISOString(),
  });

  try {
    await knock.send({
      ...event,
      recipients,
      workflow: isEmail(event.type) ? EMAIL_WORKFLOW : event.type,
    });
  } catch (error) {
    console.error(
      `[notifications] Knock didn't accept ${event.type} ${event.id}: ${describeKnockError(error)}`
    );
    return;
  }
  // Together, so that a crash can't lose the pushes of an accepted event.
  db.transaction(
    (tx) => {
      tx.update(outboxEvents)
        .set({ status: OutboxStatus.Accepted, acceptedAt: now.toISOString() })
        .where(eq(outboxEvents.id, event.id))
        .run();
      savePushes(tx, { ...event, recipients });
    },
    { behavior: "immediate" }
  );
}

const DAY_MS = 24 * 60 * 60_000;

function deleteOldEvents(now: Date) {
  const daysAgo = (days: number) =>
    new Date(now.getTime() - days * DAY_MS).toISOString();

  db.delete(outboxEvents)
    .where(
      or(
        and(
          eq(outboxEvents.status, OutboxStatus.Accepted),
          lt(outboxEvents.acceptedAt, daysAgo(30))
        ),
        and(
          eq(outboxEvents.status, OutboxStatus.Failed),
          lt(outboxEvents.firstTriedAt, daysAgo(90))
        )
      )
    )
    .run();
}

/** The event's recipients, without any who have lost the role it was for. */
function currentRecipients(event: typeof outboxEvents.$inferSelect) {
  if (isEmail(event.type)) return event.recipients;
  const { recipientRole } = definitions[event.type];
  if (!recipientRole) return event.recipients;

  const stillInRole = db
    .select({ knockId: users.knockId })
    .from(users)
    .where(
      and(
        inArray(users.knockId, event.recipients),
        eq(users.role, recipientRole)
      )
    )
    .all();
  return stillInRole.map(({ knockId }) => knockId);
}

const RUN_EVERY_MS = 1_000;

// Kept on `globalThis`, because development runs this file again whenever the
// code changes, and each copy has its own variables.
const STOP = Symbol.for("cadence.stopNotificationJob");
const running = globalThis as typeof globalThis & { [STOP]?: () => void };

/**
 * Runs the job for as long as the server is up, in place of any job already
 * running. Returns a function that stops it.
 */
export function startJob() {
  running[STOP]?.();

  let stopped = false;
  let timer: NodeJS.Timeout;

  // Each run is scheduled after the last one ends, so they never overlap.
  function schedule() {
    timer = setTimeout(async () => {
      try {
        await runJob({ now: new Date() });
      } catch (error) {
        console.error("[notifications] The background job failed", error);
      }
      if (!stopped) schedule();
    }, RUN_EVERY_MS);
    timer.unref();
  }
  schedule();

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  running[STOP] = stop;
  return stop;
}
