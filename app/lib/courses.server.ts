import { eq } from "drizzle-orm";
import { db } from "~/db";
import { courses, NotificationType, type CourseStatus } from "~/db/schema";
import { saveEvent } from "~/lib/notifications/outbox.server";

/**
 * Tells the course's instructor, unless they changed it themselves. The caller
 * checks that `changedBy` is its instructor or a Platform Admin.
 */
export function updateCourseStatus(
  courseId: number,
  status: CourseStatus,
  changedBy: number
) {
  return db.transaction(
    (tx) => {
      const before = tx
        .select({ status: courses.status })
        .from(courses)
        .where(eq(courses.id, courseId))
        .get();

      const now = new Date().toISOString();
      const course = tx
        .update(courses)
        .set({ status, updatedAt: now })
        .where(eq(courses.id, courseId))
        .returning()
        .get();

      if (before && before.status !== status) {
        saveEvent(tx, NotificationType.CourseStatusChanged, {
          references: { course_id: courseId, from: before.status, to: status },
          recipients: [course.instructorId],
          causedBy: changedBy,
          occurredAt: now,
        });
      }

      return course;
    },
    { behavior: "immediate" }
  );
}
