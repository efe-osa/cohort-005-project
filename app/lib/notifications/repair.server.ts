import { and, asc, eq } from "drizzle-orm";
import { db } from "~/db";
import { outboxEvents, OutboxStatus, type NotificationType } from "~/db/schema";
import { showAsUndelivered } from "./deliveries.server";
import { isEmail } from "./email.server";
import {
  connectToKnock,
  describeKnockError,
  missingKnockSettings,
} from "./knock.server";
import { acceptEvent } from "./outbox.server";

const USAGE = `Usage:
  npm run notifications list            Show the events that failed
  npm run notifications resend <id>     Send one, unless Knock already has it
  npm run notifications dismiss <id>    Delete one without sending it

An email first tried over 30 days ago can't be looked up in Knock. To send it
anyway, and risk sending it twice:
  npm run notifications -- resend <id> --force`;

const KNOCK_LOG_MS = 30 * 24 * 60 * 60_000;

type Result = { ok: boolean; output: string };

/**
 * What `npm run notifications` does. It only touches events the job has given
 * up on, so it is safe to run while the server is running.
 */
export async function repairCommand(
  args: string[],
  { now } = { now: new Date() }
): Promise<Result> {
  const force = args.includes("--force");
  const [action, id] = args.filter((arg) => arg !== "--force");
  if (action === "list") return list();
  if (!id || (action !== "resend" && action !== "dismiss")) {
    return { ok: false, output: USAGE };
  }

  const event = db.select().from(outboxEvents).where(isFailed(id)).get();
  if (!event) {
    return { ok: false, output: `No failed event has the id ${id}.` };
  }
  if (action === "resend") {
    return isEmail(event.type)
      ? resendEmail(event, { force, now })
      : resend(event, event.type, now);
  }

  db.delete(outboxEvents).where(isFailed(id)).run();
  return { ok: true, output: `Dismissed ${event.type} ${id}.` };
}

function list(): Result {
  const events = db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.status, OutboxStatus.Failed))
    .orderBy(asc(outboxEvents.occurredAt))
    .all();
  if (events.length === 0) return { ok: true, output: "No failed events." };

  const lines = events.map(
    ({ id, type, occurredAt, recipients, lastError }) =>
      `${id}  ${occurredAt}  ${type}  recipients: ${recipients.length}  last error: ${lastError ?? "unknown"}`
  );
  return { ok: true, output: lines.join("\n") };
}

async function resend(
  event: typeof outboxEvents.$inferSelect,
  type: NotificationType,
  now: Date
): Promise<Result> {
  const { id, recipients } = event;
  const knock = connectToKnock();
  if (!knock) {
    const missing = missingKnockSettings().join(", ");
    return { ok: false, output: `Knock isn't set up. Missing: ${missing}` };
  }

  try {
    // Knock's message log only goes back 30 days, but feeds are kept for good.
    // Knock takes an event for everyone or no one, so one feed with it is enough.
    for (const recipient of recipients) {
      const { entries } = await knock.readFeed(recipient, {
        limit: 1,
        having: { event_id: id },
        signal: AbortSignal.timeout(10_000),
      });
      if (entries.length > 0) {
        // Its pushes are saved only once Knock is known to have it, so none has
        // been sent yet. Knock took it at one of the tries, not now.
        acceptEvent(event, new Date(event.firstTriedAt ?? now));
        return {
          ok: true,
          output: `Knock already has ${type} ${id}, so it wasn't sent again.`,
        };
      }
    }
    // The same key as before, so that running this twice in a row is safe even
    // if the first answer is lost and the feed isn't up to date yet.
    await knock.send({ ...event, workflow: type });
  } catch (error) {
    return {
      ok: false,
      output: `Couldn't resend ${type} ${id}: ${describeKnockError(error)}. It is still in the list.`,
    };
  }
  acceptEvent(event, now);
  return { ok: true, output: `Resent ${type} ${id}.` };
}

/**
 * Gives the email back to the job, rather than sending it from here, so that
 * the check of who may get real emails is made in one place.
 */
async function resendEmail(
  event: typeof outboxEvents.$inferSelect,
  { force, now }: { force: boolean; now: Date }
): Promise<Result> {
  const { id, type } = event;
  const knock = connectToKnock();
  if (!knock) {
    const missing = missingKnockSettings().join(", ");
    return { ok: false, output: `Knock isn't set up. Missing: ${missing}` };
  }

  let knockHasIt: boolean;
  try {
    knockHasIt = await knock.hasLogged(id);
  } catch (error) {
    return {
      ok: false,
      output: `Couldn't look up ${type} ${id}: ${describeKnockError(error)}. It is still in the list.`,
    };
  }
  if (knockHasIt) {
    // Kept as one that Knock accepted, so that the job finds out whether it was
    // delivered.
    db.transaction((tx) => {
      tx.update(outboxEvents)
        .set({
          status: OutboxStatus.Accepted,
          acceptedAt: event.firstTriedAt,
          checkDeliveryAt: now.toISOString(),
          reportedAt: null,
        })
        .where(isFailed(id))
        .run();
      showAsUndelivered(event, false);
    });
    return {
      ok: true,
      output: `Knock already has ${type} ${id}, so it wasn't sent again.`,
    };
  }

  const firstTriedAt = Date.parse(event.firstTriedAt ?? event.occurredAt);
  if (now.getTime() - firstTriedAt >= KNOCK_LOG_MS && !force) {
    return {
      ok: false,
      output: `Can't tell whether Knock already sent ${type} ${id}: it was first tried over 30 days ago, and Knock's log goes back only 30 days. Sending it could repeat it. To send it anyway: npm run notifications -- resend ${id} --force`,
    };
  }

  db.transaction((tx) => {
    tx.update(outboxEvents)
      .set({
        status: OutboxStatus.Pending,
        firstTriedAt: null,
        nextTryAt: now.toISOString(),
        lastError: null,
        rejection: null,
        gaveUpAt: null,
        reportedAt: null,
      })
      .where(isFailed(id))
      .run();
    showAsUndelivered(event, false);
  });
  return {
    ok: true,
    output: `The server will now send ${type} ${id}, and retry it for 24 hours. If its address isn't in REFUND_EMAIL_ADDRESSES, it is only logged.`,
  };
}

function isFailed(id: string) {
  return and(
    eq(outboxEvents.id, id),
    eq(outboxEvents.status, OutboxStatus.Failed)
  );
}
