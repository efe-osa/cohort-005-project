import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "~/db";
import { outboxEvents, pushSends, pushSubscriptions, users } from "~/db/schema";
import { definitions, shorten } from "./definitions.server";
import { isEmail } from "./email.server";
import type { NotificationText } from "./feed";
import type { Transaction } from "./outbox.server";
import { prepareOnce } from "./prepared.server";
import { reportPushProblems, type PushAnswer } from "./push-problems.server";
import {
  pushKeys,
  sendPush,
  serviceOf,
  type PushMessage,
} from "./push-services.server";
import { givesUpAt, nextTryAfter } from "./retries.server";

// Sent side by side. The rest wait for the next run, as events do.
const PUSHES_PER_RUN = 50;

const DAY_MS = 24 * 60 * 60_000;

// Keeps a push well inside the 4 KB the services allow, whatever someone is
// called. Browsers show far less.
const LONGEST_BODY = 300;

type OutboxEvent = typeof outboxEvents.$inferSelect;

/**
 * Saves a push for every browser where a recipient has push on, if they had the
 * type on when the event was saved. Call it in the transaction that marks the
 * event as accepted.
 */
export function savePushes(tx: Transaction, event: OutboxEvent) {
  const keys = pushKeys();
  if (!keys || !event.pushRecipients) return;

  const subscriptions = tx
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .innerJoin(users, eq(pushSubscriptions.userId, users.id))
    .where(
      and(
        // Anyone dropped since it was saved is only gone from `recipients`.
        inArray(users.knockId, event.recipients),
        inArray(users.knockId, event.pushRecipients),
        eq(pushSubscriptions.vapidPublicKey, keys.publicKey)
      )
    )
    .all();
  if (subscriptions.length === 0) return;

  tx.insert(pushSends)
    .values(
      subscriptions.map(({ id }) => ({ eventId: event.id, subscriptionId: id }))
    )
    .run();
}

type Subscription = typeof pushSubscriptions.$inferSelect;

const duePushes = prepareOnce(() =>
  db
    .select({ send: pushSends, event: outboxEvents, to: pushSubscriptions })
    .from(pushSends)
    .innerJoin(outboxEvents, eq(pushSends.eventId, outboxEvents.id))
    .innerJoin(
      pushSubscriptions,
      eq(pushSends.subscriptionId, pushSubscriptions.id)
    )
    .where(
      or(
        isNull(pushSends.nextTryAt),
        lte(pushSends.nextTryAt, sql.placeholder("now"))
      )
    )
    .orderBy(asc(pushSends.nextTryAt), asc(outboxEvents.occurredAt))
    .limit(PUSHES_PER_RUN)
    .prepare()
);

/** Sends the pushes that are due: new ones first, then those tried before. */
export async function sendPushes(now: Date) {
  const due = duePushes().all({ now: now.toISOString() });

  const answers: PushAnswer[] = [];
  await Promise.all(
    due.map(({ send, event, to }) =>
      sendOne(send, event, to, { now, answers }).catch((error: unknown) => {
        const name = error instanceof Error ? error.name : "unknown error";
        console.error(
          `[notifications] Couldn't handle the push of ${event.type} ${event.id}: ${name}`
        );
      })
    )
  );
  reportPushProblems(answers, now);
}

async function sendOne(
  send: typeof pushSends.$inferSelect,
  event: OutboxEvent,
  to: Subscription,
  { now, answers }: { now: Date; answers: PushAnswer[] }
) {
  const isThisOne = and(
    eq(pushSends.eventId, event.id),
    eq(pushSends.subscriptionId, to.id)
  );
  const drop = () => db.delete(pushSends).where(isThisOne).run();
  // The service only: the rest of the address is a secret.
  const service = serviceOf(to.endpoint);
  const name = `${event.type} ${event.id} through ${service}`;

  const keys = pushKeys();
  // The service refuses a push to a browser that subscribed with another key.
  if (!keys || to.vapidPublicKey !== keys.publicKey) {
    drop();
    return;
  }

  const firstTriedAt = send.firstTriedAt ?? now.toISOString();
  if (now >= givesUpAt(firstTriedAt)) {
    drop();
    console.error(`[notifications] Gave up on pushing ${name}`);
    return;
  }

  const update = (values: Partial<typeof pushSends.$inferInsert>) =>
    db.update(pushSends).set(values).where(isThisOne).run();
  const nextTryAt = (notBefore: Date | null) =>
    nextTryAfter(firstTriedAt, now, notBefore).toISOString();
  // Saved before sending, so that a crash part-way counts as a try.
  update({ firstTriedAt, nextTryAt: nextTryAt(null) });

  const push = writePush(event, now);
  if (!push) {
    drop();
    return;
  }
  const result = await sendPush(to, push.message, {
    keys,
    secondsLeft: push.secondsLeft,
    now,
  });
  answers.push({ service, eventId: event.id, result });
  if (result.outcome === "accepted") {
    drop();
    return;
  }

  console.error(`[notifications] Couldn't push ${name}: ${result.reason}`);
  if (result.outcome === "unavailable") {
    update({
      nextTryAt: nextTryAt(result.retryAfter),
      lastError: result.reason,
    });
  } else if (result.outcome === "forgotten") {
    // Its other pushes go with it. The browser subscribes again by itself.
    db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, to.id)).run();
  } else {
    // The same push would be rejected again.
    drop();
  }
}

/** Null if there's nothing to push, or it's too old by now. */
function writePush(event: OutboxEvent, now: Date) {
  if (isEmail(event.type)) return null;
  const { push } = definitions[event.type];
  if (!push) return null;

  const staleAt = Date.parse(event.occurredAt) + push.keepForDays * DAY_MS;
  const secondsLeft = Math.floor((staleAt - now.getTime()) / 1000);
  if (secondsLeft <= 0) return null;

  const message: PushMessage = {
    event: event.id,
    title: "Cadence",
    body: shorten(toPlainText(push.text(event.payload)), LONGEST_BODY),
  };
  return { message, secondsLeft };
}

function toPlainText(text: NotificationText) {
  return text
    .map((part) => (typeof part === "string" ? part : part.strong))
    .join("");
}

/**
 * Where a clicked push leads, or null unless this person was sent it. Their
 * browser can hold a push meant for whoever used it before them.
 */
export function findPushedLink(userId: number, eventId: string) {
  const event = db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.id, eventId))
    .get();
  const user = db
    .select({ knockId: users.knockId })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!event || !user || isEmail(event.type)) return null;
  if (!event.recipients.includes(user.knockId)) return null;
  return definitions[event.type].describe(event.payload).link;
}
