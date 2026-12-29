import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import {
  outboxEvents,
  pushSends,
  pushSubscriptions,
  users,
} from "~/db/schema";
import { definitions, shorten } from "./definitions.server";
import { isEmail } from "./email.server";
import type { NotificationText } from "./feed";
import type { Transaction } from "./outbox.server";
import { pushKeys, sendPush } from "./push-services.server";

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

/** Sends the pushes that are waiting, oldest event first. */
export async function sendPushes(now: Date) {
  const waiting = db
    .select({ event: outboxEvents, to: pushSubscriptions })
    .from(pushSends)
    .innerJoin(outboxEvents, eq(pushSends.eventId, outboxEvents.id))
    .innerJoin(
      pushSubscriptions,
      eq(pushSends.subscriptionId, pushSubscriptions.id)
    )
    .orderBy(asc(outboxEvents.occurredAt))
    .limit(PUSHES_PER_RUN)
    .all();

  await Promise.all(
    waiting.map(async ({ event, to }) => {
      const problem = await tryPush(event, to, now);
      if (problem !== null) {
        // The host only: the rest of the address is a secret.
        console.error(
          `[notifications] Couldn't push ${event.type} ${event.id} through ${new URL(to.endpoint).host}: ${problem}`
        );
      }
      // Each push gets one try.
      db.delete(pushSends)
        .where(
          and(
            eq(pushSends.eventId, event.id),
            eq(pushSends.subscriptionId, to.id)
          )
        )
        .run();
    })
  );
}

/** What went wrong, or null if nothing did. */
async function tryPush(
  event: OutboxEvent,
  to: typeof pushSubscriptions.$inferSelect,
  now: Date
) {
  const keys = pushKeys();
  if (!keys || isEmail(event.type)) return null;
  const { push } = definitions[event.type];
  if (!push) return null;

  const staleAt = Date.parse(event.occurredAt) + push.keepForDays * DAY_MS;
  const secondsLeft = Math.floor((staleAt - now.getTime()) / 1000);
  if (secondsLeft <= 0) return null;

  try {
    const { ok, status } = await sendPush(
      to,
      {
        event: event.id,
        title: "Cadence",
        body: shorten(toPlainText(push.text(event.payload)), LONGEST_BODY),
      },
      { keys, secondsLeft }
    );
    return ok ? null : String(status);
  } catch (error) {
    return error instanceof Error ? error.name : "unknown error";
  }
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
