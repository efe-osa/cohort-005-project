import { db } from "~/db";
import { courses, enrollments, UserRole, users } from "~/db/schema";

// People and the course from `seedBaseData`, for route tests. `~/db` is whatever
// the test file put in its place.

export function createUser(name: string, role = UserRole.Student) {
  return db
    .insert(users)
    .values({ name, email: `${name.toLowerCase()}@example.com`, role })
    .returning()
    .get();
}

/** Gives back only their id. */
export function addUser(name: string, role?: UserRole) {
  return createUser(name, role).id;
}

/** The first course, which is the only one unless a test adds another. */
export function testCourse() {
  const course = db.select().from(courses).orderBy(courses.id).get();
  if (!course) throw new Error("Call seedBaseData first.");
  return course;
}

export function enrol(userId: number) {
  db.insert(enrollments).values({ userId, courseId: testCourse().id }).run();
}
