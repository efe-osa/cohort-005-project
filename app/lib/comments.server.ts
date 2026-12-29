import { eq } from "drizzle-orm";
import { db } from "~/db";
import {
  comments,
  courses,
  lessons,
  modules,
  NotificationType,
  UserRole,
  users,
} from "~/db/schema";
import { canOpenCourse } from "~/lib/access.server";
import { knockIdOf } from "~/lib/users.server";
import { saveEvent, type Transaction } from "~/lib/notifications/outbox.server";
import { MIN_COMMENT_LENGTH, MAX_COMMENT_LENGTH } from "~/lib/comments";

export function getCourseForLesson(lessonId: number) {
  return db
    .select({
      courseId: courses.id,
      courseTitle: courses.title,
      courseSlug: courses.slug,
      instructorId: courses.instructorId,
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(eq(lessons.id, lessonId))
    .get();
}

export function getCommentById(commentId: number) {
  return db.select().from(comments).where(eq(comments.id, commentId)).get();
}

/** The trimmed body. Throws an error the author can act on if it's not valid. */
export function assertValidBody(body: string) {
  const trimmed = body.trim();
  if (trimmed.length < MIN_COMMENT_LENGTH) {
    throw new Error("Comment cannot be empty");
  }
  if (trimmed.length > MAX_COMMENT_LENGTH) {
    throw new Error(
      `Comment must be ${MAX_COMMENT_LENGTH} characters or fewer`
    );
  }
  return trimmed;
}

/**
 * Starts a Discussion, or adds a Reply when given the comment that started one.
 * The caller checks that the person may post in the course.
 */
export function createComment(
  userId: number,
  lessonId: number,
  parentId: number | null,
  body: string
) {
  const trimmed = assertValidBody(body);

  return db.transaction(
    (tx) => {
      const course = getCourseForLesson(lessonId);
      if (!course) {
        throw new Error("Lesson not found");
      }

      const parent = parentId === null ? null : getCommentById(parentId);
      if (parent === undefined) {
        throw new Error("Parent comment not found");
      }
      if (parent && parent.lessonId !== lessonId) {
        throw new Error("Parent comment belongs to a different lesson");
      }
      if (parent && parent.parentId !== null) {
        throw new Error("Replies can only be one level deep");
      }

      const comment = tx
        .insert(comments)
        .values({ userId, lessonId, parentId, body: trimmed })
        .returning()
        .get();

      if (parent) notifyOfReply(tx, comment, parent.userId, course.courseId);
      else notifyOfDiscussion(tx, comment, course.instructorId);

      return comment;
    },
    { behavior: "immediate" }
  );
}

/** Tells whoever started the Discussion, if they can still open the course. */
function notifyOfReply(
  tx: Transaction,
  reply: typeof comments.$inferSelect,
  starterId: number,
  courseId: number
) {
  if (!canOpenCourse(starterId, courseId)) return;

  saveEvent(tx, NotificationType.NewReply, {
    references: {
      replier_id: knockIdOf(reply.userId),
      comment_id: reply.id,
      lesson_id: reply.lessonId,
    },
    recipients: [starterId],
    causedBy: reply.userId,
    occurredAt: reply.createdAt,
  });
}

/** Tells the course's instructor, unless a Platform Admin started it. */
function notifyOfDiscussion(
  tx: Transaction,
  discussion: typeof comments.$inferSelect,
  instructorId: number
) {
  const starter = tx
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, discussion.userId))
    .get();
  if (starter?.role === UserRole.Admin) return;

  saveEvent(tx, NotificationType.NewDiscussion, {
    references: {
      starter_id: knockIdOf(discussion.userId),
      comment_id: discussion.id,
      lesson_id: discussion.lessonId,
    },
    recipients: [instructorId],
    causedBy: discussion.userId,
    occurredAt: discussion.createdAt,
  });
}
