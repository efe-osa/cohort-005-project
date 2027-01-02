import { and, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import {
  outboxEvents,
  OutboxStatus,
  users,
  type EmailType,
  type NotificationType,
} from "~/db/schema";
import { definitions, type ReferencesOf } from "./definitions.server";
import { nextDeliveryCheck } from "./deliveries.server";
import { isEmail, type EmailContent } from "./email.server";
import { whoHasTypeOn } from "./push-types.server";
import { savePushes } from "./pushes.server";

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type OutboxEvent = typeof outboxEvents.$inferSelect;

/**
 * Saves an event for the background job to send. Call it in the transaction
 * that makes the change, so that neither can happen without the other.
 *
 * Nobody is told about their own action, so `causedBy` is dropped from the
 * recipients. If that leaves nobody, nothing is saved.
 */
export function saveEvent<Type extends NotificationType>(
  tx: Transaction,
  type: Type,
  event: {
    references: ReferencesOf<Type>;
    /** User ids. */
    recipients: number[];
    /** The user id of whoever did it. */
    causedBy: number;
    occurredAt: string;
  }
) {
  const recipients = tx
    .select({ id: users.id, knockId: users.knockId, role: users.role })
    .from(users)
    .where(
      inArray(
        users.id,
        event.recipients.filter((id) => id !== event.causedBy)
      )
    )
    .all();
  if (recipients.length === 0) return;

  const { area, references, push } = definitions[type];
  // Decided now, because a switch only affects events from then on.
  const pushTo = push && whoHasTypeOn(tx, recipients, push.type);
  tx.insert(outboxEvents)
    .values({
      type,
      payload: {
        // Parsing drops anything that isn't one of the type's references.
        ...references.parse(event.references),
        ...(area && { area }),
        occurred_at: event.occurredAt,
      },
      recipients: recipients.map(({ knockId }) => knockId),
      pushRecipients: pushTo?.map(({ knockId }) => knockId),
      occurredAt: event.occurredAt,
      nextTryAt: event.occurredAt,
    })
    .run();
}

/**
 * Saves an email for the background job to send, like `saveEvent`. Knock keeps
 * the address on the person's profile, so give it nothing else about them.
 */
export function saveEmail(
  tx: Transaction,
  type: EmailType,
  email: {
    to: { knockId: string; address: string };
    content: EmailContent;
    occurredAt: string;
  }
) {
  tx.insert(outboxEvents)
    .values({
      type,
      payload: { ...email.content, occurred_at: email.occurredAt },
      recipients: [email.to.knockId],
      emailAddress: email.to.address,
      occurredAt: email.occurredAt,
      nextTryAt: email.occurredAt,
    })
    .run();
}

/**
 * Marks an event that Knock has, and saves its pushes for the job to send.
 * Together, so that a crash can't lose them. `event` is as it was last read: if
 * it has another status by now, nothing happens, so its pushes are saved once.
 */
export function acceptEvent(event: OutboxEvent, acceptedAt: Date) {
  db.transaction(
    (tx) => {
      const { changes } = tx
        .update(outboxEvents)
        .set({
          status: OutboxStatus.Accepted,
          acceptedAt: acceptedAt.toISOString(),
          lastError: null,
          rejection: null,
          gaveUpAt: null,
          reportedAt: null,
          ...(isEmail(event.type) && {
            checkDeliveryAt: nextDeliveryCheck(acceptedAt),
          }),
        })
        .where(
          and(
            eq(outboxEvents.id, event.id),
            eq(outboxEvents.status, event.status)
          )
        )
        .run();
      if (changes > 0) savePushes(tx, event);
    },
    { behavior: "immediate" }
  );
}
