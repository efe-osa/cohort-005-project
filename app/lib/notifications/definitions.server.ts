import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "~/db";
import {
  courses,
  lessons,
  modules,
  NotificationType,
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
   * amounts or anything people wrote. A person is their Knock id.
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

function findLesson(lessonId: number) {
  return db
    .select({ title: lessons.title, courseSlug: courses.slug })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(eq(lessons.id, lessonId))
    .get();
}
