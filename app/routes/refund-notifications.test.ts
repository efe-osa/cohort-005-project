import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import * as feedRoute from "./api.notifications";
import * as reviewRoute from "./admin.refunds";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as refundRoute from "./courses.$slug.refund";
import * as settingsRoute from "./settings";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const slug = "test-course";
const REASON = "Not what I expected.";
const DECLINE_REASON = "You used most of it.";

let testDb: ReturnType<typeof createTestDb>;
let knock: ReturnType<typeof useFakeKnock>;
let buyerId: number;
let adminId: number;

function addUser(name: string, role = schema.UserRole.Student) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name.toLowerCase()}@example.com`, role })
    .returning()
    .get().id;
}

function setPrice(price: number) {
  testDb.update(schema.courses).set({ price }).run();
}

function setRole(userId: number, role: schema.UserRole) {
  testDb
    .update(schema.users)
    .set({ role })
    .where(eq(schema.users.id, userId))
    .run();
}

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  const base = seedBaseData(testDb);
  buyerId = base.user.id;
  setPrice(4900);
  adminId = addUser("Ada", schema.UserRole.Admin);
  knock = useFakeKnock();
  // Refund emails go to the server log.
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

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

async function ask(userId: number) {
  const purchase = testDb
    .select({ id: schema.purchases.id })
    .from(schema.purchases)
    .where(eq(schema.purchases.userId, userId))
    .get();
  if (!purchase) throw new Error("They have bought nothing.");
  return responseOf(
    refundRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/refund",
        params: { slug },
        userId,
        form: { reason: REASON, purchaseId: String(purchase.id) },
      })
    )
  );
}

/** The review screen's Open requests. `as` must be a Platform Admin. */
async function openRequests(as = adminId) {
  const { open } = await reviewRoute.loader(
    await routeArgs({ pattern: "/admin/refunds", params: {}, userId: as })
  );
  return open;
}

/** Buys the course and asks for the money back. Gives the request's id. */
async function makeRequest(userId = buyerId) {
  await buy(userId);
  await ask(userId);
  const request = (await openRequests()).find((r) => r.buyerId === userId);
  if (!request) throw new Error("No Refund Request was made.");
  return request.id;
}

async function decide(form: Record<string, string>) {
  return responseOf(
    reviewRoute.action(
      await routeArgs({
        pattern: "/admin/refunds",
        params: {},
        userId: adminId,
        form,
      })
    )
  );
}

function approve(requestId: number) {
  return decide({ intent: "approve", requestId: String(requestId) });
}

function decline(requestId: number, declineReason = DECLINE_REASON) {
  return decide({
    intent: "decline",
    requestId: String(requestId),
    declineReason,
  });
}

/** Fails the test if the feed couldn't be read. */
async function notifications(userId: number) {
  const feed = await feedRoute.loader(
    await routeArgs({ pattern: "/api/notifications", params: {}, userId })
  );
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed.items;
}

function expectNoDetailsSent() {
  const sent = knock.sent.join();
  for (const detail of [
    "Test User",
    "Ada",
    "@example.com",
    "Test Course",
    REASON,
    DECLINE_REASON,
  ]) {
    expect(sent).not.toContain(detail);
  }
}

/** Makes saving any event fail, for as long as `action` runs. */
async function withBrokenOutbox(action: () => Promise<unknown>) {
  testDb.run(
    sql`create trigger break_outbox before insert on outbox_events
        begin select raise(abort, 'no'); end`
  );
  await action().catch(() => {});
  testDb.run(sql`drop trigger break_outbox`);
}

const KNOCK_ID = /^cadence_[0-9a-f]{32}$/;

describe("a New Refund Request", () => {
  it("reaches every Platform Admin and nobody else", async () => {
    const bea = addUser("Bea", schema.UserRole.Admin);
    await makeRequest();
    await runJob({ now: new Date() });

    for (const admin of [adminId, bea]) {
      expect(await notifications(admin)).toMatchObject([
        {
          type: "new-refund-request",
          area: "Platform",
          text: [
            { strong: "Test User" },
            " asked for a refund of $49 for ",
            { strong: "Test Course" },
          ],
          link: "/admin/refunds",
          button: "Review request",
        },
      ]);
    }
    expect(await notifications(buyerId)).toEqual([]);
  });

  it("doesn't reach a Platform Admin who is the Buyer", async () => {
    const bea = addUser("Bea", schema.UserRole.Admin);
    await makeRequest(bea);
    await runJob({ now: new Date() });

    expect(await notifications(bea)).toEqual([]);
    expect(await notifications(adminId)).toHaveLength(1);
  });

  it("shows cents only when there are some", async () => {
    setPrice(4950);
    await makeRequest();
    await runJob({ now: new Date() });

    expect((await notifications(adminId))[0].text[1]).toBe(
      " asked for a refund of $49.50 for "
    );
  });

  it("gives Knock no names, amounts or reasons", async () => {
    const requestId = await makeRequest();
    await runJob({ now: new Date() });

    expect(knock.triggers).toMatchObject([
      { recipients: [{ id: expect.stringMatching(KNOCK_ID) }] },
    ]);
    expect(knock.triggers[0].data).toEqual({
      event_id: knock.triggers[0].idempotencyKey,
      area: "Platform",
      occurred_at: expect.any(String),
      buyer_id: expect.stringMatching(KNOCK_ID),
      refund_request_id: requestId,
    });
    expectNoDetailsSent();
  });

  it("isn't made if its event can't be saved", async () => {
    await buy(buyerId);
    await withBrokenOutbox(() => ask(buyerId));
    await runJob({ now: new Date() });

    expect(await openRequests()).toEqual([]);
    expect(knock.triggers).toEqual([]);
  });
});

describe("someone who stops being a Platform Admin", () => {
  let bea: number;

  beforeEach(() => {
    bea = addUser("Bea", schema.UserRole.Admin);
  });

  it("doesn't get a New Refund Request that hasn't been tried yet", async () => {
    await makeRequest();
    setRole(bea, schema.UserRole.Student);
    await runJob({ now: new Date() });

    expect(await notifications(bea)).toEqual([]);
    expect(await notifications(adminId)).toHaveLength(1);
  });

  it("still gets one that has, because Knock refuses a changed repeat", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await makeRequest();
    knock.state = "accepts-then-breaks";
    await runJob({ now: new Date() });
    setRole(bea, schema.UserRole.Student);
    knock.state = "up";
    await runJob({ now: new Date(Date.now() + 3_600_000) });
    await runJob({ now: new Date(Date.now() + 7_200_000) });

    expect(knock.triggers).toHaveLength(2);
    expect(knock.triggers[1]).toEqual(knock.triggers[0]);
    expect(await notifications(bea)).toHaveLength(1);
    expect(await notifications(adminId)).toHaveLength(1);
  });

  it("stays dropped when the first try fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await makeRequest();
    setRole(bea, schema.UserRole.Student);
    knock.state = "down";
    await runJob({ now: new Date() });
    setRole(bea, schema.UserRole.Admin);
    knock.state = "up";
    await runJob({ now: new Date(Date.now() + 3_600_000) });

    expect(await notifications(bea)).toEqual([]);
    expect(await notifications(adminId)).toHaveLength(1);
  });

  it("leaves nothing to send if they were the only one", async () => {
    await makeRequest();
    setRole(bea, schema.UserRole.Student);
    setRole(adminId, schema.UserRole.Student);
    await runJob({ now: new Date() });
    setRole(adminId, schema.UserRole.Admin);
    await runJob({ now: new Date(Date.now() + 3_600_000) });

    expect(knock.triggers).toEqual([]);
  });
});

async function openSettings(userId: number, search = "") {
  return settingsRoute.loader(
    await routeArgs({ pattern: "/settings", params: {}, userId, search })
  );
}

/** Opens a link into Settings, and gives the Refund Request it points out. */
async function follow(link: string, userId: number) {
  const { pathname, search } = new URL(link, "http://localhost");
  expect(pathname).toBe("/settings");
  const { linkedRefundRequestId, refundRequests } = await openSettings(
    userId,
    search
  );
  return [...refundRequests.open, ...refundRequests.decided].find(
    ({ id }) => id === linkedRefundRequestId
  );
}

describe("a decision on a Refund Request", () => {
  it("tells the Buyer it was Approved, and opens it in Settings", async () => {
    const requestId = await makeRequest();
    await approve(requestId);
    await runJob({ now: new Date() });

    const items = await notifications(buyerId);
    expect(items).toMatchObject([
      {
        type: "refund-request-approved",
        area: "Purchases",
        text: [
          "Your refund request for ",
          { strong: "Test Course" },
          " was approved. We're processing your refund of $49.",
        ],
        button: "View refund",
      },
    ]);
    expect(await follow(items[0].link, buyerId)).toMatchObject({
      id: requestId,
      status: "approved",
      refund: { amount: 4900 },
    });
  });

  it("tells the Buyer it was Declined and why, and opens it in Settings", async () => {
    const requestId = await makeRequest();
    await decline(requestId);
    await runJob({ now: new Date() });

    const items = await notifications(buyerId);
    expect(items).toMatchObject([
      {
        type: "refund-request-declined",
        area: "Purchases",
        text: [
          "Your refund request for ",
          { strong: "Test Course" },
          " was declined. Reason: You used most of it.",
        ],
        button: "Read full reason",
      },
    ]);
    expect(await follow(items[0].link, buyerId)).toMatchObject({
      id: requestId,
      status: "declined",
      declineReason: DECLINE_REASON,
    });
  });

  it("cuts a long reason in the feed, and shows all of it in Settings", async () => {
    const reason = "You finished nearly all of it. ".repeat(20).trim();
    await decline(await makeRequest(), reason);
    await runJob({ now: new Date() });

    const [item] = await notifications(buyerId);
    const shown = String(item.text.at(-1)).split("Reason: ")[1];
    expect(shown.endsWith("…")).toBe(true);
    expect(shown.length).toBeGreaterThan(130);
    expect(shown.length).toBeLessThanOrEqual(151);
    // Whole words only.
    expect(reason.startsWith(`${shown.slice(0, -1)} `)).toBe(true);
    expect((await follow(item.link, buyerId))?.declineReason).toBe(reason);
  });

  it("isn't sent to the Platform Admin who decided", async () => {
    await approve(await makeRequest());
    await runJob({ now: new Date() });

    expect(await notifications(adminId)).toMatchObject([
      { type: "new-refund-request" },
    ]);
  });

  it("gives Knock only which request it is", async () => {
    const approved = await makeRequest();
    const declined = await makeRequest(addUser("Mia"));
    await approve(approved);
    await decline(declined);
    await runJob({ now: new Date() });

    const decisions = knock.triggers.filter(
      ({ workflow }) => workflow !== "new-refund-request"
    );
    expect(decisions.map(({ data }) => data)).toEqual(
      [approved, declined].map((refund_request_id) => ({
        event_id: expect.any(String),
        area: "Purchases",
        occurred_at: expect.any(String),
        refund_request_id,
      }))
    );
    expectNoDetailsSent();
  });

  it("isn't made if its event can't be saved", async () => {
    const requestId = await makeRequest();
    await withBrokenOutbox(() => approve(requestId));
    await withBrokenOutbox(() => decline(requestId));
    await runJob({ now: new Date() });

    expect(await openRequests()).toMatchObject([{ id: requestId }]);
    expect(await notifications(buyerId)).toEqual([]);
  });
});

describe("a link to one Refund Request in Settings", () => {
  it("points out nothing when it isn't one of your own", async () => {
    const requestId = await makeRequest();
    const mia = addUser("Mia");
    await makeRequest(mia);

    for (const search of [`?refund=${requestId}`, "?refund=x", "?refund=", ""]) {
      expect((await openSettings(mia, search)).linkedRefundRequestId).toBeNull();
    }
  });
});
