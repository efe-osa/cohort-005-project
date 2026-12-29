import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import {
  courses,
  CourseStatus,
  lessons,
  modules,
  NotificationType,
  UserRole,
  users,
} from "~/db/schema";
import { commentLink } from "~/lib/comments";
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

  [NotificationType.NewDiscussion]: define({
    area: "Teaching",
    references: z.object({
      starter_id: z.string(),
      comment_id: z.number(),
      lesson_id: z.number(),
    }),
    button: "Reply",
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
