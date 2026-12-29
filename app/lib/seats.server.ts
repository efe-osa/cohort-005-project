import { and, eq, isNull } from "drizzle-orm";
import { db } from "~/db";
import { coupons, enrollments, purchases } from "~/db/schema";

/** The Seat with this code, unless a refund has taken it away. */
export function getSeatByCode(code: string) {
  return db
    .select()
    .from(coupons)
    .where(and(eq(coupons.code, code), isNull(coupons.removedAt)))
    .get();
}

export function isUserEnrolled(userId: number, courseId: number) {
  const existing = db
    .select()
    .from(enrollments)
    .where(
      and(eq(enrollments.userId, userId), eq(enrollments.courseId, courseId))
    )
    .get();

  return !!existing;
}

type ClaimResult =
  | { ok: true; enrollment: typeof enrollments.$inferSelect }
  | { ok: false; error: string };

/** Marks the Seat Claimed and enrols the person, or does neither. */
export function claimSeat(
  code: string,
  userId: number,
  userCountry: string
): ClaimResult {
  return db.transaction(
    (tx) => {
      const seat = getSeatByCode(code);
      if (!seat) {
        return { ok: false, error: "Coupon not found" };
      }

      if (seat.redeemedByUserId !== null) {
        return { ok: false, error: "Coupon has already been redeemed" };
      }

      if (isUserEnrolled(userId, seat.courseId)) {
        return { ok: false, error: "You are already enrolled in this course" };
      }

      const purchase = tx
        .select()
        .from(purchases)
        .where(eq(purchases.id, seat.purchaseId))
        .get();

      if (purchase?.country && purchase.country !== userCountry) {
        return {
          ok: false,
          error:
            "This coupon can only be redeemed from the same country as the purchaser",
        };
      }

      tx.update(coupons)
        .set({
          redeemedByUserId: userId,
          redeemedAt: new Date().toISOString(),
        })
        .where(eq(coupons.id, seat.id))
        .run();

      const enrollment = tx
        .insert(enrollments)
        .values({ userId, courseId: seat.courseId })
        .returning()
        .get();

      return { ok: true, enrollment };
    },
    { behavior: "immediate" }
  );
}
