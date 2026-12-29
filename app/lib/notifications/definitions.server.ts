import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import {
  courses,
  CourseStatus,
  lessons,
  modules,
  NotificationType,
  PushType,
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
   * amounts or anything people wrote. A person is their Knock id. What can't be
   * looked up later, such as the status a course had before, goes here too.
   */
  references: z.ZodObject<z.ZodRawShape, "strip", z.ZodTypeAny, References>;
  button: string | null;
  /**
   * The role that makes someone a recipient, if one does. Whoever has lost it
   * by the first try is dropped.
   */
  recipientRole?: UserRole;
  /** Left out for a type that is only shown in the feed. */
  push?: {
    /** The switch in Settings that turns it off. */
    type: PushType;
    /** How long after it happened it's still worth pushing. */
    keepForDays: number;
    /**
     * Left out if it says the same as the feed. Anyone near the screen can read
     * a push, so it never has an amount, an outcome or a reason.
     */
    text?(references: References): NotificationText;
  };
  /** Must cope with anything it looks up being gone. */
  describe(references: References): Description;
}) {
  const { push } = definition;

  /** The same, for data that has been to Knock and back. */
  function describe(payload: unknown): Description {
    const parsed = definition.references.safeParse(payload);
    return parsed.success ? definition.describe(parsed.data) : UNREADABLE;
  }

  return {
    ...definition,
    describe,
    push: push && {
      ...push,
      text(payload: unknown): NotificationText {
        if (!push.text) return describe(payload).text;
        const parsed = definition.references.safeParse(payload);
        return parsed.success ? push.text(parsed.data) : UNREADABLE.text;
      },
    },
  };
}

const UNREADABLE: Description = {
  text: ["Something happened in Cadence"],
  link: "/courses",
};

// The same for both, so that a push doesn't say which it was.
const refundDecisionPush = {
  type: PushType.RefundDecisions,
  keepForDays: 7,
  text: ({ refund_request_id }: { refund_request_id: number }) =>
    withCourseOf(
      refund_request_id,
      "There's a decision on your refund request"
    ),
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
    push: { type: PushType.Replies, keepForDays: 3 },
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

  [NotificationType.NewDiscussion]: define({
    area: "Teaching",
    references: z.object({
      starter_id: z.string(),
      comment_id: z.number(),
      lesson_id: z.number(),
    }),
    button: "Reply",
    push: { type: PushType.NewDiscussions, keepForDays: 3 },
    describe({ starter_id, comment_id, lesson_id }) {
      const who = { strong: nameOf(starter_id) };
      const lesson = findLesson(lesson_id);
      if (!lesson) {
        return {
          text: [who, " started a discussion in your course"],
          link: "/instructor",
        };
      }
      return {
        text: [
          who,
          " started a discussion on ",
          { strong: lesson.title },
          " in ",
          { strong: lesson.courseTitle },
        ],
        link: commentLink(lesson.courseSlug, lesson_id, comment_id),
      };
    },
  }),

  [NotificationType.CourseStatusChanged]: define({
    area: "Teaching",
    references: z.object({
      course_id: z.number(),
      from: z.nativeEnum(CourseStatus),
      to: z.nativeEnum(CourseStatus),
    }),
    button: null,
    push: { type: PushType.CourseStatusChanges, keepForDays: 7 },
    describe({ course_id, from, to }) {
      const title = findCourseTitle(course_id);
      return {
        text: [
          title === undefined ? "Your course" : { strong: title },
          ` was changed from ${STATUS_NAMES[from]} to ${STATUS_NAMES[to]} by a Platform Admin`,
        ],
        link: title === undefined ? "/instructor" : `/instructor/${course_id}`,
      };
    },
  }),

  [NotificationType.SeatClaimed]: define({
    area: "Team",
    references: z.object({
      claimer_id: z.string(),
      course_id: z.number(),
      // As they were at the time, or every older one would change too.
      claimed: z.number(),
      total: z.number(),
    }),
    button: null,
    describe({ claimer_id, course_id, claimed, total }) {
      const title = findCourseTitle(course_id);
      return {
        text: [
          { strong: nameOf(claimer_id) },
          " claimed a seat in ",
          title === undefined ? "your course" : { strong: title },
          `. ${claimed} of ${total} claimed.`,
        ],
        link: "/team",
      };
    },
  }),

  [NotificationType.RoleChanged]: define({
    area: null,
    references: z.object({ role: z.nativeEnum(UserRole) }),
    button: null,
    describe({ role }) {
      const { name, mainPage } = ROLES[role];
      return {
        text: ["Your role is now ", { strong: name }],
        link: mainPage,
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
    push: {
      type: PushType.NewRefundRequests,
      keepForDays: 3,
      text: ({ refund_request_id }) =>
        withCourseOf(refund_request_id, "New refund request"),
    },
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
    push: refundDecisionPush,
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
    push: refundDecisionPush,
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

const ROLES: Record<UserRole, { name: string; mainPage: string }> = {
  [UserRole.Student]: { name: "Student", mainPage: "/dashboard" },
  [UserRole.Instructor]: { name: "Instructor", mainPage: "/instructor" },
  [UserRole.Admin]: { name: "Platform Admin", mainPage: "/admin/users" },
};

const STATUS_NAMES: Record<CourseStatus, string> = {
  [CourseStatus.Draft]: "Draft",
  [CourseStatus.Published]: "Published",
  [CourseStatus.Archived]: "Archived",
};

export type ReferencesOf<Type extends NotificationType> = z.infer<
  (typeof definitions)[Type]["references"]
>;

/** Adds the course a Refund Request is about, if the request is still there. */
function withCourseOf(requestId: number, text: string): NotificationText {
  const request = findRefundRequest(requestId);
  return request ? [`${text} for `, { strong: request.courseTitle }] : [text];
}

/** An amount as it reads in a sentence: "$49", or "$49.50". */
function formatAmount(cents: number) {
  return `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;
}

/** At most `limit` characters, cut between words, plus an ellipsis if cut. */
export function shorten(text: string, limit: number) {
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

function findCourseTitle(courseId: number) {
  return db
    .select({ title: courses.title })
    .from(courses)
    .where(eq(courses.id, courseId))
    .get()?.title;
}

function findLesson(lessonId: number) {
  return db
    .select({
      title: lessons.title,
      courseTitle: courses.title,
      courseSlug: courses.slug,
    })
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
