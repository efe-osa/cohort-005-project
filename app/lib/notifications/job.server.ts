import { and, asc, eq, inArray, lte } from "drizzle-orm";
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

const RETRY_AFTER_MS = 30_000;

/**
 * One run of the background job: sends every event that is due. Tests call this
 * themselves, with their own clock.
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
    .orderBy(asc(outboxEvents.occurredAt))
    .all();

  for (const event of due) await sendEvent(event, now);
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
    } else {
      console.info(
        `[notifications] Skipped ${event.type}, because Knock isn't set up here`,
        event.payload
      );
    }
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
    firstTriedAt: event.firstTriedAt ?? now.toISOString(),
    nextTryAt: new Date(now.getTime() + RETRY_AFTER_MS).toISOString(),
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
  update({ status: OutboxStatus.Accepted, acceptedAt: now.toISOString() });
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
