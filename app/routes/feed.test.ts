import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import * as feedRoute from "./api.notifications";
import * as olderRoute from "./api.notifications.older";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as layoutRoute from "./layout.app";
import * as pageRoute from "./notifications";

// Reading, filtering and clearing the feed. What puts each Notification there is
// in notifications.test.ts.

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let knock: ReturnType<typeof useFakeKnock>;
let userId: number;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  knock = useFakeKnock();
  userId = base.user.id;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function knockIdOf(id: number) {
  const user = testDb
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, id))
    .get();
  if (!user) throw new Error("No such user");
  return user.knockId;
}

/**
 * Puts a Notification in someone's feed and gives back its event id. The type is
 * always New Reply, because only the area matters here. No area = only under All.
 */
function arrive(area: string | null, to = userId) {
  const id = crypto.randomUUID().replaceAll("-", "");
  knock.deliver(knockIdOf(to), schema.NotificationType.NewReply, {
    event_id: id,
    occurred_at: new Date().toISOString(),
    replier_id: "cadence_gone",
    comment_id: 1,
    lesson_id: 1,
    ...(area && { area }),
  });
  return id;
}

/** The feed on a tab. Fails the test if it couldn't be read. */
async function readTab(tab?: string, as = userId) {
  const feed = await feedRoute.loader(
    await routeArgs({
      pattern: "/api/notifications",
      params: {},
      userId: as,
      search: tab && `?tab=${tab}`,
    })
  );
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed;
}

const ids = (feed: { items: { id: string }[] }) =>
  feed.items.map(({ id }) => id);

describe("tabs", () => {
  it("are there for someone with Notifications in two areas", async () => {
    arrive("Learning");
    arrive("Teaching");
    arrive("Teaching");
    arrive(null);

    expect((await readTab()).tabs).toEqual([
      { tab: "All", unseen: 4 },
      { tab: "Teaching", unseen: 2 },
      { tab: "Learning", unseen: 1 },
    ]);
  });

  it("aren't there for one area, even with some that are only under All", async () => {
    arrive("Learning");
    arrive(null);

    expect((await readTab()).tabs).toEqual([]);
  });

  it("show only their own area, however far back it is", async () => {
    const old = arrive("Learning");
    for (let n = 0; n < 60; n++) arrive("Teaching");
    const recent = arrive("Learning");

    const learning = await readTab("Learning");

    expect(learning.tab).toBe("Learning");
    expect(ids(learning)).toEqual([recent, old]);
    // The bell counts everything, whichever tab is open.
    expect(learning.unseen).toBe(62);
  });

  it("stay there when the open one's Notifications are all old", async () => {
    arrive("Learning");
    for (let n = 0; n < 60; n++) arrive("Teaching");

    expect((await readTab("Learning")).tabs).toEqual([
      { tab: "All", unseen: 61 },
      { tab: "Teaching", unseen: 50 },
      { tab: "Learning", unseen: 1 },
    ]);
  });

  it("fall back to All when the one asked for isn't there", async () => {
    const reply = arrive("Learning");
    const role = arrive(null);

    for (const tab of ["Learning", "Team"]) {
      const feed = await readTab(tab);
      expect(feed.tab).toBe("All");
      expect(ids(feed)).toEqual([role, reply]);
    }
  });

  it("are refused if they don't exist", async () => {
    expect(await responseOf(readTab("Nonsense"))).toMatchObject({
      status: 400,
    });
  });
});

async function markAllSeen(tab: string, upTo: string, as = userId) {
  return responseOf(
    feedRoute.action(
      await routeArgs({
        pattern: "/api/notifications",
        params: {},
        userId: as,
        form: { intent: "mark-all-seen", tab, upTo },
      })
    )
  );
}

describe("marking all as seen", () => {
  const now = () => new Date().toISOString();

  it("covers the open tab only, and keeps them in the feed", async () => {
    arrive("Learning");
    arrive("Teaching");
    arrive(null);

    expect(await markAllSeen("Learning", now())).toMatchObject({ status: 200 });

    const feed = await readTab();
    expect(feed.unseen).toBe(2);
    expect(feed.items.map(({ area, seen }) => [area, seen])).toEqual([
      [null, false],
      ["Teaching", false],
      ["Learning", true],
    ]);
  });

  it("covers everything from All", async () => {
    arrive("Learning");
    arrive("Teaching");
    arrive(null);

    await markAllSeen("All", now());

    expect((await readTab()).unseen).toBe(0);
  });

  it("leaves out one that arrived after the page last looked", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00Z") });
    arrive("Learning");
    const [shown] = (await readTab()).items;
    vi.setSystemTime(new Date("2026-12-01T10:00:03Z"));
    const unnoticed = arrive("Learning");

    await markAllSeen("All", shown.arrivedAt);

    const { items } = await readTab();
    expect(items.filter(({ seen }) => !seen).map(({ id }) => id)).toEqual([
      unnoticed,
    ]);
  });

  it("clears hundreds without passing Knock's limits", async () => {
    for (let n = 0; n < 270; n++) arrive("Learning");
    knock.limitsReads = true;

    expect(await markAllSeen("Learning", now())).toMatchObject({ status: 200 });

    knock.limitsReads = false;
    expect((await readTab()).unseen).toBe(0);
  });

  it("touches nobody else's", async () => {
    arrive("Learning");
    arrive("Learning", base.instructor.id);

    await markAllSeen("All", now(), base.instructor.id);

    expect((await readTab()).unseen).toBe(1);
  });

  it("fails if Knock is down, and is refused if it makes no sense", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await markAllSeen("Nonsense", now())).toMatchObject({ status: 400 });
    expect(await markAllSeen("All", "yesterday")).toMatchObject({
      status: 400,
    });
    knock.state = "down";
    expect(await markAllSeen("All", now())).toMatchObject({ status: 503 });
  });
});

describe("looking back", () => {
  async function readOlder(after: string, tab = "All", as = userId) {
    return olderRoute.loader(
      await routeArgs({
        pattern: "/api/notifications/older",
        params: {},
        userId: as,
        search: `?tab=${tab}&after=${after}`,
      })
    );
  }

  it("reaches the first one, without gaps or repeats", async () => {
    const sent: string[] = [];
    for (let n = 0; n < 120; n++) sent.unshift(arrive("Learning"));

    const latest = await readTab();
    const second = await readOlder(latest.next ?? "");
    const third = await readOlder(second.next ?? "");

    expect([latest, second, third].flatMap(ids)).toEqual(sent);
    expect(third.next).toBeNull();
  });

  it("stays in the open tab", async () => {
    const learning: string[] = [];
    for (let n = 0; n < 60; n++) {
      learning.unshift(arrive("Learning"));
      arrive("Teaching");
    }

    const latest = await readTab("Learning");
    const older = await readOlder(latest.next ?? "", "Learning");

    expect([latest, older].flatMap(ids)).toEqual(learning);
    expect(older.next).toBeNull();
  });

  it("has nothing older when everything is already there", async () => {
    arrive("Learning");
    arrive("Teaching");

    expect((await readTab()).next).toBeNull();
    expect((await readTab("Learning")).next).toBeNull();
  });

  it("is only for someone signed in, and says when it failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const signedOut = olderRoute.loader(
      await routeArgs({
        pattern: "/api/notifications/older",
        params: {},
        userId: null,
        search: "?after=x",
      })
    );
    expect(await responseOf(signedOut)).toMatchObject({ status: 401 });

    knock.state = "down";
    expect(await responseOf(readOlder("x"))).toMatchObject({ status: 503 });
  });

  it("shows a late one under the day it arrived, with the time it happened", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00Z") });
    testDb
      .insert(schema.enrollments)
      .values({ userId, courseId: base.course.id })
      .run();
    const module = testDb
      .insert(schema.modules)
      .values({ courseId: base.course.id, title: "Module", position: 1 })
      .returning()
      .get();
    const lesson = testDb
      .insert(schema.lessons)
      .values({ moduleId: module.id, title: "Closures", position: 1 })
      .returning()
      .get();
    const post = async (as: number, form: Record<string, string>) =>
      responseOf(
        lessonRoute.action(
          await routeArgs({
            pattern: "/courses/:slug/lessons/:lessonId",
            params: { slug: base.course.slug, lessonId: String(lesson.id) },
            userId: as,
            form: { intent: "create-comment", ...form },
          })
        )
      );
    await post(userId, { body: "How does this work?" });
    await post(base.instructor.id, { body: "Like so.", parentId: "1" });

    // Knock was down until the next day, and something else arrived meanwhile.
    vi.setSystemTime(new Date("2026-12-02T08:00Z"));
    arrive("Learning");
    vi.setSystemTime(new Date("2026-12-02T09:00Z"));
    await runJob({ now: new Date() });

    expect((await readTab()).items[0]).toMatchObject({
      occurredAt: "2026-12-01T10:00:00.000Z",
      arrivedAt: "2026-12-02T09:00:00.000Z",
    });
  });
});

describe("an empty feed", () => {
  function askForRefund() {
    const purchase = testDb
      .insert(schema.purchases)
      .values({ userId, courseId: base.course.id, amountPaid: 4900 })
      .returning()
      .get();
    return testDb
      .insert(schema.refundRequests)
      .values({ purchaseId: purchase.id, reason: "Not for me" })
      .returning()
      .get();
  }

  function startDiscussion() {
    const module = testDb
      .insert(schema.modules)
      .values({ courseId: base.course.id, title: "Module", position: 1 })
      .returning()
      .get();
    const lesson = testDb
      .insert(schema.lessons)
      .values({ moduleId: module.id, title: "Closures", position: 1 })
      .returning()
      .get();
    testDb
      .insert(schema.comments)
      .values({ userId, lessonId: lesson.id, body: "How does this work?" })
      .run();
  }

  function addUser(name: string, role: schema.UserRole) {
    return testDb
      .insert(schema.users)
      .values({ name, email: `${name}@example.com`, role })
      .returning()
      .get().id;
  }

  const waiting = async (as: number) => (await readTab(undefined, as)).waiting;

  it("points a Platform Admin to open Refund Requests", async () => {
    const admin = addUser("ada", schema.UserRole.Admin);
    startDiscussion();
    expect(await waiting(admin)).toBeNull();

    const request = askForRefund();
    expect(await waiting(admin)).toBe("refund-requests");
    expect(await waiting(base.instructor.id)).not.toBe("refund-requests");

    testDb
      .update(schema.refundRequests)
      .set({ status: schema.RefundRequestStatus.Declined })
      .where(eq(schema.refundRequests.id, request.id))
      .run();
    expect(await waiting(admin)).toBeNull();
  });

  it("points an instructor to Questions about their own courses", async () => {
    const other = addUser("omar", schema.UserRole.Instructor);
    expect(await waiting(base.instructor.id)).toBeNull();

    startDiscussion();

    expect(await waiting(base.instructor.id)).toBe("discussions");
    expect(await waiting(other)).toBeNull();
    expect(await waiting(userId)).toBeNull();
  });

  it("points nowhere once there's a Notification", async () => {
    startDiscussion();
    arrive("Teaching", base.instructor.id);

    expect(await waiting(base.instructor.id)).toBeNull();
  });
});

describe("the full page", () => {
  async function loadPage(search?: string) {
    return layoutRoute.loader(
      await routeArgs({ pattern: "/notifications", params: {}, userId, search })
    );
  }

  it("has the tab in its link straight away", async () => {
    const reply = arrive("Learning");
    arrive("Teaching");

    const { feed } = await loadPage("?tab=Learning");

    expect(feed).toMatchObject({
      status: "ready",
      tab: "Learning",
      items: [{ id: reply }],
    });
    expect((await loadPage("?tab=Nonsense")).feed).toMatchObject({
      tab: "All",
    });
  });

  it("is only for someone signed in", async () => {
    const signedOut = pageRoute.loader(
      await routeArgs({ pattern: "/notifications", params: {}, userId: null })
    );
    expect(await responseOf(signedOut)).toMatchObject({ status: 401 });
  });
});
