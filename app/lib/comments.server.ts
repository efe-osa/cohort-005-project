import { eq } from "drizzle-orm";
import { db } from "~/db";
import { comments, courses, lessons, modules } from "~/db/schema";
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
      if (!getCourseForLesson(lessonId)) {
        throw new Error("Lesson not found");
      }

      if (parentId !== null) {
        const parent = getCommentById(parentId);
        if (!parent) {
          throw new Error("Parent comment not found");
        }
        if (parent.lessonId !== lessonId) {
          throw new Error("Parent comment belongs to a different lesson");
        }
        if (parent.parentId !== null) {
          throw new Error("Replies can only be one level deep");
        }
      }

      return tx
        .insert(comments)
        .values({ userId, lessonId, parentId, body: trimmed })
        .returning()
        .get();
    },
    { behavior: "immediate" }
  );
}
