import { eq, isNotNull } from "drizzle-orm";
import { db } from "~/db";
import { pushSends, pushServices, pushSubscriptions } from "~/db/schema";
import { isKnownOutage, trackOutages } from "./outages.server";
import { prepareOnce } from "./prepared.server";
import { serviceOf, type PushResult } from "./push-services.server";
import { HOUR_MS } from "./time";

// Decides when the developer needs to hear about push: only when it looks broken
// for everyone. What it writes holds services, statuses and event ids only.

/** What a service said about one push. */
export type ServiceAnswer = {
  service: string;
  eventId: string;
  result: PushResult;
};

/** Call it at every run, with the answers that run got. */
export function reportPushProblems(answers: ServiceAnswer[], now: Date) {
  const working = servicesThat(answers, "accepted");
  for (const service of working) {
    const lastAcceptedAt = now.toISOString();
    db.insert(pushServices)
      .values({ service, lastAcceptedAt })
      .onConflictDoUpdate({
        target: pushServices.service,
        set: { lastAcceptedAt },
      })
      .run();
  }

  // An area for each service, or a push that another one takes would end it.
  for (const service of new Set([
    ...working,
    ...servicesThat(answers, "rejected"),
  ])) {
    trackOutages(
      `push ${service}`,
      {
        failing: rejectionsBy(service, answers),
        lastWorkedAt: () =>
          lastAccepted().find((row) => row.service === service)
            ?.lastAcceptedAt ?? null,
      },
      now
    );
  }

  reportAllFailing(working.size > 0, now);
}

function servicesThat(
  answers: ServiceAnswer[],
  outcome: PushResult["outcome"]
) {
  return new Set(
    answers
      .filter(({ result }) => result.outcome === outcome)
      .map(({ service }) => service)
  );
}

function rejectionsBy(service: string, answers: ServiceAnswer[]) {
  const events = new Map<string, Set<string>>();
  for (const { service: from, eventId, result } of answers) {
    if (from !== service || result.outcome !== "rejected") continue;
    // Then it's that one browser, not our key or the push.
    const tookItElsewhere = answers.some(
      (other) =>
        other.service === service &&
        other.eventId === eventId &&
        other.result.outcome === "accepted"
    );
    if (tookItElsewhere) continue;
    const sameReason = events.get(result.reason) ?? new Set();
    events.set(result.reason, sameReason.add(eventId));
  }
  return [...events].map(([status, ids]) => ({
    key: `rejected ${status}`,
    alert: {
      subject: `[Cadence] ${service} is rejecting our pushes`,
      text: `Its answer: ${status}. A 401 or 403 means our VAPID keys or contact address, a 400 the push itself, and a 413 that it's too long. These pushes aren't tried again, but the Notifications are in the feed. You won't get another email about this until ${service} has taken a push again.

Events: ${[...ids].join(", ")}`,
    },
  }));
}

const pushesRetried = prepareOnce(() =>
  db
    .select({ send: pushSends, endpoint: pushSubscriptions.endpoint })
    .from(pushSends)
    .innerJoin(
      pushSubscriptions,
      eq(pushSends.subscriptionId, pushSubscriptions.id)
    )
    .where(isNotNull(pushSends.lastError))
    .prepare()
);

const ALL_FAILING = { area: "push", key: "all failing" };

/**
 * One outage lasts while a service that was failing still is, even if another
 * takes a push meanwhile. Otherwise that push would lead to a second alert.
 */
function reportAllFailing(hasWorked: boolean, now: Date) {
  const retrying = pushesRetried().all();
  if (retrying.length === 0 && !hasWorked) return;

  const accepted = lastAccepted();
  const failing = retrying
    .map(({ send, endpoint }) => ({ ...send, service: serviceOf(endpoint) }))
    .filter(
      ({ firstTriedAt, service }) =>
        firstTriedAt !== null &&
        !accepted.some(
          (row) => row.service === service && row.lastAcceptedAt >= firstTriedAt
        )
    );
  const lastAcceptedAt = accepted
    .map((row) => row.lastAcceptedAt)
    .sort()
    .at(-1);

  const hourAgo = new Date(now.getTime() - HOUR_MS).toISOString();
  const allFailing =
    (lastAcceptedAt === undefined || lastAcceptedAt <= hourAgo) &&
    failing.some(
      ({ firstTriedAt, nextTryAt }) =>
        firstTriedAt !== null &&
        firstTriedAt <= hourAgo &&
        // Not if it's due: a server that was off may not have got round to it.
        nextTryAt !== null &&
        nextTryAt > now.toISOString()
    );
  const isFailing =
    allFailing ||
    (failing.length > 0 && isKnownOutage(ALL_FAILING.area, ALL_FAILING.key));

  trackOutages(
    ALL_FAILING.area,
    {
      failing: isFailing
        ? [{ key: ALL_FAILING.key, alert: allFailingAlert(failing) }]
        : [],
      lastWorkedAt: () => lastAcceptedAt ?? null,
    },
    now
  );
}

function lastAccepted() {
  return db.select().from(pushServices).all();
}

function allFailingAlert(
  failing: { service: string; lastError: string | null }[]
) {
  const counts = new Map<string, number>();
  for (const { service, lastError } of failing) {
    const problem = `${service}  ${lastError}`;
    counts.set(problem, (counts.get(problem) ?? 0) + 1);
  }
  return {
    subject: "[Cadence] No push has got through for an hour",
    text: `Cadence keeps trying each push for 24 hours, unless it gets too old. The Notifications are in the feed. You won't get another email about this until a push has got through.

Waiting, by service and last error:
${[...counts].map(([problem, count]) => `${count}  ${problem}`).join("\n")}`,
  };
}
