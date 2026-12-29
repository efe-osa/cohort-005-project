import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { commentLink } from "~/lib/comments";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const pattern = "/courses/:slug/lessons/:lessonId";
const slug = "test-course";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let lessonId: number;
let otherLessonId: number;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  testDb
    .insert(schema.enrollments)
    .values({ userId: base.user.id, courseId: base.course.id })
    .run();

  const module = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  [lessonId, otherLessonId] = [1, 2].map(
    (position) =>
      testDb
        .insert(schema.lessons)
        .values({ moduleId: module.id, title: `Lesson ${position}`, position })
        .returning()
        .get().id
  );
});

function addComment(parentId: number | null = null, onLesson = lessonId) {
  return testDb
    .insert(schema.comments)
    .values({
      userId: base.user.id,
      lessonId: onLesson,
      parentId,
      body: "Hello",
    })
    .returning()
    .get().id;
}

async function deleteComment(commentId: number) {
  await lessonRoute.action(
    await routeArgs({
      pattern,
      params: { slug, lessonId: String(lessonId) },
      userId: base.user.id,
      form: { intent: "delete-comment", commentId: String(commentId) },
    })
  );
}

/** Opens the lesson with a query string, as the given person. */
async function openLesson(search: string, userId: number | null) {
  return lessonRoute.loader(
    await routeArgs({
      pattern,
      params: { slug, lessonId: String(lessonId) },
      userId,
      search,
    })
  );
}

/** Follows the link to a comment on the lesson, as the enrolled Learner. */
async function follow(commentId: number) {
  const link = new URL(
    commentLink(slug, lessonId, commentId),
    "http://localhost"
  );
  expect(link.pathname).toBe(`/courses/${slug}/lessons/${lessonId}`);
  return openLesson(link.search, base.user.id);
}

describe("a link to a comment", () => {
  it("opens the lesson at a Discussion", async () => {
    addComment();
    const discussion = addComment();

    expect((await follow(discussion)).linkedCommentId).toBe(discussion);
  });

  it("opens the lesson at a Reply", async () => {
    const reply = addComment(addComment());

    expect((await follow(reply)).linkedCommentId).toBe(reply);
  });

  it("opens the lesson at a Reply whose Discussion was deleted", async () => {
    const discussion = addComment();
    const reply = addComment(discussion);
    await deleteComment(discussion);

    expect((await follow(reply)).linkedCommentId).toBe(reply);
  });

  it("opens the lesson normally if the comment was deleted", async () => {
    const discussion = addComment();
    const deletedReply = addComment(discussion);
    addComment(discussion);
    await deleteComment(deletedReply);
    await deleteComment(discussion);
    const normal = await openLesson("", base.user.id);

    expect(await follow(deletedReply)).toEqual(normal);
    expect(await follow(discussion)).toEqual(normal);
  });

  it("opens the lesson normally if the comment isn't on it", async () => {
    addComment();
    const elsewhere = addComment(null, otherLessonId);
    const normal = await openLesson("", base.user.id);

    expect(await follow(elsewhere)).toEqual(normal);
    expect(await follow(9999)).toEqual(normal);
    expect(await openLesson("?comment=nonsense", base.user.id)).toEqual(normal);
  });

  it("gives someone who can't open the lesson the usual response", async () => {
    const discussion = addComment();
    const outsider = testDb
      .insert(schema.users)
      .values({
        name: "Olu",
        email: "olu@example.com",
        role: schema.UserRole.Student,
      })
      .returning()
      .get().id;

    for (const userId of [null, outsider]) {
      const response = await responseOf(
        openLesson(`?comment=${discussion}`, userId)
      );
      expect(response).toEqual(await responseOf(openLesson("", userId)));
      expect(response).toMatchObject({
        body: { canViewContent: false, comments: [], linkedCommentId: null },
      });
    }
  });
});
