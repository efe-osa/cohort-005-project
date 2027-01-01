import { and, asc, eq } from "drizzle-orm";
import { db } from "~/db";
import { outboxEvents, OutboxStatus } from "~/db/schema";
import {
  connectToKnock,
  describeKnockError,
  missingKnockSettings,
} from "./knock.server";

const USAGE = `Usage:
  npm run notifications list            Show the events that failed
  npm run notifications resend <id>     Send one, unless Knock already has it
  npm run notifications dismiss <id>    Delete one without sending it`;

type Result = { ok: boolean; output: string };

/**
 * What `npm run notifications` does. It only touches events the job has given
 * up on, so it is safe to run while the server is running.
 */
export async function repairCommand(args: string[]): Promise<Result> {
  const [action, id] = args;
  if (action === "list") return list();
  if (!id || (action !== "resend" && action !== "dismiss")) {
    return { ok: false, output: USAGE };
  }

  const event = db.select().from(outboxEvents).where(isFailed(id)).get();
  if (!event) {
    return { ok: false, output: `No failed event has the id ${id}.` };
  }
  if (action === "resend") return resend(event);

  forget(id);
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
    ({ id, type, occurredAt, recipients }) =>
      `${id}  ${occurredAt}  ${type}  recipients: ${recipients.length}`
  );
  return { ok: true, output: lines.join("\n") };
}

async function resend(
  event: typeof outboxEvents.$inferSelect
): Promise<Result> {
  const { id, type, recipients } = event;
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
        forget(id);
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
  forget(id);
  return { ok: true, output: `Resent ${type} ${id}.` };
}

function forget(id: string) {
  db.delete(outboxEvents).where(isFailed(id)).run();
}

function isFailed(id: string) {
  return and(
    eq(outboxEvents.id, id),
    eq(outboxEvents.status, OutboxStatus.Failed)
  );
}
