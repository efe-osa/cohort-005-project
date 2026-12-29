import { and, asc, eq, isNotNull, isNull, max, or } from "drizzle-orm";
import { db } from "~/db";
import { outboxEvents, OutboxStatus } from "~/db/schema";
import { raiseAlert, type Alert } from "./alerts.server";
import { isEmail } from "./email.server";
import { prepareOnce } from "./prepared.server";
import { trackOutages } from "./outages.server";

// Decides when the developer needs to hear about the outbox. What it writes
// holds event ids, types, times, errors and Refund Request numbers only.

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

type OutboxEvent = typeof outboxEvents.$inferSelect;

// One query, because this runs every second and mostly finds nothing.
const eventsToReport = prepareOnce(() =>
  db
    .select()
    .from(outboxEvents)
    .where(
      or(
        and(
          eq(outboxEvents.status, OutboxStatus.Pending),
          isNotNull(outboxEvents.firstTriedAt)
        ),
        and(
          eq(outboxEvents.status, OutboxStatus.Failed),
          isNotNull(outboxEvents.gaveUpAt),
          isNull(outboxEvents.reportedAt)
        ),
        and(
          eq(outboxEvents.status, OutboxStatus.Accepted),
          isNotNull(outboxEvents.undeliveredAt),
          isNull(outboxEvents.reportedAt)
        )
      )
    )
    .orderBy(asc(outboxEvents.occurredAt))
    .prepare()
);

/** Call it after a run has sent what was due. */
export function reportProblems(now: Date) {
  const events = eventsToReport().all();
  const withStatus = (status: OutboxStatus) =>
    events.filter((event) => event.status === status);

  const failing = withStatus(OutboxStatus.Pending);
  trackOutages(
    "knock",
    { failing: outagesAmong(failing, now), lastWorkedAt },
    now
  );
  reportLosses(
    {
      gaveUp: withStatus(OutboxStatus.Failed),
      undelivered: withStatus(OutboxStatus.Accepted),
      mayLoseMore: failing.some((event) => hasFailedForAnHour(event, now)),
    },
    now
  );
}

function hasFailedForAnHour({ firstTriedAt }: OutboxEvent, now: Date) {
  return (
    firstTriedAt !== null && now.getTime() - Date.parse(firstTriedAt) >= HOUR_MS
  );
}

function lastWorkedAt() {
  const latest = db
    .select({ at: max(outboxEvents.acceptedAt) })
    .from(outboxEvents)
    .get();
  return latest?.at ?? null;
}

/** What to tell the developer once about the events still being retried. */
function outagesAmong(failing: OutboxEvent[], now: Date) {
  const refused = new Map<string, OutboxEvent[]>();
  const stuck: OutboxEvent[] = [];
  for (const event of failing) {
    if (event.rejection !== null) {
      // The developer hears about it for this, so it isn't called stuck as well.
      const sameReason = refused.get(event.rejection);
      if (sameReason) sameReason.push(event);
      else refused.set(event.rejection, [event]);
    } else if (
      hasFailedForAnHour(event, now) &&
      // Not if it's due: a server that was off may not have got round to it yet.
      event.nextTryAt > now.toISOString()
    ) {
      stuck.push(event);
    }
  }

  const outages = [...refused].map(([rejection, events]) => ({
    key: rejection,
    alert: refusedAlert(rejection, events),
  }));
  if (stuck.length > 0) {
    outages.push({ key: "stuck", alert: stuckAlert(stuck) });
  }
  return outages;
}

/**
 * Lists the events that were given up on and the emails that weren't delivered,
 * each once.
 *
 * An outage ends with one event after another being given up on. So we wait
 * until nothing is left to give up on, but not for more than a day, in case the
 * outage goes on. Undelivered emails are listed at once, but at most once a day,
 * in case none are being delivered.
 */
function reportLosses(
  lost: {
    gaveUp: OutboxEvent[];
    undelivered: OutboxEvent[];
    /** Whether more may be given up on soon. */
    mayLoseMore: boolean;
  },
  now: Date
) {
  const { undelivered, mayLoseMore } = lost;
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const listsGaveUp =
    !mayLoseMore ||
    lost.gaveUp.some(({ gaveUpAt }) => gaveUpAt !== null && gaveUpAt <= dayAgo);
  const gaveUp = listsGaveUp ? lost.gaveUp : [];
  if (gaveUp.length === 0) {
    if (undelivered.length === 0) return;
    if ((lastUndeliveredReport() ?? "") > dayAgo) return;
  }

  db.transaction((tx) => {
    raiseAlert(lossAlert(gaveUp, undelivered), now);
    for (const { id } of [...gaveUp, ...undelivered]) {
      tx.update(outboxEvents)
        .set({ reportedAt: now.toISOString() })
        .where(eq(outboxEvents.id, id))
        .run();
    }
  });
}

function lastUndeliveredReport() {
  return db
    .select({ at: max(outboxEvents.reportedAt) })
    .from(outboxEvents)
    .where(isNotNull(outboxEvents.undeliveredAt))
    .get()?.at;
}

function lossAlert(gaveUp: OutboxEvent[], undelivered: OutboxEvent[]): Alert {
  const emails = undelivered.length === 1 ? "email wasn't" : "emails weren't";
  const events = gaveUp.length === 1 ? "event was" : "events were";
  const subjects: string[] = [];
  const paragraphs: string[] = [];
  if (gaveUp.length > 0) {
    subjects.push(`${gaveUp.length} ${events} given up on`);
    paragraphs.push(
      `Knock didn't accept these for 24 hours, so Cadence has stopped trying. Once Knock works again, resend or dismiss each one on the server: npm run notifications list. See "Failed events" in README.md.`,
      list(gaveUp)
    );
  }
  if (undelivered.length > 0) {
    subjects.push(`${undelivered.length} refund ${emails} delivered`);
    paragraphs.push(
      `Knock took these refund emails, but they didn't arrive. Knock's dashboard says why. The refund review screen shows "Email not delivered" on their requests, so that a Platform Admin can contact the Buyer another way.`,
      list(undelivered)
    );
  }
  return {
    subject: `[Cadence] ${subjects.join(", and ")}`,
    text: paragraphs.join("\n\n"),
  };
}

function stuckAlert(events: OutboxEvent[]): Alert {
  return {
    subject: "[Cadence] Notifications have been stuck for an hour",
    text: `Knock hasn't accepted these for an hour or more. Cadence keeps trying each one for 24 hours. You won't get another email about this outage unless some are given up on.

${list(events)}`,
  };
}

function refusedAlert(rejection: string, events: OutboxEvent[]): Alert {
  const [what] = rejection.split(":");
  return {
    subject: `[Cadence] Knock is refusing ${what}`,
    text: `Knock's answer: ${rejection}. Someone probably needs to change something: a 401 or 403 means the API key, and a 404 a workflow that isn't in this environment. Cadence keeps trying each event for 24 hours. You won't get another email about this until it has worked again.

${list(events)}`,
  };
}

const MOST_LISTED = 50;

function list(events: OutboxEvent[]) {
  const lines = events
    .slice(0, MOST_LISTED)
    .map(({ id, type, occurredAt, lastError, payload }) =>
      [
        id,
        occurredAt,
        type,
        ...(isEmail(type)
          ? [`Refund Request ${payload.refund_request_id}`]
          : []),
        ...(lastError === null ? [] : [lastError]),
      ].join("  ")
    );
  if (events.length > MOST_LISTED) {
    lines.push(`and ${events.length - MOST_LISTED} more`);
  }
  return lines.join("\n");
}
