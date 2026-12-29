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
