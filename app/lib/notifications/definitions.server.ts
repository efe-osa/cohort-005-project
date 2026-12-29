import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import {
  courses,
  lessons,
  modules,
  NotificationType,
  purchases,
  refundRequests,
  UserRole,
  users,
} from "~/db/schema";
import { commentLink } from "~/lib/comments";
import { refundRequestLink } from "~/lib/refunds";
import type { Area, NotificationText } from "./feed";

// What each Notification says and does. Names and titles are looked up every
// time one is shown, because Knock and the outbox hold only references.

type Description = { text: NotificationText; link: string };

function define<
  References extends Record<string, string | number>,
>(definition: {
  area: Area | null;
  /**
   * The only things saved with the event and sent to Knock. Ids, never names,
   * amounts or anything people wrote. A person is their Knock id.
   */
  references: z.ZodObject<z.ZodRawShape, "strip", z.ZodTypeAny, References>;
  button: string | null;
  /**
   * The role that makes someone a recipient, if one does. Whoever has lost it
   * by the first try is dropped.
   */
  recipientRole?: UserRole;
  /** Must cope with anything it looks up being gone. */
  describe(references: References): Description;
}) {
  return {
    ...definition,
    /** The same, for data that has been to Knock and back. */
    describe(payload: unknown): Description {
      const parsed = definition.references.safeParse(payload);
      return parsed.success ? definition.describe(parsed.data) : UNREADABLE;
    },
  };
}

const UNREADABLE: Description = {
  text: ["Something happened in Cadence"],
  link: "/courses",
};

export const definitions = {
  [NotificationType.NewReply]: define({
    area: "Learning",
    references: z.object({
      replier_id: z.string(),
      comment_id: z.number(),
      lesson_id: z.number(),
    }),
    button: "Reply",
    describe({ replier_id, comment_id, lesson_id }) {
      const who = { strong: nameOf(replier_id) };
      const lesson = findLesson(lesson_id);
      if (!lesson) {
        return { text: [who, " replied to your discussion"], link: "/courses" };
      }
      return {
        text: [
          who,
          " replied to your discussion on ",
          { strong: lesson.title },
        ],
        link: commentLink(lesson.courseSlug, lesson_id, comment_id),
      };
    },
  }),
  [NotificationType.NewRefundRequest]: define({
    area: "Platform",
    references: z.object({
      buyer_id: z.string(),
      refund_request_id: z.number(),
    }),
    button: "Review request",
    recipientRole: UserRole.Admin,
    describe({ buyer_id, refund_request_id }) {
      const who = { strong: nameOf(buyer_id) };
      const request = findRefundRequest(refund_request_id);
      return {
        text: request
          ? [
              who,
              ` asked for a refund of ${formatAmount(request.amountPaid)} for `,
              { strong: request.courseTitle },
            ]
          : [who, " asked for a refund"],
        link: "/admin/refunds",
      };
    },
  }),
  [NotificationType.RefundRequestApproved]: define({
    area: "Purchases",
    references: z.object({ refund_request_id: z.number() }),
    button: "View refund",
    describe({ refund_request_id }) {
      const link = refundRequestLink(refund_request_id);
      const request = findRefundRequest(refund_request_id);
      if (!request) {
        return { text: ["Your refund request was approved"], link };
      }
      return {
        text: [
          "Your refund request for ",
          { strong: request.courseTitle },
          ` was approved. We're processing your refund of ${formatAmount(request.amountPaid)}.`,
        ],
        link,
      };
    },
  }),
  [NotificationType.RefundRequestDeclined]: define({
    area: "Purchases",
    references: z.object({ refund_request_id: z.number() }),
    button: "Read full reason",
    describe({ refund_request_id }) {
      const link = refundRequestLink(refund_request_id);
      const request = findRefundRequest(refund_request_id);
      if (!request) {
        return { text: ["Your refund request was declined"], link };
      }
      const reason = request.declineReason
        ? ` Reason: ${shorten(request.declineReason, 150)}`
        : "";
      return {
        text: [
          "Your refund request for ",
          { strong: request.courseTitle },
          ` was declined.${reason}`,
        ],
        link,
      };
    },
  }),
};

export type ReferencesOf<Type extends NotificationType> = z.infer<
  (typeof definitions)[Type]["references"]
>;

/** An amount as it reads in a sentence: "$49", or "$49.50". */
function formatAmount(cents: number) {
  return `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;
}

/** At most `limit` characters, cut between words, plus an ellipsis if cut. */
function shorten(text: string, limit: number) {
  // Split by character, so that an emoji is never cut in half.
  const characters = [...text];
  if (characters.length <= limit) return text;

  const start = characters.slice(0, limit + 1).join("");
  const lastSpace = start.search(/\s\S*$/);
  const cut =
    lastSpace > 0
      ? start.slice(0, lastSpace)
      : characters.slice(0, limit).join("");
  return `${cut.trimEnd()}…`;
}

/** Someone's current name, from their Knock id. */
function nameOf(knockId: string) {
  const user = db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.knockId, knockId))
    .get();
  return user?.name ?? "Someone";
}

function findLesson(lessonId: number) {
  return db
    .select({ title: lessons.title, courseSlug: courses.slug })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(eq(lessons.id, lessonId))
    .get();
}

function findRefundRequest(requestId: number) {
  return db
    .select({
      amountPaid: purchases.amountPaid,
      declineReason: refundRequests.declineReason,
      courseTitle: courses.title,
    })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(eq(refundRequests.id, requestId))
    .get();
}
