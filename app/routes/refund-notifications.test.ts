import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import { repairCommand } from "~/lib/notifications/repair.server";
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
  // Emails to addresses that aren't allowed go to the server log.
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

    for (const search of [
      `?refund=${requestId}`,
      "?refund=x",
      "?refund=",
      "",
    ]) {
      expect(
        (await openSettings(mia, search)).linkedRefundRequestId
      ).toBeNull();
    }
  });
});

describe("refund emails", () => {
  const BUYER = "test@example.com";

  beforeEach(() => {
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", BUYER);
    vi.stubEnv("APP_URL", "https://cadence.example");
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  /** The emails Knock was asked to send, repeats included. */
  const emailsSent = () =>
    knock.triggers.filter(({ workflow }) => workflow === "refund-email");

  const logged = () =>
    [console.log, console.info, console.error]
      .flatMap((method) => vi.mocked(method).mock.calls)
      .flat()
      .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
      .join("\n");

  it("don't stop the request if development's address for links is wrong", async () => {
    vi.stubEnv("APP_URL", "localhost:3000");
    await makeRequest();
    await runJob({ now: new Date() });

    expect(emailsSent()).toHaveLength(1);
  });

  it("confirm the request, with a link to it", async () => {
    const id = await makeRequest();
    expect(emailsSent()).toEqual([]);
    await runJob({ now: new Date() });

    const [email, ...others] = emailsSent();
    expect(others).toEqual([]);
    // No name: Knock would keep it on the person's profile.
    expect(email.recipients).toEqual([
      { id: expect.stringMatching(KNOCK_ID), email: BUYER },
    ]);
    expect(email.data).toMatchObject({
      event_id: email.idempotencyKey,
      refund_request_id: id,
      subject: "Refund requested — Test Course",
      link: `https://cadence.example/settings?refund=${id}`,
    });
    expect(email.data.text).toContain("Hi Test User,");
    expect(email.data.text).toContain("$49.00, the amount you paid");
    expect(email.data.text).toContain(
      "The decision will appear in your Notifications."
    );
    expect(email.data.text).not.toContain("email you again");
  });

  it.each([
    ["Approved", approve, "your refund of $49.00"],
    ["Declined", decline, DECLINE_REASON],
  ])("say when it's %s", async (_, decideIt, detail) => {
    const id = await makeRequest();
    await runJob({ now: new Date() });
    await decideIt(id);
    await runJob({ now: new Date() });

    expect(emailsSent()).toHaveLength(2);
    expect(emailsSent()[1]).toMatchObject({
      recipients: [{ email: BUYER }],
      data: {
        subject: "There's a decision on your refund request for Test Course",
        text: expect.stringContaining(detail),
        link: `https://cadence.example/settings?refund=${id}`,
      },
    });
  });

  it("aren't in the feed, and leave no address in what the feed is sent", async () => {
    await approve(await makeRequest());
    await runJob({ now: new Date() });

    expect(await notifications(buyerId)).toMatchObject([
      { type: "refund-request-approved" },
    ]);
    const others = knock.triggers.filter((t) => t.workflow !== "refund-email");
    expect(others).toHaveLength(2);
    expect(JSON.stringify(others)).not.toContain("@");
  });

  it("are repeated with the same key and content, and never undo a request", async () => {
    const id = await makeRequest();
    const now = new Date();
    knock.state = "accepts-then-breaks";
    await runJob({ now });
    expect(await openRequests()).toMatchObject([{ id }]);

    // What they'd say has changed since.
    testDb.update(schema.courses).set({ title: "Renamed" }).run();
    testDb
      .update(schema.users)
      .set({ email: "new@example.com" })
      .where(eq(schema.users.id, buyerId))
      .run();
    knock.state = "up";
    await runJob({ now: new Date(now.getTime() + 60_000) });

    expect(emailsSent()).toHaveLength(2);
    expect(emailsSent()[1]).toEqual(emailsSent()[0]);
    expect(logged()).not.toContain(BUYER);
  });

  it("are saved with the change or not at all", async () => {
    await buy(buyerId);
    await withBrokenOutbox(() => ask(buyerId));
    expect(await openRequests()).toEqual([]);
    await runJob({ now: new Date() });
    expect(emailsSent()).toEqual([]);
  });

  it.each([
    ["is missing", undefined],
    ["is empty", ""],
    ["names only others", "someone@example.com, test@example.co"],
    ['is "everyone" outside production', "everyone"],
  ])("reach nobody if the setting %s", async (_, setting) => {
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", setting);
    const id = await makeRequest();
    await decline(id);
    const now = new Date();
    await runJob({ now });

    expect(emailsSent()).toEqual([]);
    expect(knock.sent.join()).not.toContain("@");
    // In full, because this is development.
    for (const part of [
      BUYER,
      "Refund requested — Test Course",
      "$49.00",
      DECLINE_REASON,
      `/settings?refund=${id}`,
    ]) {
      expect(logged()).toContain(part);
    }

    // Allowing the address later doesn't send what was held back.
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", BUYER);
    await runJob({ now: new Date(now.getTime() + 3_600_000) });
    expect(emailsSent()).toEqual([]);
  });

  it("ignore spaces and capitals in the setting", async () => {
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", "a@b.co , Test@Example.com");
    await makeRequest();
    await runJob({ now: new Date() });

    expect(emailsSent()).toHaveLength(1);
  });

  it("log only which request and which email when held back in production", async () => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", undefined);
    const id = await makeRequest();
    await decline(id);
    await runJob({ now: new Date() });

    expect(emailsSent()).toEqual([]);
    expect(logged()).toContain(
      `refund-request-made-email for Refund Request ${id}`
    );
    expect(logged()).toContain(
      `refund-request-declined-email for Refund Request ${id}`
    );
    for (const detail of ["@", "$49", "Test", DECLINE_REASON]) {
      expect(logged()).not.toContain(detail);
    }
  });

  it("can go to everyone in production", async () => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", "everyone");
    await makeRequest();
    await runJob({ now: new Date() });

    expect(emailsSent()).toHaveLength(1);
  });

  it("are logged in full, and skipped for good, when Knock isn't set up", async () => {
    vi.stubEnv("KNOCK_API_KEY", undefined);
    await makeRequest();
    const now = new Date();
    await runJob({ now });
    expect(logged()).toContain("$49.00, the amount you paid");

    vi.stubEnv("KNOCK_API_KEY", "sk_test_fake");
    await runJob({ now: new Date(now.getTime() + 3_600_000) });
    expect(emailsSent()).toEqual([]);
  });

  it("leave nothing personal behind when they aren't sent", async () => {
    await decline(await makeRequest());
    vi.stubEnv("KNOCK_API_KEY", undefined);
    await runJob({ now: new Date() });

    vi.stubEnv("REFUND_EMAIL_ADDRESSES", undefined);
    const bea = addUser("Bea");
    await makeRequest(bea);
    await runJob({ now: new Date() });

    // Skipped rows are never deleted, and show nowhere in Cadence.
    const saved = JSON.stringify(
      testDb.select().from(schema.outboxEvents).all()
    );
    for (const detail of ["@", "$49", "Test", DECLINE_REASON]) {
      expect(saved).not.toContain(detail);
    }
  });

  describe("that failed", () => {
    const DAY = 24 * 60 * 60_000;
    let start: number;

    /** Fails the Buyer's confirmation. Gives the id the command lists. */
    async function failAnEmail(state: typeof knock.state = "down") {
      await makeRequest();
      start = Date.now();
      knock.state = state;
      await runJob({ now: new Date(start) });
      knock.state = "down";
      await runJob({ now: new Date(start + DAY) });
      knock.state = "up";
      knock.forgetKeys();
      const { output } = await repairCommand(["list"]);
      const id = /(\w{32}).*refund-request-made-email/.exec(output)?.[1];
      if (!id) throw new Error("The email isn't listed as failed.");
      return id;
    }

    const at = (days: number) => ({ now: new Date(start + days * DAY) });

    it("are sent by the job once resent, with the same content", async () => {
      const id = await failAnEmail();

      expect(await repairCommand(["resend", id], at(2))).toMatchObject({
        ok: true,
      });
      await runJob(at(2));

      expect(emailsSent()).toMatchObject([
        { idempotencyKey: id, recipients: [{ email: BUYER }] },
      ]);
      expect((await repairCommand(["list"])).output).not.toContain(id);
    });

    it("aren't resent if Knock has them", async () => {
      const id = await failAnEmail("accepts-then-breaks");

      const { ok, output } = await repairCommand(["resend", id], at(2));
      await runJob(at(2));

      expect(ok).toBe(true);
      expect(output).toContain("already has");
      expect(emailsSent()).toHaveLength(1);
    });

    it("are resent only by force once Knock's log no longer goes back that far", async () => {
      const id = await failAnEmail("accepts-then-breaks");
      knock.forgetMessages();

      const refused = await repairCommand(["resend", id], at(31));
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain("30 days");
      expect(refused.output).toContain("--force");
      await runJob(at(31));
      expect(emailsSent()).toHaveLength(1);

      expect(
        await repairCommand(["resend", id, "--force"], at(31))
      ).toMatchObject({ ok: true });
      await runJob(at(31));
      expect(emailsSent()).toHaveLength(2);
    });

    it("stay listed if Knock can't be asked, even by force", async () => {
      const id = await failAnEmail();
      knock.state = "down";

      expect(
        await repairCommand(["resend", id, "--force"], at(2))
      ).toMatchObject({ ok: false });
      expect((await repairCommand(["list"])).output).toContain(id);
    });

    it("still don't reach an address that's no longer allowed", async () => {
      const id = await failAnEmail();
      vi.stubEnv("REFUND_EMAIL_ADDRESSES", undefined);

      await repairCommand(["resend", id], at(2));
      await runJob(at(2));

      expect(emailsSent()).toEqual([]);
    });
  });
});
