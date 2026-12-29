import { inArray } from "drizzle-orm";
import type { db } from "~/db";
import { outboxEvents, users, type NotificationType } from "~/db/schema";
import { definitions, type ReferencesOf } from "./definitions.server";

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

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
    .select({ knockId: users.knockId })
    .from(users)
    .where(
      inArray(
        users.id,
        event.recipients.filter((id) => id !== event.causedBy)
      )
    )
    .all();
  if (recipients.length === 0) return;

  const { area, references } = definitions[type];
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
      occurredAt: event.occurredAt,
      nextTryAt: event.occurredAt,
    })
    .run();
}
