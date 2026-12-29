import { describe, it, expect, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as questionsRoute from "./instructor.questions";
import * as courseEditorRoute from "./instructor.$courseId";
import * as manageCoursesRoute from "./admin.courses";
import * as manageUsersRoute from "./admin.users";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as redeemRoute from "./redeem.$code";
import * as teamRoute from "./team";
import { getAccess } from "~/lib/access.server";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const slug = "test-course";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let adminId: number;
let lessonId: number;
let otherLessonId: number;

function addUser(name: string, role = schema.UserRole.Student) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name.toLowerCase()}@example.com`, role })
    .returning()
    .get().id;
}

function enrol(userId: number) {
  testDb
    .insert(schema.enrollments)
    .values({ userId, courseId: base.course.id })
    .run();
}

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  adminId = addUser("Ada", schema.UserRole.Admin);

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

// ─── What people do, through the routes they do it with ───

async function postOnLesson(
  userId: number,
  body: string,
  parentId?: number,
  onLesson = lessonId
) {
  return responseOf(
    lessonRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/lessons/:lessonId",
        params: { slug, lessonId: String(onLesson) },
        userId,
        form: {
          intent: "create-comment",
          body,
          ...(parentId !== undefined && { parentId: String(parentId) }),
        },
      })
    )
  );
}

async function replyFromQuestions(
  userId: number,
  commentId: number,
  body: string
) {
  return responseOf(
    questionsRoute.action(
      await routeArgs({
        pattern: "/instructor/questions",
        params: {},
        userId,
        form: { intent: "reply", commentId: String(commentId), body },
      })
    )
  );
}

/** The lesson's Discussions, as its instructor sees them. */
async function discussions(onLesson = lessonId) {
  const { comments } = await lessonRoute.loader(
    await routeArgs({
      pattern: "/courses/:slug/lessons/:lessonId",
      params: { slug, lessonId: String(onLesson) },
      userId: base.instructor.id,
    })
  );
  return comments;
}

async function startDiscussion() {
  enrol(base.user.id);
  await postOnLesson(base.user.id, "How does this work?");
  const [discussion] = await discussions();
  return discussion.id;
}

async function editCourseStatus(userId: number, status: string) {
  return responseOf(
    courseEditorRoute.action(
      await routeArgs({
        pattern: "/instructor/:courseId",
        params: { courseId: String(base.course.id) },
        userId,
        form: { intent: "update-status", status },
      })
    )
  );
}

async function manageCourseStatus(userId: number, status: string) {
  return responseOf(
    manageCoursesRoute.action(
      await routeArgs({
        pattern: "/admin/courses",
        params: {},
        userId,
        form: {
          intent: "update-status",
          courseId: String(base.course.id),
          status,
        },
      })
    )
  );
}

async function courseStatus() {
  const { courses } = await manageCoursesRoute.loader(
    await routeArgs({ pattern: "/admin/courses", params: {}, userId: adminId })
  );
  return courses.find((course) => course.id === base.course.id)?.status;
}

async function changeRole(byUserId: number, userId: number, role: string) {
  return responseOf(
    manageUsersRoute.action(
      await routeArgs({
        pattern: "/admin/users",
        params: {},
        userId: byUserId,
        form: { intent: "update-role", userId: String(userId), role },
      })
    )
  );
}

async function roleOf(userId: number) {
  const { users } = await manageUsersRoute.loader(
    await routeArgs({ pattern: "/admin/users", params: {}, userId: adminId })
  );
  return users.find((user) => user.id === userId)?.role;
}

async function buySeats(quantity: number) {
  await responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug },
        userId: base.user.id,
        country: "US",
        form: { intent: "confirm-team-purchase", quantity: String(quantity) },
      })
    )
  );
  return seats();
}

async function seats() {
  const team = await teamRoute.loader(
    await routeArgs({ pattern: "/team", params: {}, userId: base.user.id })
  );
  return team.couponRows;
}

async function claimSeat(code: string, userId: number, country = "US") {
  return responseOf(
    redeemRoute.action(
      await routeArgs({
        pattern: "/redeem/:code",
        params: { code },
        userId,
        country,
        form: { intent: "confirm-redeem" },
      })
    )
  );
}

async function isEnrolled(userId: number) {
  const { request } = await routeArgs({
    pattern: "/courses/:slug",
    params: { slug },
    userId,
  });
  return (await getAccess(request, base.course.id)).enrolled;
}

/** How many Seats are Claimed, as the Team page shows them. */
async function claimedSeats() {
  return (await seats()).filter((seat) => seat.redeemedByEmail !== null).length;
}

// ─── Tests ───

describe("posting a comment", () => {
  it("starts a Discussion from the lesson page", async () => {
    enrol(base.user.id);

    expect(await postOnLesson(base.user.id, "  Hello  ")).toMatchObject({
      body: { ok: true },
    });

    expect(await discussions()).toMatchObject([
      { body: "Hello", author: { id: base.user.id }, replies: [] },
    ]);
  });

  it("adds a Reply from the lesson page", async () => {
    const id = await startDiscussion();

    await postOnLesson(base.instructor.id, "Like this.", id);

    expect(await discussions()).toMatchObject([
      {
        id,
        replies: [{ body: "Like this.", author: { id: base.instructor.id } }],
      },
    ]);
  });

  it("adds a Reply from the Questions screen", async () => {
    const id = await startDiscussion();

    expect(
      await replyFromQuestions(base.instructor.id, id, "  Like this.  ")
    ).toMatchObject({ body: { ok: true } });

    expect(await discussions()).toMatchObject([
      {
        id,
        replies: [{ body: "Like this.", author: { id: base.instructor.id } }],
      },
    ]);
  });

  it.each([
    ["empty", "   ", "Comment cannot be empty"],
    ["too long", "a".repeat(5001), "Comment must be 5000 characters or fewer"],
  ])("refuses one that is %s, both ways", async (_, body, error) => {
    const id = await startDiscussion();

    const refused = { body: { ok: false, error } };
    expect(await postOnLesson(base.instructor.id, body, id)).toMatchObject(
      refused
    );
    expect(
      await replyFromQuestions(base.instructor.id, id, body)
    ).toMatchObject(refused);

    expect(await discussions()).toMatchObject([{ id, replies: [] }]);
  });

  it("refuses a Reply to a Reply, both ways", async () => {
    const id = await startDiscussion();
    await postOnLesson(base.instructor.id, "Like this.", id);
    const [{ replies }] = await discussions();

    const refused = {
      body: { ok: false, error: "Replies can only be one level deep" },
    };
    expect(
      await postOnLesson(base.user.id, "Thanks", replies[0].id)
    ).toMatchObject(refused);
    expect(
      await replyFromQuestions(base.instructor.id, replies[0].id, "Thanks")
    ).toMatchObject(refused);
  });

  it("refuses a Reply posted on a different lesson", async () => {
    const id = await startDiscussion();

    expect(
      await postOnLesson(base.user.id, "Me too", id, otherLessonId)
    ).toMatchObject({
      body: {
        ok: false,
        error: "Parent comment belongs to a different lesson",
      },
    });

    expect(await discussions(otherLessonId)).toEqual([]);
  });
});

describe("changing a course's status", () => {
  it("works from the instructor's course page", async () => {
    expect(await editCourseStatus(base.instructor.id, "draft")).toMatchObject({
      body: { success: true, field: "status" },
    });
    expect(await courseStatus()).toBe("draft");
  });

  it("works from Manage Courses", async () => {
    expect(await manageCourseStatus(adminId, "archived")).toMatchObject({
      body: { success: true },
    });
    expect(await courseStatus()).toBe("archived");
  });

  it("refuses people who may not, both ways", async () => {
    const other = addUser("Olu", schema.UserRole.Instructor);

    expect(await editCourseStatus(other, "draft")).toMatchObject({
      status: 403,
    });
    expect(await manageCourseStatus(base.instructor.id, "draft")).toMatchObject(
      { status: 403 }
    );
    expect(await courseStatus()).toBe("published");
  });
});

describe("changing a role", () => {
  it("gives the person their new role", async () => {
    expect(await changeRole(adminId, base.user.id, "instructor")).toMatchObject(
      { body: { success: true } }
    );
    expect(await roleOf(base.user.id)).toBe("instructor");
  });

  it("is only for Platform Admins", async () => {
    expect(await changeRole(base.user.id, base.user.id, "admin")).toMatchObject(
      { status: 403 }
    );
    expect(await roleOf(base.user.id)).toBe("student");
  });
});

describe("claiming a Seat", () => {
  it("marks the Seat Claimed and enrols the person", async () => {
    const [seat] = await buySeats(2);
    const mia = addUser("Mia");

    expect(await claimSeat(seat.code, mia)).toMatchObject({
      status: 302,
      location: `/courses/${slug}/welcome`,
    });

    expect(await isEnrolled(mia)).toBe(true);
    expect(await claimedSeats()).toBe(1);
  });

  it("leaves the Seat Unclaimed if the person can't be enrolled", async () => {
    const [seat] = await buySeats(1);
    const mia = addUser("Mia");
    testDb.run(
      sql`create trigger fail_enrolment before insert on enrollments
          begin select raise(abort, 'enrolment failed'); end`
    );

    await expect(claimSeat(seat.code, mia)).rejects.toThrow();
    expect(await claimedSeats()).toBe(0);

    testDb.run(sql`drop trigger fail_enrolment`);
    expect(await claimSeat(seat.code, mia)).toMatchObject({ status: 302 });
    expect(await isEnrolled(mia)).toBe(true);
  });

  it("gives a Seat to only one of two people claiming it at once", async () => {
    const [seat] = await buySeats(1);
    const mia = addUser("Mia");
    const ben = addUser("Ben");

    const results = await Promise.all([
      claimSeat(seat.code, mia),
      claimSeat(seat.code, ben),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual([302, 400]);
    expect([await isEnrolled(mia), await isEnrolled(ben)].sort()).toEqual([
      false,
      true,
    ]);
  });

  it("refuses someone already enrolled, or in another country", async () => {
    const [seat] = await buySeats(1);
    const mia = addUser("Mia");
    const ben = addUser("Ben");
    enrol(ben);

    expect(await claimSeat(seat.code, mia, "IN")).toMatchObject({
      status: 400,
    });
    expect(await claimSeat(seat.code, ben)).toMatchObject({ status: 400 });
    expect(await claimedSeats()).toBe(0);
  });
});
