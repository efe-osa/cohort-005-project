import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { turnPushOn } from "~/test/push-actions";
import { useFakeKnock } from "~/test/fake-knock";
import { useFakePush } from "~/test/fake-push";
import { responseOf, routeArgs } from "~/test/routes";
import * as rootRoute from "~/root";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import * as manageCoursesRoute from "./admin.courses";
import * as reviewRoute from "./admin.refunds";
import * as manageUsersRoute from "./admin.users";
import * as pushTypesRoute from "./api.push-types";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as refundRoute from "./courses.$slug.refund";

// What each type of push says, and who has which types on. How a push travels
// is covered in push.test.ts.

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

type FakePush = ReturnType<typeof useFakePush>;
type Browser = ReturnType<FakePush["newBrowser"]>;

const { PushType, UserRole } = schema;
const slug = "test-course";
const HOUR_MS = 3_600_000;

let testDb: ReturnType<typeof createTestDb>;
let knock: ReturnType<typeof useFakeKnock>;
let push: FakePush;
let learnerId: number;
let instructorId: number;
let adminId: number;
let lessonId: number;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  const base = seedBaseData(testDb);
  learnerId = base.user.id;
  instructorId = base.instructor.id;
  knock = useFakeKnock();
  push = useFakePush();
  // Emails to addresses that aren't allowed go to the server log.
  vi.spyOn(console, "log").mockImplementation(() => {});

  testDb.update(schema.courses).set({ price: 4900 }).run();
  adminId = testDb
    .insert(schema.users)
    .values({ name: "Ada", email: "ada@example.com", role: UserRole.Admin })
    .returning()
    .get().id;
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A browser where this person has push on. */
async function newBrowserOf(userId: number) {
  const browser = push.newBrowser();
  const { status } = await turnPushOn(browser, userId);
  expect(status).toBe(200);
  return browser;
}

const bodies = (browser: Browser) => browser.received.map(({ body }) => body);

async function choose(userId: number | null, form: Record<string, string>) {
  return responseOf(
    pushTypesRoute.action(
      await routeArgs({ pattern: "/api/push-types", params: {}, userId, form })
    )
  );
}

function turnOff(userId: number, type: schema.PushType) {
  return choose(userId, { type, on: "false" });
}

/** The switches someone sees, as `[type, on]`. */
async function switches(userId: number) {
  const { pushChoices } = await rootRoute.loader(
    await routeArgs({
      pattern: "/settings",
      params: {},
      userId,
      inApp: true,
    })
  );
  return pushChoices.map(({ type, on }) => [type, on]);
}

async function comment(userId: number, parentId?: number) {
  await lessonRoute.action(
    await routeArgs({
      pattern: "/courses/:slug/lessons/:lessonId",
      params: { slug, lessonId: String(lessonId) },
      userId,
      form: {
        intent: "create-comment",
        body: "A private question",
        ...(parentId !== undefined && { parentId: String(parentId) }),
      },
    })
  );
}

async function changeStatus(status: string) {
  await manageCoursesRoute.action(
    await routeArgs({
      pattern: "/admin/courses",
      params: {},
      userId: adminId,
      form: { intent: "update-status", courseId: "1", status },
    })
  );
}

async function setRole(userId: number, role: schema.UserRole) {
  await manageUsersRoute.action(
    await routeArgs({
      pattern: "/admin/users",
      params: {},
      userId: adminId,
      form: { intent: "update-role", userId: String(userId), role },
    })
  );
}

/** Nothing in Cadence does this yet. It's the only course. */
function giveCourseTo(userId: number) {
  testDb.update(schema.courses).set({ instructorId: userId }).run();
}

/** Buys the course, which also enrols them. */
async function buy(userId: number) {
  await responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug },
        userId,
        country: "US",
        form: { intent: "confirm-purchase" },
      })
    )
  );
}

async function askForRefund(userId: number) {
  const purchase = testDb
    .select({ id: schema.purchases.id })
    .from(schema.purchases)
    .where(eq(schema.purchases.userId, userId))
    .get();
  if (!purchase) throw new Error("They have bought nothing.");
  await responseOf(
    refundRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/refund",
        params: { slug },
        userId,
        form: {
          reason: "Not what I expected.",
          purchaseId: String(purchase.id),
        },
      })
    )
  );
}

async function decide(form: Record<string, string>) {
  const { open } = await reviewRoute.loader(
    await routeArgs({ pattern: "/admin/refunds", params: {}, userId: adminId })
  );
  await responseOf(
    reviewRoute.action(
      await routeArgs({
        pattern: "/admin/refunds",
        params: {},
        userId: adminId,
        form: { ...form, requestId: String(open[0].id) },
      })
    )
  );
}

const approve = () => decide({ intent: "approve" });
const decline = () =>
  decide({ intent: "decline", declineReason: "You used most of it." });

describe("what is pushed", () => {
  it.each([
    {
      name: "a New Discussion",
      to: () => instructorId,
      act: () => comment(learnerId),
      body: "Test User started a discussion on Closures in Test Course",
      days: 3,
    },
    {
      name: "Course status changed",
      to: () => instructorId,
      act: () => changeStatus("archived"),
      body: "Test Course was changed from Published to Archived by a Platform Admin",
      days: 7,
    },
    {
      name: "a New Refund Request, without the Buyer or the amount",
      to: () => adminId,
      act: () => askForRefund(learnerId),
      body: "New refund request for Test Course",
      days: 3,
    },
    {
      name: "an Approved one, without the outcome or the amount",
      to: () => learnerId,
      before: () => askForRefund(learnerId),
      act: approve,
      body: "There's a decision on your refund request for Test Course",
      days: 7,
    },
    {
      name: "a Declined one, without the outcome or the reason",
      to: () => learnerId,
      before: () => askForRefund(learnerId),
      act: decline,
      body: "There's a decision on your refund request for Test Course",
      days: 7,
    },
  ])(
    "$name, and how long it waits",
    async ({ to, before, act, body, days }) => {
      await buy(learnerId);
      await before?.();
      await runJob({ now: new Date() });
      const browser = await newBrowserOf(to());
      vi.useFakeTimers({ toFake: ["Date"] });

      await act();
      await runJob({ now: new Date(Date.now() + HOUR_MS) });

      expect(browser.received).toEqual([
        expect.objectContaining({ body, ttl: (days * 24 - 1) * 3_600 }),
      ]);
    }
  );

  it("leaves out Role changed", async () => {
    const browser = await newBrowserOf(learnerId);
    await setRole(learnerId, UserRole.Instructor);
    await runJob({ now: new Date() });

    expect(knock.triggers).toHaveLength(1);
    expect(push.requests).toEqual([]);
    expect(browser.received).toEqual([]);
  });
});

describe("the switches someone sees", () => {
  it("are the types they could receive, all on", async () => {
    expect(await switches(learnerId)).toEqual([[PushType.Replies, true]]);
    expect(await switches(instructorId)).toEqual([
      [PushType.Replies, true],
      [PushType.NewDiscussions, true],
      [PushType.CourseStatusChanges, true],
    ]);
    expect(await switches(adminId)).toEqual([
      [PushType.Replies, true],
      [PushType.NewRefundRequests, true],
    ]);

    await buy(learnerId);
    expect(await switches(learnerId)).toEqual([
      [PushType.Replies, true],
      [PushType.RefundDecisions, true],
    ]);
  });

  it("don't depend on push being set up here", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", undefined);
    await turnOff(learnerId, PushType.Replies);
    expect(await switches(learnerId)).toEqual([[PushType.Replies, false]]);
  });

  it.each([UserRole.Admin, UserRole.Student])(
    "include the Teaching ones for a course's owner whose role is %s",
    async (role) => {
      await turnOff(instructorId, PushType.NewDiscussions);
      await setRole(instructorId, role);

      expect(await switches(instructorId)).toEqual([
        [PushType.Replies, true],
        [PushType.NewDiscussions, false],
        [PushType.CourseStatusChanges, true],
        ...(role === UserRole.Admin
          ? [[PushType.NewRefundRequests, true]]
          : []),
      ]);
    }
  );

  it("include the Teaching ones for an instructor without a course", async () => {
    giveCourseTo(adminId);
    expect(await switches(instructorId)).toEqual([
      [PushType.Replies, true],
      [PushType.NewDiscussions, true],
      [PushType.CourseStatusChanges, true],
    ]);
  });

  it("are hidden from someone who loses their last course, and come back as they were", async () => {
    await setRole(instructorId, UserRole.Student);
    await turnOff(instructorId, PushType.NewDiscussions);

    giveCourseTo(adminId);
    expect(await switches(instructorId)).toEqual([[PushType.Replies, true]]);

    giveCourseTo(instructorId);
    expect(await switches(instructorId)).toEqual([
      [PushType.Replies, true],
      [PushType.NewDiscussions, false],
      [PushType.CourseStatusChanges, true],
    ]);
  });

  it("are hidden from someone without a course who loses the role, and come back as they were", async () => {
    giveCourseTo(adminId);
    await turnOff(instructorId, PushType.NewDiscussions);

    await setRole(instructorId, UserRole.Student);
    expect(await switches(instructorId)).toEqual([[PushType.Replies, true]]);

    await setRole(instructorId, UserRole.Instructor);
    expect(await switches(instructorId)).toEqual([
      [PushType.Replies, true],
      [PushType.NewDiscussions, false],
      [PushType.CourseStatusChanges, true],
    ]);
  });
});

describe.each([UserRole.Admin, UserRole.Student])(
  "a course's owner whose role is %s",
  (role) => {
    let browser: Browser;

    beforeEach(async () => {
      await buy(learnerId);
      await setRole(instructorId, role);
      await runJob({ now: new Date() });
      browser = await newBrowserOf(instructorId);
      knock.triggers.length = 0;
    });

    async function teach() {
      await comment(learnerId);
      await changeStatus("archived");
      await runJob({ now: new Date() });
    }

    it("is pushed what happens in it", async () => {
      await teach();

      expect(bodies(browser).sort()).toEqual([
        "Test Course was changed from Published to Archived by a Platform Admin",
        "Test User started a discussion on Closures in Test Course",
      ]);
    });

    it("can turn both types off, and still finds them in the feed", async () => {
      await turnOff(instructorId, PushType.NewDiscussions);
      await turnOff(instructorId, PushType.CourseStatusChanges);
      await teach();

      expect(browser.received).toEqual([]);
      const triggered = knock.triggers.map(({ workflow }) => workflow);
      expect(triggered.sort()).toEqual([
        "course-status-changed",
        "new-discussion",
      ]);
    });

    it("is pushed nothing about it once it's someone else's", async () => {
      giveCourseTo(adminId);
      await teach();

      expect(browser.received).toEqual([]);
    });
  }
);

describe("turning a type off", () => {
  beforeEach(() => buy(learnerId));

  it("stops it in every browser, but not in the feed", async () => {
    const laptop = await newBrowserOf(instructorId);
    const phone = await newBrowserOf(instructorId);
    await turnOff(instructorId, PushType.NewDiscussions);

    await comment(learnerId);
    await changeStatus("archived");
    await runJob({ now: new Date() });

    const statusOnly = [expect.stringContaining("was changed from")];
    expect(bodies(laptop)).toEqual(statusOnly);
    expect(bodies(phone)).toEqual(statusOnly);
    expect(knock.triggers).toHaveLength(2);
  });

  it("covers both refund decisions", async () => {
    const browser = await newBrowserOf(learnerId);
    await turnOff(learnerId, PushType.RefundDecisions);
    await askForRefund(learnerId);
    await decline();
    await askForRefund(learnerId);
    await approve();
    await runJob({ now: new Date() });

    expect(browser.received).toEqual([]);
  });

  it("applies only to the person who did it", async () => {
    const otherId = testDb
      .insert(schema.users)
      .values({ name: "Bo", email: "bo@example.com", role: UserRole.Admin })
      .returning()
      .get().id;
    const mine = await newBrowserOf(adminId);
    const theirs = await newBrowserOf(otherId);
    await turnOff(adminId, PushType.NewRefundRequests);
    await askForRefund(learnerId);
    await runJob({ now: new Date() });

    expect(mine.received).toEqual([]);
    expect(theirs.received).toHaveLength(1);
  });

  it("applies to events from then on, and so does turning it on again", async () => {
    const browser = await newBrowserOf(instructorId);

    await comment(learnerId);
    await turnOff(instructorId, PushType.NewDiscussions);
    await runJob({ now: new Date() });
    expect(browser.received).toHaveLength(1);

    await comment(learnerId);
    await choose(instructorId, { type: PushType.NewDiscussions, on: "true" });
    await runJob({ now: new Date() });
    expect(browser.received).toHaveLength(1);

    await comment(learnerId);
    await runJob({ now: new Date() });
    expect(browser.received).toHaveLength(2);
  });

  it("can be done twice", async () => {
    await turnOff(learnerId, PushType.Replies);
    expect(await turnOff(learnerId, PushType.Replies)).toMatchObject({
      status: 200,
    });
    expect(await switches(learnerId)).toContainEqual([PushType.Replies, false]);
  });

  it("isn't needed by someone who lost the role before the first try", async () => {
    const browser = await newBrowserOf(adminId);
    testDb
      .insert(schema.users)
      .values({ name: "Bo", email: "bo@example.com", role: UserRole.Admin })
      .run();
    await askForRefund(learnerId);
    testDb
      .update(schema.users)
      .set({ role: UserRole.Student })
      .where(eq(schema.users.id, adminId))
      .run();
    await runJob({ now: new Date() });

    expect(knock.triggers).toHaveLength(1);
    expect(browser.received).toEqual([]);
  });

  it("is only for someone signed in, and only for a real type", async () => {
    const form = { type: PushType.Replies, on: "false" };
    expect(await choose(null, form)).toMatchObject({ status: 401 });
    for (const bad of [
      { type: "seat-claimed", on: "false" },
      { type: PushType.Replies, on: "maybe" },
    ]) {
      expect(await choose(learnerId, bad)).toMatchObject({ status: 400 });
    }
  });
});
