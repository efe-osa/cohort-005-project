import { and, eq, isNull } from "drizzle-orm";
import { db } from "~/db";
import { coupons, enrollments, NotificationType, purchases } from "~/db/schema";
import { saveEvent } from "~/lib/notifications/outbox.server";
import { getSeatCounts } from "~/lib/refunds.server";
import { knockIdOf } from "~/lib/users.server";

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

/**
 * Marks the Seat Claimed, enrols the person and tells the Buyer, or does none
 * of them.
 */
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

      const now = new Date().toISOString();
      tx.update(coupons)
        .set({
          redeemedByUserId: userId,
          redeemedAt: now,
        })
        .where(eq(coupons.id, seat.id))
        .run();

      const enrollment = tx
        .insert(enrollments)
        .values({ userId, courseId: seat.courseId })
        .returning()
        .get();

      if (purchase) {
        const seats = getSeatCounts(purchase.id);
        saveEvent(tx, NotificationType.SeatClaimed, {
          references: {
            claimer_id: knockIdOf(userId),
            course_id: seat.courseId,
            claimed: seats.claimedSeats,
            total: seats.totalSeats,
          },
          recipients: [purchase.userId],
          causedBy: userId,
          occurredAt: now,
        });
      }

      return { ok: true, enrollment };
    },
    { behavior: "immediate" }
  );
}
