import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import * as reviewRoute from "./admin.refunds";
import * as refundRoute from "./courses.$slug.refund";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as redeemRoute from "./redeem.$code";
import * as courseRoute from "./courses.$slug";
import * as teamRoute from "./team";
import * as settingsRoute from "./settings";
import { getAccess } from "~/lib/access.server";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const LIST_PRICE = 5000;
const REASON = "The course was not what I expected.";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let adminId: number;
let lessonIds: number[];
let log: ReturnType<typeof vi.spyOn>;

function addUser(name: string, role = schema.UserRole.Student) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name.toLowerCase()}@example.com`, role })
    .returning()
    .get().id;
}

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  testDb.update(schema.courses).set({ price: LIST_PRICE }).run();
  adminId = addUser("Ada", schema.UserRole.Admin);

  const module = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  lessonIds = [1, 2, 3, 4].map(
    (position) =>
      testDb
        .insert(schema.lessons)
        .values({ moduleId: module.id, title: `Lesson ${position}`, position })
        .returning()
        .get().id
  );

  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ─── What people do, through the routes they do it with ───

const slug = "test-course";

async function buy(userId: number, country = "US") {
  return responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug },
        userId,
        country,
        form: { intent: "confirm-purchase" },
      })
    )
  );
}

async function buyTeamLicence(
  userId: number,
  quantity: number,
  country = "US"
) {
  return responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug },
        userId,
        country,
        form: { intent: "confirm-team-purchase", quantity: String(quantity) },
      })
    )
  );
}

/** The user's purchases of the course, oldest first. */
function purchaseIds(userId: number) {
  return testDb
    .select({ id: schema.purchases.id })
    .from(schema.purchases)
    .where(eq(schema.purchases.userId, userId))
    .orderBy(asc(schema.purchases.id))
    .all()
    .map((purchase) => purchase.id);
}

/** Asks for a refund of the given purchase, or of their newest one. */
async function requestRefund(
  userId: number,
  purchaseId: number | undefined = purchaseIds(userId).at(-1)
) {
  return responseOf(
    refundRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/refund",
        params: { slug },
        userId,
        form: {
          reason: REASON,
          ...(purchaseId !== undefined && { purchaseId: String(purchaseId) }),
        },
      })
    )
  );
}

async function review(userId: number | null) {
  return reviewRoute.loader(
    await routeArgs({ pattern: "/admin/refunds", params: {}, userId })
  );
}

async function decide(userId: number | null, form: Record<string, string>) {
  return responseOf(
    reviewRoute.action(
      await routeArgs({ pattern: "/admin/refunds", params: {}, userId, form })
    )
  );
}

async function approve(requestId: number, userId: number | null = adminId) {
  return decide(userId, { intent: "approve", requestId: String(requestId) });
}

async function decline(
  requestId: number,
  declineReason = "You used most of it.",
  userId: number | null = adminId
) {
  return decide(userId, {
    intent: "decline",
    requestId: String(requestId),
    declineReason,
  });
}

/** The newest Open request, as the review screen lists it. */
async function openRequest() {
  const { open } = await review(adminId);
  const request = open.at(-1);
  if (!request) throw new Error("There is no Open Refund Request.");
  return request;
}

async function redeem(code: string, userId: number) {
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

async function seatCodes(userId: number) {
  const team = await teamRoute.loader(
    await routeArgs({ pattern: "/team", params: {}, userId })
  );
  return team.couponRows.map((row) => row.code);
}

async function canViewContent(userId: number, country = "US") {
  const { request } = await routeArgs({
    pattern: "/courses/:slug",
    params: { slug },
    userId,
    country,
  });
  return (await getAccess(request, base.course.id)).canViewContent;
}

async function coursePage(userId: number) {
  return courseRoute.loader(
    await routeArgs({
      pattern: "/courses/:slug",
      params: { slug },
      userId,
      country: "US",
    })
  );
}

function completeLessons(userId: number, count: number) {
  for (const lessonId of lessonIds.slice(0, count)) {
    testDb
      .insert(schema.lessonProgress)
      .values({
        userId,
        lessonId,
        status: schema.LessonProgressStatus.Completed,
      })
      .run();
  }
}

function watch(userId: number, lessonId: number, positionSeconds: number) {
  testDb
    .insert(schema.videoWatchEvents)
    .values({ userId, lessonId, eventType: "progress", positionSeconds })
    .run();
}

/** The emails that would have been sent. None are allowed out in tests. */
async function emails() {
  await runJob({ now: new Date() });
  return log.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.startsWith("[email] to="));
}

async function lastEmail() {
  return (await emails()).at(-1) ?? "";
}

// ─── Tests ───

describe("who can review Refund Requests", () => {
  it("turns away someone who is signed out", async () => {
    expect(await responseOf(review(null))).toMatchObject({ status: 401 });
    expect(await approve(1, null)).toMatchObject({ status: 401 });
  });

  it("turns away everyone but a Platform Admin, on the screen and on its actions", async () => {
    // The Buyer here is also a Team Admin, who has no say over their own team.
    await buyTeamLicence(base.user.id, 2);
    await requestRefund(base.user.id);
    const { id } = await openRequest();

    for (const userId of [base.user.id, base.instructor.id]) {
      expect(await responseOf(review(userId))).toMatchObject({ status: 403 });
      expect(await approve(id, userId)).toMatchObject({ status: 403 });
      expect(await decline(id, "No.", userId)).toMatchObject({ status: 403 });
    }

    expect((await openRequest()).id).toBe(id);
  });
});

describe("the review screen", () => {
  it("shows what a Platform Admin needs to judge a request", async () => {
    await buy(base.user.id, "IN");
    completeLessons(base.user.id, 1);
    // Only the furthest point in each lesson counts: 1800 + 3600 seconds.
    watch(base.user.id, lessonIds[0], 900);
    watch(base.user.id, lessonIds[0], 1800);
    watch(base.user.id, lessonIds[1], 3600);
    await requestRefund(base.user.id);

    expect(await openRequest()).toMatchObject({
      buyerName: "Test User",
      courseTitle: "Test Course",
      purchasedAt: "2026-06-01T12:00:00.000Z",
      amountPaid: 2500,
      reason: REASON,
      usage: {
        kind: "personal",
        completedLessons: 1,
        totalLessons: 4,
        watchedSeconds: 5400,
      },
    });
  });

  it("gives the Refund Eligibility limits that usage is judged against", async () => {
    // Half the lessons, and two hours.
    expect((await review(adminId)).limits).toEqual({
      completedShare: 0.5,
      watchedSeconds: 7200,
    });
  });

  it("shows how many Seats of a Team Licence are Claimed", async () => {
    await buyTeamLicence(base.user.id, 5);
    await requestRefund(base.user.id);
    const [code] = await seatCodes(base.user.id);
    await redeem(code, addUser("Mia"));

    expect((await openRequest()).usage).toEqual({
      kind: "team",
      claimedSeats: 1,
      totalSeats: 5,
    });
  });

  it("lists Open requests oldest first, apart from the decided ones", async () => {
    const buyers = ["Ann", "Ben", "Cat", "Dan"].map((name) => addUser(name));
    for (const [day, buyer] of buyers.entries()) {
      vi.setSystemTime(new Date(`2026-06-0${day + 1}T12:00:00Z`));
      await buy(buyer);
      await requestRefund(buyer);
    }
    const { open: before } = await review(adminId);
    await approve(before[0].id);
    await decline(before[2].id);

    const { open, decided } = await review(adminId);

    expect(open.map((request) => request.buyerName)).toEqual(["Ben", "Dan"]);
    expect(
      decided.map((request) => [request.buyerName, request.status]).sort()
    ).toEqual([
      ["Ann", "approved"],
      ["Cat", "declined"],
    ]);
  });
});

describe("deciding a Refund Request", () => {
  it("records who decided and when", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    vi.setSystemTime(new Date("2026-06-03T09:00:00Z"));
    await decline((await openRequest()).id, "You used most of it.");

    const { open, decided } = await review(adminId);

    expect(open).toEqual([]);
    expect(decided).toMatchObject([
      {
        status: "declined",
        decidedByName: "Ada",
        decidedAt: "2026-06-03T09:00:00.000Z",
        declineReason: "You used most of it.",
      },
    ]);
  });

  it("is final: neither outcome can be repeated or swapped", async () => {
    const other = addUser("Ann");
    await buy(base.user.id);
    await requestRefund(base.user.id);
    const approved = (await openRequest()).id;
    await approve(approved);
    await buy(other);
    await requestRefund(other);
    const declined = (await openRequest()).id;
    await decline(declined);

    for (const id of [approved, declined]) {
      expect(await approve(id)).toMatchObject({ status: 409 });
      expect(await decline(id)).toMatchObject({ status: 409 });
    }

    // The Declined request did not end anyone's access.
    expect(await canViewContent(other)).toBe(true);
  });

  it("cannot be done by the Platform Admin who made the request", async () => {
    await buy(adminId);
    await requestRefund(adminId);
    const { id } = await openRequest();

    expect(await approve(id)).toMatchObject({ status: 403 });
    expect(await decline(id)).toMatchObject({ status: 403 });

    const otherAdmin = addUser("Zoe", schema.UserRole.Admin);
    expect(await approve(id, otherAdmin)).toMatchObject({ status: 200 });
  });

  it("needs a reason to Decline", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    const { id } = await openRequest();

    expect(await decline(id, "")).toMatchObject({ status: 400 });
    expect(await decline(id, "   ")).toMatchObject({ status: 400 });
    expect(
      await decide(adminId, { intent: "decline", requestId: String(id) })
    ).toMatchObject({ status: 400 });

    expect((await openRequest()).id).toBe(id);
  });

  it("rejects a request that does not exist", async () => {
    expect(await approve(999)).toMatchObject({ status: 404 });
    expect(await decline(999)).toMatchObject({ status: 404 });
  });
});

describe("approving a purchase the Buyer made for themselves", () => {
  it("creates a Refund in Processing for the amount paid, not the list price", async () => {
    await buy(base.user.id, "US");
    testDb.update(schema.courses).set({ price: 9900 }).run();
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    const { decided } = await review(adminId);

    expect(decided[0].refund).toEqual({ status: "processing", amount: 5000 });
  });

  it("creates no Refund when the request is Declined", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    await decline((await openRequest()).id);

    const { decided } = await review(adminId);

    expect(decided[0].refund).toBeNull();
    expect(await canViewContent(base.user.id)).toBe(true);
  });

  it("ends their access, and gives them their progress back if they buy again", async () => {
    await buy(base.user.id);
    completeLessons(base.user.id, 1);
    await requestRefund(base.user.id);
    expect(await canViewContent(base.user.id)).toBe(true);

    await approve((await openRequest()).id);
    expect(await canViewContent(base.user.id)).toBe(false);

    expect(await buy(base.user.id)).toMatchObject({
      location: "/courses/test-course/welcome",
    });
    expect(await canViewContent(base.user.id)).toBe(true);
    expect((await coursePage(base.user.id)).progress).toBe(25);
  });

  it("judges access by the new purchase when they buy again from another country", async () => {
    await buy(base.user.id, "IN");
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    await buy(base.user.id, "US");

    expect(await canViewContent(base.user.id, "US")).toBe(true);
  });

  it("never lets them ask for a refund of their own purchase of that course again", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);
    vi.setSystemTime(new Date("2026-06-02T12:00:00Z"));

    // Not for the refunded purchase, nor for a new one.
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 403 });
    await buy(base.user.id);
    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([]);
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 403 });
  });

  it("still lets them ask for a refund of each of their Team Licences", async () => {
    await buy(base.user.id);
    await buyTeamLicence(base.user.id, 2);
    await buyTeamLicence(base.user.id, 3);
    const [own, first, second] = purchaseIds(base.user.id);
    await requestRefund(base.user.id, own);
    await approve((await openRequest()).id);

    expect(
      (await coursePage(base.user.id)).refundablePurchases.map(({ id }) => id)
    ).toEqual([second, first]);
    for (const teamLicence of [first, second]) {
      expect(await requestRefund(base.user.id, teamLicence)).toMatchObject({
        location: "/settings?requested=refund",
      });
      expect(await approve((await openRequest()).id)).toMatchObject({
        status: 200,
      });
    }
  });
});

describe("approving a Team Licence", () => {
  it("refunds the whole amount paid and stops its codes from working", async () => {
    await buyTeamLicence(base.user.id, 3);
    const codes = await seatCodes(base.user.id);
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    const { decided } = await review(adminId);
    expect(decided[0].refund).toEqual({ status: "processing", amount: 15000 });
    // History still says what was refunded.
    expect(decided[0].usage).toEqual({
      kind: "team",
      claimedSeats: 0,
      totalSeats: 3,
    });

    const newcomer = addUser("Mia");
    expect(codes).toHaveLength(3);
    for (const code of codes) {
      expect(await redeem(code, newcomer)).toMatchObject({ status: 400 });
      expect(
        await responseOf(
          redeemRoute.loader(
            await routeArgs({
              pattern: "/redeem/:code",
              params: { code },
              userId: newcomer,
            })
          )
        )
      ).toMatchObject({ status: 404 });
    }
    expect(await canViewContent(newcomer)).toBe(false);
    expect(await seatCodes(base.user.id)).toEqual([]);
  });

  it("rules out only that Team Licence from being refunded again", async () => {
    await buy(base.user.id);
    await buyTeamLicence(base.user.id, 2);
    await buyTeamLicence(base.user.id, 3);
    const [own, refunded, other] = purchaseIds(base.user.id);
    await requestRefund(base.user.id, refunded);
    await approve((await openRequest()).id);

    expect(await requestRefund(base.user.id, refunded)).toMatchObject({
      status: 403,
    });
    expect(
      (await coursePage(base.user.id)).refundablePurchases.map(({ id }) => id)
    ).toEqual([other, own]);
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });

  it("leaves the Seats of the Buyer's other Team Licences alone", async () => {
    await buyTeamLicence(base.user.id, 1);
    const [kept] = await seatCodes(base.user.id);
    vi.setSystemTime(new Date("2026-06-02T12:00:00Z"));
    await buyTeamLicence(base.user.id, 2);
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    expect(await seatCodes(base.user.id)).toEqual([kept]);
    const newcomer = addUser("Mia");
    await redeem(kept, newcomer);
    expect(await canViewContent(newcomer)).toBe(true);
  });

  it("leaves the Buyer's own access alone", async () => {
    await buy(base.user.id);
    vi.setSystemTime(new Date("2026-06-02T12:00:00Z"));
    await buyTeamLicence(base.user.id, 2);
    await requestRefund(base.user.id);
    const request = await openRequest();
    expect(request.usage.kind).toBe("team");

    expect(await approve(request.id)).toMatchObject({ status: 200 });

    expect(await canViewContent(base.user.id)).toBe(true);
  });

  it("is refused once a Seat is Claimed, even while the request was Open", async () => {
    await buyTeamLicence(base.user.id, 2);
    await requestRefund(base.user.id);
    const [claimed, unclaimed] = await seatCodes(base.user.id);
    await redeem(claimed, addUser("Mia"));
    const { id } = await openRequest();

    expect(await approve(id)).toMatchObject({ status: 409 });

    // Nothing happened: the request is still Open and the other Seat works.
    expect((await openRequest()).id).toBe(id);
    expect(await redeem(unclaimed, addUser("Noa"))).toMatchObject({
      location: "/courses/test-course/welcome",
    });
    expect(await decline(id)).toMatchObject({ status: 200 });
  });
});

describe("the Buyer's own Refund Requests, in Settings", () => {
  async function settings(userId: number, search?: string) {
    return settingsRoute.loader(
      await routeArgs({ pattern: "/settings", params: {}, userId, search })
    );
  }

  it("says so when they have just made one, while it's still Open", async () => {
    const search = "?requested=refund";
    await buy(base.user.id);
    expect(await settings(base.user.id, search)).toMatchObject({
      justRequestedRefund: false,
    });

    await requestRefund(base.user.id);
    expect(await settings(base.user.id, search)).toMatchObject({
      justRequestedRefund: true,
    });
    expect(await settings(base.user.id)).toMatchObject({
      justRequestedRefund: false,
    });

    await approve((await openRequest()).id);
    expect(await settings(base.user.id, search)).toMatchObject({
      justRequestedRefund: false,
    });
  });

  it("moves a request from Open to decided, with the full reason it was Declined", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    const { id } = await openRequest();
    expect((await settings(base.user.id)).refundRequests).toMatchObject({
      open: [{ id, reason: REASON }],
      decided: [],
    });

    vi.setSystemTime(new Date("2026-06-02T12:00:00Z"));
    const declineReason = "Most of the course is done. ".repeat(20).trim();
    await decide(adminId, {
      intent: "decline",
      requestId: String(id),
      declineReason,
    });

    expect((await settings(base.user.id)).refundRequests).toMatchObject({
      open: [],
      decided: [
        {
          id,
          status: schema.RefundRequestStatus.Declined,
          reason: REASON,
          declineReason,
          decidedAt: "2026-06-02T12:00:00.000Z",
          refund: null,
        },
      ],
    });
  });

  it("shows the Refund of an Approved request, after access has ended", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    const { decided } = (await settings(base.user.id)).refundRequests;
    expect(decided).toMatchObject([
      {
        status: schema.RefundRequestStatus.Approved,
        declineReason: null,
        refund: { status: "processing", amount: LIST_PRICE },
      },
    ]);
  });

  it("lists every decided request, latest decision first", async () => {
    await buy(base.user.id);
    const ids: number[] = [];
    for (const day of ["02", "03"]) {
      vi.setSystemTime(new Date(`2026-06-${day}T12:00:00Z`));
      await requestRefund(base.user.id);
      const { id } = await openRequest();
      ids.unshift(id);
      await decide(adminId, {
        intent: "decline",
        requestId: String(id),
        declineReason: "No.",
      });
    }

    const { decided } = (await settings(base.user.id)).refundRequests;
    expect(decided.map(({ id }) => id)).toEqual(ids);
  });

  it("shows nobody else's requests, and not who decided", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    expect((await settings(addUser("Mia"))).refundRequests).toEqual({
      open: [],
      decided: [],
    });
    const own = await settings(base.user.id);
    expect(JSON.stringify(own.refundRequests)).not.toContain("Ada");
  });
});

describe("the Buyer's emails", () => {
  it("tells them the amount they paid when they ask", async () => {
    await buyTeamLicence(base.user.id, 3);
    await requestRefund(base.user.id);

    expect(await lastEmail()).toContain("$150.00, the amount you paid");
  });

  it("tells them when the request is Approved", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    await approve((await openRequest()).id);

    expect(await emails()).toHaveLength(2);
    expect(await lastEmail()).toContain("to=test@example.com");
    expect(await lastEmail()).toContain("approved");
    expect(await lastEmail()).toContain("$50.00");
  });

  it("tells them why the request is Declined", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    await decline((await openRequest()).id, "You downloaded everything.");

    expect(await emails()).toHaveLength(2);
    expect(await lastEmail()).toContain("to=test@example.com");
    expect(await lastEmail()).toContain("declined");
    expect(await lastEmail()).toContain("You downloaded everything.");
  });

  it("sends nothing when a decision is refused", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    const { id } = await openRequest();
    await decline(id, "");
    await approve(id, base.user.id);

    expect(await emails()).toHaveLength(1);
  });
});

describe("Refund Eligibility", () => {
  it("lets a Buyer ask again after a Declined request, one Open at a time", async () => {
    await buy(base.user.id);
    await requestRefund(base.user.id);
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 409 });
    await decline((await openRequest()).id);

    expect((await coursePage(base.user.id)).refundablePurchases).toMatchObject([
      { amount: 5000 },
    ]);
    expect(await requestRefund(base.user.id)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });

  it("makes one Open request when the form is submitted twice at once", async () => {
    await buy(base.user.id);

    const results = await Promise.all([
      requestRefund(base.user.id),
      requestRefund(base.user.id),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual([302, 409]);
    expect((await review(adminId)).open).toHaveLength(1);
    expect(await emails()).toHaveLength(1);
  });

  it("offers and accepts a request only under half the lessons", async () => {
    await buy(base.user.id);
    completeLessons(base.user.id, 1);
    expect((await coursePage(base.user.id)).refundablePurchases).toHaveLength(
      1
    );

    testDb.delete(schema.lessonProgress).run();
    completeLessons(base.user.id, 2);
    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([]);
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 403 });
  });

  it("offers and accepts a request only under two hours watched", async () => {
    await buy(base.user.id);
    watch(base.user.id, lessonIds[0], 7199);
    expect((await coursePage(base.user.id)).refundablePurchases).toHaveLength(
      1
    );

    watch(base.user.id, lessonIds[1], 1);
    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([]);
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 403 });
  });

  it("offers and accepts a request only inside the Refund Window", async () => {
    await buy(base.user.id);
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    expect((await coursePage(base.user.id)).refundablePurchases).toHaveLength(
      1
    );

    vi.setSystemTime(new Date("2026-06-16T12:00:00Z"));
    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([]);
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 403 });
  });
});

describe("a Buyer with a purchase for themselves and a Team Licence", () => {
  let own: number;
  let teamLicence: number;

  beforeEach(async () => {
    await buy(base.user.id);
    vi.setSystemTime(new Date("2026-06-10T12:00:00Z"));
    await buyTeamLicence(base.user.id, 5);
    [own, teamLicence] = purchaseIds(base.user.id);
  });

  it("is offered both, told apart by what they bought", async () => {
    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([
      {
        id: teamLicence,
        totalSeats: 5,
        amount: 25000,
        purchasedAt: "2026-06-10T12:00:00.000Z",
      },
      {
        id: own,
        totalSeats: 0,
        amount: 5000,
        purchasedAt: "2026-06-01T12:00:00.000Z",
      },
    ]);
  });

  it("gets a Refund Request for the purchase they chose, not the latest", async () => {
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      location: "/settings?requested=refund",
    });

    expect(await openRequest()).toMatchObject({
      purchaseId: own,
      amountPaid: 5000,
      usage: { kind: "personal" },
    });
    expect(await lastEmail()).toContain("$50.00, the amount you paid");
  });

  it("can still ask about their own purchase once a Seat is Claimed", async () => {
    const [code] = await seatCodes(base.user.id);
    await redeem(code, addUser("Mia"));

    expect((await coursePage(base.user.id)).refundablePurchases).toMatchObject([
      { id: own },
    ]);
    expect(await requestRefund(base.user.id, teamLicence)).toMatchObject({
      status: 403,
    });
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });

  it("can ask about an unused Team Licence however much of the course they completed", async () => {
    completeLessons(base.user.id, 4);

    expect((await coursePage(base.user.id)).refundablePurchases).toMatchObject([
      { id: teamLicence },
    ]);
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      status: 403,
    });
    expect(await requestRefund(base.user.id, teamLicence)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });

  it("can ask about an unused Team Licence however much of the course they watched", async () => {
    watch(base.user.id, lessonIds[0], 7200);

    expect((await coursePage(base.user.id)).refundablePurchases).toMatchObject([
      { id: teamLicence },
    ]);
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      status: 403,
    });
    expect(await requestRefund(base.user.id, teamLicence)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });

  it("can have an Open request for each", async () => {
    await requestRefund(base.user.id, teamLicence);

    expect((await coursePage(base.user.id)).refundablePurchases).toMatchObject([
      { id: own },
    ]);
    expect(await requestRefund(base.user.id, teamLicence)).toMatchObject({
      status: 409,
    });
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });

  it("is held to the Refund Window of the purchase they chose", async () => {
    vi.setSystemTime(new Date("2026-06-16T12:00:00Z"));

    expect((await coursePage(base.user.id)).refundablePurchases).toMatchObject([
      { id: teamLicence },
    ]);
    expect(await requestRefund(base.user.id, own)).toMatchObject({
      status: 403,
    });
    expect(await requestRefund(base.user.id, teamLicence)).toMatchObject({
      location: "/settings?requested=refund",
    });
  });
});

describe("a Team Admin who is not enrolled in the course", () => {
  it("is offered a refund of their Team Licence, and can ask for it", async () => {
    await buyTeamLicence(base.user.id, 3);

    const page = await coursePage(base.user.id);
    expect(page.enrolled).toBe(false);
    expect(page.refundablePurchases).toMatchObject([
      { totalSeats: 3, amount: 15000 },
    ]);

    const [offered] = page.refundablePurchases;
    expect(await requestRefund(base.user.id, offered.id)).toMatchObject({
      location: "/settings?requested=refund",
    });
    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([]);
  });

  it("is not offered one once a Seat is Claimed", async () => {
    await buyTeamLicence(base.user.id, 3);
    const [code] = await seatCodes(base.user.id);
    await redeem(code, addUser("Mia"));

    expect((await coursePage(base.user.id)).refundablePurchases).toEqual([]);
  });
});

describe("choosing a purchase to refund", () => {
  it("is required", async () => {
    // Someone who bought nothing has no newest purchase to send.
    expect(await requestRefund(base.user.id)).toMatchObject({ status: 400 });
    expect((await review(adminId)).open).toEqual([]);
  });

  it("only reaches the Buyer's own purchases of that course", async () => {
    const mia = addUser("Mia");
    await buy(mia);
    const [hers] = purchaseIds(mia);
    const otherCourse = testDb
      .insert(schema.courses)
      .values({
        title: "Other Course",
        slug: "other-course",
        description: "Another course",
        salesCopy: "Sales copy.",
        instructorId: base.instructor.id,
        categoryId: base.category.id,
        status: schema.CourseStatus.Published,
      })
      .returning()
      .get();
    const elsewhere = testDb
      .insert(schema.purchases)
      .values({
        userId: base.user.id,
        courseId: otherCourse.id,
        amountPaid: 5000,
      })
      .returning()
      .get();

    for (const id of [hers, elsewhere.id, 9999]) {
      expect(await requestRefund(base.user.id, id)).toMatchObject({
        status: 404,
      });
    }
    expect((await review(adminId)).open).toEqual([]);
  });
});

describe("the country a Learner is held to", () => {
  it("is where they bought their own purchase, not a Team Licence", async () => {
    // The Team Licence comes first, so it is the first one a lookup finds.
    await buyTeamLicence(base.user.id, 2, "IN");
    await buy(base.user.id, "US");

    expect(await canViewContent(base.user.id, "US")).toBe(true);
  });

  it("still applies when a later Team Licence was bought at full price", async () => {
    await buy(base.user.id, "IN");
    vi.setSystemTime(new Date("2026-06-02T12:00:00Z"));
    await buyTeamLicence(base.user.id, 2, "US");

    expect(await canViewContent(base.user.id, "IN")).toBe(true);
    expect(await canViewContent(base.user.id, "US")).toBe(false);
  });
});
