import { data } from "react-router";
import { and, asc, count, desc, eq, inArray, max, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { db } from "~/db";
import {
  coupons,
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  purchases,
  refundRequests,
  refunds,
  users,
  videoWatchEvents,
  EmailType,
  LessonProgressStatus,
  NotificationType,
  RefundRequestStatus,
  UserRole,
} from "~/db/schema";
import { absoluteUrl } from "~/lib/notifications/email.server";
import {
  saveEmail,
  saveEvent,
  type Transaction,
} from "~/lib/notifications/outbox.server";
import { refundRequestLink } from "~/lib/refunds";
import { knockIdOf } from "~/lib/users.server";
import { formatPrice } from "~/lib/utils";

// ─── How much of a purchase has been used ───

export type Usage =
  | {
      kind: "personal";
      completedLessons: number;
      totalLessons: number;
      watchedSeconds: number;
    }
  | { kind: "team"; claimedSeats: number; totalSeats: number };

function getLessonIds(courseId: number): number[] {
  return db
    .select({ id: lessons.id })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .all()
    .map((lesson) => lesson.id);
}

function getCourseUsage(userId: number, courseId: number) {
  const lessonIds = getLessonIds(courseId);

  const completed = db
    .selectDistinct({ lessonId: lessonProgress.lessonId })
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        inArray(lessonProgress.lessonId, lessonIds)
      )
    )
    .all();

  // Rewatching costs nothing: only the furthest point in each lesson counts.
  const furthestPerLesson = db
    .select({ furthest: max(videoWatchEvents.positionSeconds) })
    .from(videoWatchEvents)
    .where(
      and(
        eq(videoWatchEvents.userId, userId),
        inArray(videoWatchEvents.lessonId, lessonIds)
      )
    )
    .groupBy(videoWatchEvents.lessonId)
    .all();

  return {
    completedLessons: completed.length,
    totalLessons: lessonIds.length,
    watchedSeconds: furthestPerLesson.reduce(
      (total, row) => total + (row.furthest ?? 0),
      0
    ),
  };
}

/**
 * All the Seats bought with this purchase. One with none at all is not a Team
 * Licence.
 */
export function getSeatCounts(purchaseId: number) {
  const seats = db
    .select({ total: count(), claimed: count(coupons.redeemedByUserId) })
    .from(coupons)
    .where(eq(coupons.purchaseId, purchaseId))
    .get();

  return { totalSeats: seats?.total ?? 0, claimedSeats: seats?.claimed ?? 0 };
}

function getUsage(purchase: {
  id: number;
  userId: number;
  courseId: number;
}): Usage {
  const seats = getSeatCounts(purchase.id);
  if (seats.totalSeats > 0) return { kind: "team", ...seats };
  return {
    kind: "personal",
    ...getCourseUsage(purchase.userId, purchase.courseId),
  };
}

// ─── Refund Eligibility ───

const REFUND_WINDOW_DAYS = 14;

/** Reaching either limit ends Refund Eligibility. */
export const USAGE_LIMITS = {
  completedShare: 0.5,
  watchedSeconds: 2 * 60 * 60,
};

type Purchase = typeof purchases.$inferSelect;

export type RefundEligibility =
  { eligible: true } | { eligible: false; status: 403 | 409; message: string };

function hasOpenRequest(purchaseId: number) {
  const open = db
    .select({ id: refundRequests.id })
    .from(refundRequests)
    .where(
      and(
        eq(refundRequests.purchaseId, purchaseId),
        eq(refundRequests.status, RefundRequestStatus.Open)
      )
    )
    .get();

  return open !== undefined;
}

/** The Buyer's purchases of the course that have been refunded. */
function getRefundedPurchases(userId: number, courseId: number) {
  return db
    .select({ id: purchases.id })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .where(
      and(
        eq(purchases.userId, userId),
        eq(purchases.courseId, courseId),
        eq(refundRequests.status, RefundRequestStatus.Approved)
      )
    )
    .all()
    .map(({ id }) => ({ id, isTeamLicence: getSeatCounts(id).totalSeats > 0 }));
}

// The window is counted in whole days, not hours — someone who buys at 23:00
// should still get the whole of their fourteenth day.
function calendarDay(when: Date): string {
  const month = String(when.getMonth() + 1).padStart(2, "0");
  const day = String(when.getDate()).padStart(2, "0");
  return `${when.getFullYear()}-${month}-${day}`;
}

function lastDayOfWindow(purchasedAt: string): string {
  const deadline = new Date(purchasedAt);
  deadline.setDate(deadline.getDate() + REFUND_WINDOW_DAYS);
  return calendarDay(deadline);
}

/**
 * Whether the Buyer can make a Refund Request for this purchase now, and if
 * not, why. The course page and the refund action both ask here, so what is
 * offered is what is accepted.
 */
export function getRefundEligibility(purchase: Purchase): RefundEligibility {
  const { userId, courseId } = purchase;
  const refuse = (message: string, status: 403 | 409 = 403) => ({
    eligible: false as const,
    status,
    message,
  });

  if (hasOpenRequest(purchase.id)) {
    return refuse(
      "You already have an open refund request for this purchase.",
      409
    );
  }

  const seats = getSeatCounts(purchase.id);
  const refunded = getRefundedPurchases(userId, courseId);

  if (refunded.some(({ id }) => id === purchase.id)) {
    return refuse("This purchase has already been refunded.");
  }

  // Someone who buys the course for themselves again after a refund cannot have
  // another. Team Licences are each judged on their own.
  if (
    seats.totalSeats === 0 &&
    refunded.some(({ isTeamLicence }) => !isTeamLicence)
  ) {
    return refuse(
      "You have already had a refund for this course, so it cannot be refunded again."
    );
  }

  if (seats.claimedSeats > 0) {
    return refuse("A claimed team seat cannot be refunded.");
  }

  if (calendarDay(new Date()) > lastDayOfWindow(purchase.createdAt)) {
    return refuse(`The ${REFUND_WINDOW_DAYS}-day refund window has closed.`);
  }

  // A Team Licence is used by claiming its Seats, checked above. The Buyer's own
  // progress comes from access that the Team Licence did not give them.
  const usage = getUsage(purchase);
  if (usage.kind === "team") return { eligible: true };

  if (
    usage.totalLessons > 0 &&
    usage.completedLessons / usage.totalLessons >= USAGE_LIMITS.completedShare
  ) {
    return refuse(
      "You have completed too much of this course to request a refund."
    );
  }
  if (usage.watchedSeconds >= USAGE_LIMITS.watchedSeconds) {
    return refuse(
      "You have watched too much of this course to request a refund."
    );
  }

  return { eligible: true };
}

/**
 * The purchases of the course that the Buyer can make a Refund Request for now,
 * newest first. A purchase with no Seats is one they made for themselves.
 */
export function listRefundablePurchases(userId: number, courseId: number) {
  return db
    .select()
    .from(purchases)
    .where(and(eq(purchases.userId, userId), eq(purchases.courseId, courseId)))
    .orderBy(desc(purchases.createdAt), desc(purchases.id))
    .all()
    .filter((purchase) => getRefundEligibility(purchase).eligible)
    .map((purchase) => ({
      id: purchase.id,
      totalSeats: getSeatCounts(purchase.id).totalSeats,
      amount: purchase.amountPaid,
      purchasedAt: purchase.createdAt,
    }));
}

// ─── Review ───

const reviewer = alias(users, "reviewer");

function selectRefundRequests() {
  return db
    .select({
      id: refundRequests.id,
      status: refundRequests.status,
      reason: refundRequests.reason,
      requestedAt: refundRequests.requestedAt,
      decidedAt: refundRequests.decidedAt,
      decidedByName: reviewer.name,
      declineReason: refundRequests.declineReason,
      undeliveredEmails: refundRequests.undeliveredEmails,
      refund: { status: refunds.status, amount: refunds.amount },
      purchaseId: purchases.id,
      purchasedAt: purchases.createdAt,
      amountPaid: purchases.amountPaid,
      buyerId: purchases.userId,
      buyerName: users.name,
      buyerEmail: users.email,
      courseId: purchases.courseId,
      courseTitle: courses.title,
      courseSlug: courses.slug,
    })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .leftJoin(refunds, eq(refunds.refundRequestId, refundRequests.id))
    .leftJoin(reviewer, eq(refundRequests.decidedByUserId, reviewer.id))
    .$dynamic();
}

type RefundRequestRow = ReturnType<
  ReturnType<typeof selectRefundRequests>["all"]
>[number];

function withUsage(row: RefundRequestRow) {
  return {
    ...row,
    usage: getUsage({
      id: row.purchaseId,
      userId: row.buyerId,
      courseId: row.courseId,
    }),
  };
}

/** Open requests oldest first, then the decided ones, latest decision first. */
export function listRefundRequests() {
  return {
    open: selectRefundRequests()
      .where(eq(refundRequests.status, RefundRequestStatus.Open))
      .orderBy(asc(refundRequests.requestedAt), asc(refundRequests.id))
      .all()
      .map(withUsage),
    decided: selectRefundRequests()
      .where(ne(refundRequests.status, RefundRequestStatus.Open))
      .orderBy(desc(refundRequests.decidedAt), desc(refundRequests.id))
      .all()
      .map(withUsage),
  };
}

/**
 * Makes a Refund Request, and saves an email confirming it to the Buyer. Throws
 * if the purchase isn't eligible. The caller checks that the purchase is the
 * Buyer's.
 */
export function makeRefundRequest(
  purchase: Purchase,
  buyer: { name: string; email: string },
  course: { title: string },
  reason: string
) {
  db.transaction(
    (tx) => {
      // Checked in the same transaction as the insert, or a double submit could
      // make two Open requests.
      const eligibility = getRefundEligibility(purchase);

      if (!eligibility.eligible) {
        throw data(eligibility.message, { status: eligibility.status });
      }

      const request = tx
        .insert(refundRequests)
        .values({ purchaseId: purchase.id, reason })
        .returning()
        .get();

      const platformAdmins = tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, UserRole.Admin))
        .all();
      saveEvent(tx, NotificationType.NewRefundRequest, {
        references: {
          buyer_id: knockIdOf(purchase.userId),
          refund_request_id: request.id,
        },
        recipients: platformAdmins.map(({ id }) => id),
        causedBy: purchase.userId,
        occurredAt: request.requestedAt,
      });
      emailBuyer(tx, EmailType.RefundRequestMade, {
        request: {
          id: request.id,
          buyerId: purchase.userId,
          buyerName: buyer.name,
          buyerEmail: buyer.email,
        },
        subject: `Refund requested — ${course.title}`,
        lines: [
          `We have your refund request for "${course.title}".`,
          `The refund is for ${formatPrice(purchase.amountPaid)}, the amount you paid.`,
          "",
          "Our team reviews every refund request by hand. You do not need to do anything else. The decision will appear in your Notifications.",
        ],
        occurredAt: request.requestedAt,
      });
    },
    { behavior: "immediate" }
  );
}

/**
 * A Buyer's own requests, for Settings. Open ones first in the order they were
 * made, then the decided ones, latest decision first. Leaves out who decided.
 */
export function listBuyerRefundRequests(buyerId: number) {
  const rows = db
    .select({
      id: refundRequests.id,
      status: refundRequests.status,
      reason: refundRequests.reason,
      requestedAt: refundRequests.requestedAt,
      decidedAt: refundRequests.decidedAt,
      declineReason: refundRequests.declineReason,
      refund: { status: refunds.status, amount: refunds.amount },
      amountPaid: purchases.amountPaid,
      courseTitle: courses.title,
      courseSlug: courses.slug,
    })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .leftJoin(refunds, eq(refunds.refundRequestId, refundRequests.id))
    .where(eq(purchases.userId, buyerId))
    .orderBy(
      desc(refundRequests.decidedAt),
      asc(refundRequests.requestedAt),
      asc(refundRequests.id)
    )
    .all();

  return {
    open: rows.filter((row) => row.status === RefundRequestStatus.Open),
    decided: rows.filter((row) => row.status !== RefundRequestStatus.Open),
  };
}

/**
 * The request, if this Platform Admin may decide it. Throws otherwise. Call it
 * inside the transaction that writes the decision.
 */
function getDecidableRequest(requestId: number, adminId: number) {
  const request = selectRefundRequests()
    .where(eq(refundRequests.id, requestId))
    .get();

  if (!request) throw data("Refund request not found.", { status: 404 });

  if (request.status !== RefundRequestStatus.Open) {
    throw data("This refund request has already been decided.", {
      status: 409,
    });
  }

  if (request.buyerId === adminId) {
    throw data("You cannot decide your own refund request.", { status: 403 });
  }

  return request;
}

function notifyOfDecision(
  tx: Transaction,
  type:
    | NotificationType.RefundRequestApproved
    | NotificationType.RefundRequestDeclined,
  decision: {
    request: { id: number; buyerId: number };
    adminId: number;
    decidedAt: string;
  }
) {
  saveEvent(tx, type, {
    references: { refund_request_id: decision.request.id },
    recipients: [decision.request.buyerId],
    causedBy: decision.adminId,
    occurredAt: decision.decidedAt,
  });
}

/** Gives nothing away, because a phone may show it while locked. */
function decisionSubject(request: { courseTitle: string }) {
  return `There's a decision on your refund request for ${request.courseTitle}`;
}

/** Saves an email to the Buyer, who can't turn these off. */
function emailBuyer(
  tx: Transaction,
  type: EmailType,
  email: {
    request: {
      id: number;
      buyerId: number;
      buyerName: string;
      buyerEmail: string;
    };
    subject: string;
    lines: string[];
    occurredAt: string;
  }
) {
  const { request, subject, lines, occurredAt } = email;
  saveEmail(tx, type, {
    to: { knockId: knockIdOf(request.buyerId), address: request.buyerEmail },
    content: {
      refund_request_id: request.id,
      subject,
      text: [`Hi ${request.buyerName},`, "", ...lines].join("\n"),
      link: absoluteUrl(refundRequestLink(request.id)),
    },
    occurredAt,
  });
}

/**
 * Approves the request, creates its Refund, and takes back what the purchase
 * gave: the Unclaimed Seats of a Team Licence, or the Buyer's own access.
 * Progress is kept, so that buying the course again brings it back.
 */
export function approveRefundRequest(requestId: number, adminId: number) {
  db.transaction(
    (tx) => {
      const request = getDecidableRequest(requestId, adminId);
      const seats = getSeatCounts(request.purchaseId);
      const isTeamLicence = seats.totalSeats > 0;

      if (seats.claimedSeats > 0) {
        throw data(
          "A seat of this team licence has been claimed, so the request can only be declined.",
          { status: 409 }
        );
      }

      const now = new Date().toISOString();

      tx.update(refundRequests)
        .set({
          status: RefundRequestStatus.Approved,
          decidedAt: now,
          decidedByUserId: adminId,
        })
        .where(eq(refundRequests.id, requestId))
        .run();

      tx.insert(refunds)
        .values({ refundRequestId: requestId, amount: request.amountPaid })
        .run();

      if (isTeamLicence) {
        tx.update(coupons)
          .set({ removedAt: now })
          .where(eq(coupons.purchaseId, request.purchaseId))
          .run();
      } else {
        tx.delete(enrollments)
          .where(
            and(
              eq(enrollments.userId, request.buyerId),
              eq(enrollments.courseId, request.courseId)
            )
          )
          .run();
      }

      notifyOfDecision(tx, NotificationType.RefundRequestApproved, {
        request,
        adminId,
        decidedAt: now,
      });
      emailBuyer(tx, EmailType.RefundRequestApproved, {
        request,
        subject: decisionSubject(request),
        lines: [
          `We have approved your refund request for "${request.courseTitle}".`,
          `We are now processing your refund of ${formatPrice(request.amountPaid)}, the amount you paid.`,
          "",
          isTeamLicence
            ? "The seats you bought have been removed, and their codes no longer work."
            : "Your access to the course has ended. We have kept your progress, so it will be there if you ever buy the course again.",
        ],
        occurredAt: now,
      });
    },
    { behavior: "immediate" }
  );
}

export function declineRefundRequest(
  requestId: number,
  adminId: number,
  declineReason: string
) {
  db.transaction(
    (tx) => {
      const request = getDecidableRequest(requestId, adminId);
      const now = new Date().toISOString();

      tx.update(refundRequests)
        .set({
          status: RefundRequestStatus.Declined,
          decidedAt: now,
          decidedByUserId: adminId,
          declineReason,
        })
        .where(eq(refundRequests.id, requestId))
        .run();

      notifyOfDecision(tx, NotificationType.RefundRequestDeclined, {
        request,
        adminId,
        decidedAt: now,
      });
      emailBuyer(tx, EmailType.RefundRequestDeclined, {
        request,
        subject: decisionSubject(request),
        lines: [
          `We have declined your refund request for "${request.courseTitle}".`,
          "",
          "The reason:",
          declineReason,
          "",
          "Nothing about your purchase has changed.",
        ],
        occurredAt: now,
      });
    },
    { behavior: "immediate" }
  );
}
