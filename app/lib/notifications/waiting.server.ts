import { eq } from "drizzle-orm";
import { db } from "~/db";
import {
  refundRequests,
  RefundRequestStatus,
  UserRole,
  users,
} from "~/db/schema";
import { getUnansweredQuestions } from "~/lib/questions.server";
import type { Waiting } from "./feed";

/**
 * Nothing from before launch, or from before someone gained a role, becomes a
 * Notification, so an empty feed can hide work. This says where it is.
 */
export function findWaiting(userId: number): Waiting | null {
  const user = db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .get();

  if (user?.role === UserRole.Admin && hasOpenRefundRequest()) {
    return "refund-requests";
  }
  if (
    user?.role === UserRole.Instructor &&
    getUnansweredQuestions(userId).length > 0
  ) {
    return "discussions";
  }
  return null;
}

function hasOpenRefundRequest() {
  const open = db
    .select({ id: refundRequests.id })
    .from(refundRequests)
    .where(eq(refundRequests.status, RefundRequestStatus.Open))
    .get();
  return open !== undefined;
}
