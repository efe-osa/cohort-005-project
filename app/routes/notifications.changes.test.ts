import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import * as manageCoursesRoute from "./admin.courses";
import * as manageUsersRoute from "./admin.users";
import * as feedRoute from "./api.notifications";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as courseEditorRoute from "./instructor.$courseId";
import * as redeemRoute from "./redeem.$code";
import * as teamRoute from "./team";

// New Discussion, Course status changed, Seat claimed and Role changed. How a
// Notification travels is covered in notifications.test.ts.

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const slug = "test-course";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let knock: ReturnType<typeof useFakeKnock>;
let adminId: number;
let lessonId: number;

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
  knock = useFakeKnock();
  adminId = addUser("Ada", schema.UserRole.Admin);

  const module = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  lessonId = testDb
    .insert(schema.lessons)
    .values({ moduleId: module.id, title: "Closures", position: 1 })
    .returning()
    .get().id;
});

/** Sends what is due, then reads the person's feed. */
async function notifications(userId: number) {
  await runJob({ now: new Date() });
  const feed = await feedRoute.loader(
    await routeArgs({ pattern: "/api/notifications", params: {}, userId })
  );
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed.items;
}

/** Sends what is due, and gives back everything Knock was ever sent. */
async function sent() {
  await runJob({ now: new Date() });
  return knock.triggers;
}

/** Runs something while no event can be saved. */
async function withoutOutbox(run: () => Promise<unknown>) {
  testDb.run(
    sql`create trigger fail_event before insert on outbox_events
        begin select raise(abort, 'no'); end`
  );
  await run();
  testDb.run(sql`drop trigger fail_event`);
}

/** Checks that Knock got only these references, plus what every event has. */
async function expectReferences(references: Record<string, unknown>) {
  const [{ data }] = await sent();
  const { event_id: _id, occurred_at: _at, ...rest } = data;
  expect(rest).toEqual(references);
}

const aKnockId = expect.stringMatching(/^cadence_[0-9a-f]{32}$/);

// ─── New Discussion ───

async function comment(userId: number, body = "How?", parentId?: number) {
  return responseOf(
    lessonRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/lessons/:lessonId",
        params: { slug, lessonId: String(lessonId) },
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

async function discussionIds() {
  const { comments } = await lessonRoute.loader(
    await routeArgs({
      pattern: "/courses/:slug/lessons/:lessonId",
      params: { slug, lessonId: String(lessonId) },
      userId: base.instructor.id,
    })
  );
  return comments.map(({ id }) => id);
}

describe("a New Discussion", () => {
  beforeEach(() => enrol(base.user.id));

  it("reaches the course's instructor", async () => {
    await comment(base.user.id);
    const [discussionId] = await discussionIds();

    expect(await notifications(base.instructor.id)).toMatchObject([
      {
        type: "new-discussion",
        area: "Teaching",
        text: [
          { strong: "Test User" },
          " started a discussion on ",
          { strong: "Closures" },
          " in ",
          { strong: "Test Course" },
        ],
        link: `/courses/${slug}/lessons/${lessonId}?comment=${discussionId}`,
        button: "Reply",
      },
    ]);
  });

  it("reaches nobody when a Platform Admin or the instructor starts it", async () => {
    await comment(adminId);
    await comment(base.instructor.id);

    expect(await discussionIds()).toHaveLength(2);
    expect(await sent()).toEqual([]);
  });

  it("isn't created for a Reply", async () => {
    await comment(adminId);
    const [discussionId] = await discussionIds();
    await comment(base.user.id, "Like so.", discussionId);

    expect(await notifications(base.instructor.id)).toEqual([]);
  });

  it("isn't started if its event can't be saved", async () => {
    await withoutOutbox(() => comment(base.user.id));

    expect(await discussionIds()).toEqual([]);
  });

  it("gives Knock references only", async () => {
    await comment(base.user.id, "A private question");

    await expectReferences({
      area: "Teaching",
      starter_id: aKnockId,
      comment_id: (await discussionIds())[0],
      lesson_id: lessonId,
    });
  });
});

// ─── Course status changed ───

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

async function courseStatus() {
  const { courses } = await manageCoursesRoute.loader(
    await routeArgs({ pattern: "/admin/courses", params: {}, userId: adminId })
  );
  return courses.find(({ id }) => id === base.course.id)?.status;
}

describe("Course status changed", () => {
  it.each([
    ["Manage Courses", manageCourseStatus],
    ["the course's edit page", editCourseStatus],
  ])("reaches the instructor from %s", async (_, change) => {
    await change(adminId, "archived");

    expect(await notifications(base.instructor.id)).toMatchObject([
      {
        type: "course-status-changed",
        area: "Teaching",
        text: [
          { strong: "Test Course" },
          " was changed from Published to Archived by a Platform Admin",
        ],
        link: `/instructor/${base.course.id}`,
        button: null,
      },
    ]);
  });

  it("isn't created when the same status is saved again", async () => {
    await manageCourseStatus(adminId, "published");
    await editCourseStatus(adminId, "published");

    expect(await sent()).toEqual([]);
  });

  it("isn't created for the instructor's own change", async () => {
    await editCourseStatus(base.instructor.id, "draft");

    expect(await courseStatus()).toBe("draft");
    expect(await sent()).toEqual([]);
  });

  it("isn't created for a Platform Admin changing their own course", async () => {
    testDb.update(schema.courses).set({ instructorId: adminId }).run();
    await manageCourseStatus(adminId, "draft");

    expect(await courseStatus()).toBe("draft");
    expect(await sent()).toEqual([]);
  });

  it("keeps saying what happened after a later change", async () => {
    await manageCourseStatus(adminId, "archived");
    await sent();
    await manageCourseStatus(adminId, "draft");

    expect(await notifications(base.instructor.id)).toMatchObject([
      {
        text: [{}, " was changed from Archived to Draft by a Platform Admin"],
      },
      {
        text: [
          {},
          " was changed from Published to Archived by a Platform Admin",
        ],
      },
    ]);
  });

  it("isn't changed if its event can't be saved", async () => {
    await withoutOutbox(() =>
      expect(manageCourseStatus(adminId, "archived")).rejects.toThrow()
    );

    expect(await courseStatus()).toBe("published");
  });

  it("gives Knock references only", async () => {
    await manageCourseStatus(adminId, "archived");

    await expectReferences({
      area: "Teaching",
      course_id: base.course.id,
      from: "published",
      to: "archived",
    });
  });
});

// ─── Seat claimed ───

/** Buys a Team Licence and gives back the codes of its Seats. */
async function buySeats(quantity: number, buyerId = base.user.id) {
  const before = await seatCodes(buyerId);
  await responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug },
        userId: buyerId,
        country: "US",
        form: { intent: "confirm-team-purchase", quantity: String(quantity) },
      })
    )
  );
  return (await seatCodes(buyerId)).filter((code) => !before.includes(code));
}

async function teamPage(userId: number) {
  return teamRoute.loader(
    await routeArgs({ pattern: "/team", params: {}, userId })
  );
}

/** None for someone who hasn't bought a Team Licence yet. */
async function seatCodes(buyerId: number) {
  const page = await teamPage(buyerId).catch(() => null);
  return page?.couponRows.map(({ code }) => code) ?? [];
}

async function claimSeat(code: string, userId: number) {
  return responseOf(
    redeemRoute.action(
      await routeArgs({
        pattern: "/redeem/:code",
        params: { code },
        userId,
        country: "US",
        form: { intent: "confirm-redeem" },
      })
    )
  );
}

describe("Seat claimed", () => {
  it("reaches the Buyer, with how many are claimed", async () => {
    const [first, second] = await buySeats(3);
    await claimSeat(first, addUser("Ben"));
    await sent();
    await claimSeat(second, addUser("Mia"));

    const claimedBy = (name: string, claimed: number) => ({
      type: "seat-claimed",
      area: "Team",
      text: [
        { strong: name },
        " claimed a seat in ",
        { strong: "Test Course" },
        `. ${claimed} of 3 claimed.`,
      ],
      link: "/team",
      button: null,
    });
    // The first still gives the count from when it happened.
    expect(await notifications(base.user.id)).toMatchObject([
      claimedBy("Mia", 2),
      claimedBy("Ben", 1),
    ]);
  });

  it("counts only the Team Licence the Seat is in", async () => {
    const [earlier] = await buySeats(5);
    await claimSeat(earlier, addUser("Ben"));
    await sent();
    const [seat] = await buySeats(2);
    await claimSeat(seat, addUser("Mia"));

    const [{ text }] = await notifications(base.user.id);
    expect(text.at(-1)).toBe(". 1 of 2 claimed.");
  });

  it("isn't created for a Team Admin claiming their own Seat, which still counts", async () => {
    const [own, other] = await buySeats(2);
    await claimSeat(own, base.user.id);
    expect(await sent()).toEqual([]);

    await claimSeat(other, addUser("Ben"));
    const [{ text }] = await notifications(base.user.id);
    expect(text.at(-1)).toBe(". 2 of 2 claimed.");
  });

  it("isn't claimed if its event can't be saved", async () => {
    const [seat] = await buySeats(1);
    await withoutOutbox(() =>
      expect(claimSeat(seat, addUser("Ben"))).rejects.toThrow()
    );

    const { couponRows } = await teamPage(base.user.id);
    expect(couponRows).toMatchObject([{ redeemedByEmail: null }]);
  });

  it("gives Knock references only", async () => {
    const [seat] = await buySeats(2);
    await claimSeat(seat, addUser("Ben"));

    await expectReferences({
      area: "Team",
      claimer_id: aKnockId,
      course_id: base.course.id,
      claimed: 1,
      total: 2,
    });
  });
});

// ─── Role changed ───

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
  return users.find(({ id }) => id === userId)?.role;
}

describe("Role changed", () => {
  it.each([
    ["student", "Student", "/dashboard"],
    ["instructor", "Instructor", "/instructor"],
    ["admin", "Platform Admin", "/admin/users"],
  ])("tells a new %s, under All only", async (role, name, link) => {
    const from =
      role === "student" ? schema.UserRole.Instructor : schema.UserRole.Student;
    const userId = addUser("Ben", from);
    await changeRole(adminId, userId, role);

    expect(await notifications(userId)).toMatchObject([
      {
        type: "role-changed",
        area: null,
        text: ["Your role is now ", { strong: name }],
        link,
        button: null,
      },
    ]);
    await expectReferences({ role });
  });

  it("isn't created when the same role is saved again", async () => {
    await changeRole(adminId, base.user.id, "student");

    expect(await sent()).toEqual([]);
  });

  it("isn't created for changing your own role", async () => {
    const other = addUser("Olu", schema.UserRole.Admin);
    await changeRole(other, other, "student");

    expect(await roleOf(other)).toBe("student");
    expect(await sent()).toEqual([]);
  });

  it("isn't changed if its event can't be saved", async () => {
    await withoutOutbox(() =>
      expect(changeRole(adminId, base.user.id, "admin")).rejects.toThrow()
    );

    expect(await roleOf(base.user.id)).toBe("student");
  });
});

describe("someone with several roles", () => {
  it("finds each Notification in its tab, and Role changed only under All", async () => {
    // An instructor who is also a Team Admin, and whose role comes and goes.
    await buySeats(2, base.instructor.id);
    const [code] = await seatCodes(base.instructor.id);
    await claimSeat(code, base.user.id);
    await manageCourseStatus(adminId, "archived");
    await changeRole(adminId, base.instructor.id, "student");
    await runJob({ now: new Date() });

    const read = async (tab: string) => {
      const feed = await feedRoute.loader(
        await routeArgs({
          pattern: "/api/notifications",
          params: {},
          userId: base.instructor.id,
          search: `?tab=${tab}`,
        })
      );
      if (feed.status !== "ready") throw new Error(feed.status);
      return { tabs: feed.tabs, types: feed.items.map(({ type }) => type) };
    };

    const all = await read("All");
    expect([...all.types].sort()).toEqual([
      "course-status-changed",
      "role-changed",
      "seat-claimed",
    ]);
    expect(all.tabs).toEqual([
      { tab: "All", unseen: 3 },
      { tab: "Teaching", unseen: 1 },
      { tab: "Team", unseen: 1 },
    ]);
    expect((await read("Teaching")).types).toEqual(["course-status-changed"]);
    expect((await read("Team")).types).toEqual(["seat-claimed"]);
  });
});
