import { eq } from "drizzle-orm";
import { db } from "~/db";
import { courses, type CourseStatus } from "~/db/schema";

/** The caller checks that the person may change this course. */
export function updateCourseStatus(courseId: number, status: CourseStatus) {
  return db.transaction(
    (tx) =>
      tx
        .update(courses)
        .set({ status, updatedAt: new Date().toISOString() })
        .where(eq(courses.id, courseId))
        .returning()
        .get(),
    { behavior: "immediate" }
  );
}
