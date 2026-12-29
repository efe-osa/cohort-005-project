import { eq } from "drizzle-orm";
import { db } from "~/db";
import { users, type UserRole } from "~/db/schema";

/** The caller checks that the person making the change is a Platform Admin. */
export function updateUserRole(userId: number, role: UserRole) {
  return db.transaction(
    (tx) =>
      tx
        .update(users)
        .set({ role })
        .where(eq(users.id, userId))
        .returning()
        .get(),
    { behavior: "immediate" }
  );
}
