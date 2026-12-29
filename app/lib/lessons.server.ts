import { eq } from "drizzle-orm";
import { db } from "~/db";
import { courses, lessons, modules } from "~/db/schema";

/** The lesson's title, and the course it's in. */
export function getCourseForLesson(lessonId: number) {
  return db
    .select({
      lessonTitle: lessons.title,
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
