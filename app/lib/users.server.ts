import { eq } from "drizzle-orm";
import { db } from "~/db";
import { NotificationType, users, type UserRole } from "~/db/schema";
import { saveEvent } from "~/lib/notifications/outbox.server";

/** The caller checks that `changedBy` is a Platform Admin. */
export function updateUserRole(
  userId: number,
  role: UserRole,
  changedBy: number
) {
  return db.transaction(
    (tx) => {
      const before = tx
        .select({ role: users.role })
        .from(users)
        .where(eq(users.id, userId))
        .get();

      const user = tx
        .update(users)
        .set({ role })
        .where(eq(users.id, userId))
        .returning()
        .get();

      if (before && before.role !== role) {
        saveEvent(tx, NotificationType.RoleChanged, {
          references: { role },
          recipients: [userId],
          causedBy: changedBy,
          occurredAt: new Date().toISOString(),
        });
      }

      return user;
    },
    { behavior: "immediate" }
  );
}

/** The random id that stands for someone at Knock. */
export function knockIdOf(userId: number) {
  const user = db
    .select({ knockId: users.knockId })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!user) throw new Error(`No user ${userId}`);
  return user.knockId;
}
