import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { useFakePush } from "~/test/fake-push";
import { responseOf, routeArgs } from "~/test/routes";
import * as rootRoute from "~/root";
import * as schema from "~/db/schema";
import { cleanUpCommand } from "~/lib/notifications/clean-up.server";
import { runJob } from "~/lib/notifications/job.server";
import { repairCommand } from "~/lib/notifications/repair.server";
import * as reviewRoute from "./admin.refunds";
import * as feedRoute from "./api.notifications";
import * as pushRoute from "./api.push";
import * as pushTypesRoute from "./api.push-types";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as refundRoute from "./courses.$slug.refund";

// `npm run notifications:clean-up`, and what the job does after it.

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

type Browser = ReturnType<ReturnType<typeof useFakePush>["newBrowser"]>;
type User = typeof schema.users.$inferSelect;

const { PushType, UserRole } = schema;
const slug = "test-course";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let knock: ReturnType<typeof useFakeKnock>;
let push: ReturnType<typeof useFakePush>;
let lessonId: number;
let ada: User;
let ben: User;
/** A little after everything a test does, so that a run then finds it due. */
let start: number;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  knock = useFakeKnock();
  push = useFakePush();
  // Expected log lines stay out of the test output.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});

  testDb.update(schema.courses).set({ price: 4900 }).run();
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
  ada = addUser("Ada");
  ben = addUser("Ben");
  enrol(ada);
  enrol(ben);
  start = Date.now() + MINUTE;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function addUser(name: string, role = UserRole.Student) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name.toLowerCase()}@example.com`, role })
    .returning()
    .get();
}

function enrol(user: User) {
  testDb
    .insert(schema.enrollments)
    .values({ userId: user.id, courseId: base.course.id })
    .run();
}

function startDiscussion(user: User) {
  return testDb
    .insert(schema.comments)
    .values({ userId: user.id, lessonId, body: "How does this work?" })
    .returning()
    .get().id;
}

async function reply(user: User, parentId: number) {
  await lessonRoute.action(
    await routeArgs({
      pattern: "/courses/:slug/lessons/:lessonId",
      params: { slug, lessonId: String(lessonId) },
      userId: user.id,
      form: {
        intent: "create-comment",
        body: "Like so.",
        parentId: String(parentId),
      },
    })
  );
}

/** Someone buys the course and asks for the money back. */
async function askForRefund(name: string) {
  const buyer = addUser(name);
  await responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug },
        userId: buyer.id,
        country: "US",
        form: { intent: "confirm-purchase" },
      })
    )
  );
  const purchase = testDb
    .select()
    .from(schema.purchases)
    .where(eq(schema.purchases.userId, buyer.id))
    .get();
  if (!purchase) throw new Error("Nothing was bought.");
  await responseOf(
    refundRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/refund",
        params: { slug },
        userId: buyer.id,
        form: { reason: "It isn't for me.", purchaseId: String(purchase.id) },
      })
    )
  );
  return buyer;
}

async function feedOf(user: User) {
  const feed = await feedRoute.loader(
    await routeArgs({
      pattern: "/api/notifications",
      params: {},
      userId: user.id,
    })
  );
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed.items;
}

const textOf = (item: Awaited<ReturnType<typeof feedOf>>[number]) =>
  item.text.map((p) => (typeof p === "string" ? p : p.strong)).join("");

const cleanUp = (user: User, at = start) =>
  cleanUpCommand([user.email], { now: new Date(at) });

const runAt = (time: number) => runJob({ now: new Date(time) });

/** What the future account deletion will do, for someone who only commented. */
function deleteAccount(user: User) {
  const { comments, enrollments, users } = schema;
  testDb.delete(comments).where(eq(comments.userId, user.id)).run();
  testDb.delete(enrollments).where(eq(enrollments.userId, user.id)).run();
  testDb.delete(users).where(eq(users.id, user.id)).run();
}

describe("at Knock", () => {
  it("deletes the person in the background, but nobody else", async () => {
    await reply(base.instructor, startDiscussion(ada));
    await reply(base.instructor, startDiscussion(ben));
    await runAt(start + MINUTE);
    expect(await feedOf(ada)).toHaveLength(1);

    expect(cleanUp(ada, start + HOUR)).toMatchObject({ ok: true });
    await runAt(start + HOUR + 1_000);

    expect(await feedOf(ada)).toEqual([]);
    expect(knock.knows(ada.knockId)).toBe(false);
    expect(await feedOf(ben)).toHaveLength(1);
  });

  it("takes a Buyer's emails and address too", async () => {
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", "cleo@example.com");
    const cleo = await askForRefund("Cleo");
    await runAt(start + MINUTE);
    expect(knock.sent.join()).toContain("cleo@example.com");

    cleanUp(cleo, start + HOUR);
    await runAt(start + HOUR + 1_000);

    expect(knock.knows(cleo.knockId)).toBe(false);
  });

  it("retries for as long as Knock is down, with growing gaps", async () => {
    await reply(base.instructor, startDiscussion(ada));
    await runAt(start);
    cleanUp(ada);

    knock.state = "down";
    const errors = vi.mocked(console.error);
    const triedAt: number[] = [];
    for (let time = start; time < start + 2 * HOUR; time += 30_000) {
      errors.mockClear();
      await runAt(time);
      if (errors.mock.calls.length > 0) triedAt.push(time);
    }
    const gaps = triedAt.slice(1).map((time, i) => (time - triedAt[i]) / 1_000);
    expect(gaps.slice(0, 7)).toEqual([30, 30, 60, 120, 240, 480, 600]);
    expect(new Set(gaps.slice(7))).toEqual(new Set([600]));
    // Unlike an event, it isn't given up on after 24 hours.
    await runAt(start + 3 * DAY);
    expect(knock.knows(ada.knockId)).toBe(true);

    knock.state = "up";
    await runAt(start + 3 * DAY + 10 * MINUTE);
    expect(knock.knows(ada.knockId)).toBe(false);
  });

  it("deletes them again after 24 hours, in case a late event brought them back", async () => {
    const [dora, eve] = [
      addUser("Dora", UserRole.Admin),
      addUser("Eve", UserRole.Admin),
    ];
    await askForRefund("Cleo");
    // Knock takes the event, but we never hear, so it must be sent again as it was.
    knock.state = "accepts-then-breaks";
    await runAt(start + MINUTE);
    cleanUp(dora, start + 2 * MINUTE);
    knock.state = "up";
    await runAt(start + HOUR);
    await runAt(start + 2 * HOUR);
    expect(await feedOf(eve)).toHaveLength(1);

    // A repeat can reach Knock after the first deletion.
    knock.deliver(dora.knockId, "new-refund-request", {});
    await runAt(start + DAY);
    expect(knock.knows(dora.knockId)).toBe(true);
    await runAt(start + DAY + 2 * MINUTE);

    expect(knock.knows(dora.knockId)).toBe(false);
    expect(await feedOf(eve)).toHaveLength(1);
    // Knock was never sent the same event with other recipients, which it refuses.
    const sent = knock.triggers.filter((t) => t.recipients.length > 1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(eventsNaming(dora)).toBe(0);
  });

  it("still knows whom to delete when the account is gone", async () => {
    await reply(base.instructor, startDiscussion(ada));
    await runAt(start);
    cleanUp(ada);
    testDb.delete(schema.comments).run();
    deleteAccount(ada);

    await runAt(start + 1_000);
    expect(knock.knows(ada.knockId)).toBe(false);

    knock.deliver(ada.knockId, "new-reply", {});
    await runAt(start + DAY + 1_000);
    expect(knock.knows(ada.knockId)).toBe(false);
  });

  it("waits while Knock isn't set up", async () => {
    await reply(base.instructor, startDiscussion(ada));
    await runAt(start);
    vi.stubEnv("KNOCK_API_KEY", undefined);
    cleanUp(ada);
    await runAt(start + 1_000);

    vi.stubEnv("KNOCK_API_KEY", "sk_test_fake");
    await runAt(start + 2_000);

    expect(knock.knows(ada.knockId)).toBe(false);
  });
});

/** The outbox shows nowhere in Cadence, so this looks in the table. */
function eventsNaming({ knockId }: User) {
  return testDb
    .select()
    .from(schema.outboxEvents)
    .all()
    .filter(({ recipients, pushRecipients }) =>
      [...recipients, ...(pushRecipients ?? [])].includes(knockId)
    ).length;
}

async function postPush(user: User, browser: Browser, intent: string) {
  const result = await pushRoute.action(
    await routeArgs({
      pattern: "/api/push",
      params: {},
      userId: user.id,
      form: { intent, ...browser.subscription },
      cookie: browser.cookie,
    })
  );
  const cookie = new Headers(result.init?.headers).get("Set-Cookie");
  if (cookie) browser.cookie = cookie.split(";")[0];
  return result.data;
}

async function turnPushOn(user: User) {
  const browser = push.newBrowser();
  await postPush(user, browser, "turn-on");
  return browser;
}

async function switchesOn(user: User) {
  const { pushChoices } = await rootRoute.loader(
    await routeArgs({ pattern: "/settings", params: {}, userId: user.id })
  );
  return pushChoices.map(({ on }) => on);
}

describe("in Cadence", () => {
  it("deletes push and its choices at once, and only that person's", async () => {
    const adas = await turnPushOn(ada);
    const bens = await turnPushOn(ben);
    for (const user of [ada, ben]) {
      await pushTypesRoute.action(
        await routeArgs({
          pattern: "/api/push-types",
          params: {},
          userId: user.id,
          form: { type: PushType.Replies, on: "false" },
        })
      );
    }

    cleanUp(ada);

    expect(await postPush(ada, adas, "visit")).toMatchObject({
      endpoint: null,
      wanted: false,
    });
    expect(await switchesOn(ada)).toEqual([true]);
    expect(await postPush(ben, bens, "visit")).toMatchObject({ wanted: true });
    expect(await switchesOn(ben)).toEqual([false]);
  });

  it("deletes the events addressed only to them, sent or not", async () => {
    const discussion = startDiscussion(ada);
    await reply(base.instructor, discussion);
    await runAt(start + MINUTE);
    knock.state = "down";
    await reply(base.instructor, discussion);
    await runAt(start + 2 * MINUTE);
    knock.state = "up";
    await reply(base.instructor, discussion);
    await reply(base.instructor, startDiscussion(ben));
    expect(eventsNaming(ada)).toBe(3);

    cleanUp(ada, start + 3 * MINUTE);

    expect(eventsNaming(ada)).toBe(0);
    knock.triggers.length = 0;
    await runAt(start + HOUR);
    expect(knock.triggers.map((t) => t.recipients)).toEqual([
      [{ id: ben.knockId }],
    ]);
  });

  it("takes them out of a shared event that Knock hasn't been sent", async () => {
    const dora = addUser("Dora", UserRole.Admin);
    const eve = addUser("Eve", UserRole.Admin);
    await askForRefund("Cleo");

    cleanUp(dora);

    expect(eventsNaming(dora)).toBe(0);
    await runAt(start + MINUTE);
    expect(await feedOf(eve)).toHaveLength(1);
    expect(knock.sent.join()).not.toContain(dora.knockId);
  });

  it("takes them out of a shared event that failed, so a resend leaves them out", async () => {
    const dora = addUser("Dora", UserRole.Admin);
    const eve = addUser("Eve", UserRole.Admin);
    await askForRefund("Cleo");
    knock.state = "down";
    await runAt(start);
    cleanUp(dora, start + HOUR);
    await runAt(start + DAY);
    knock.state = "up";
    await runAt(start + DAY + 2 * HOUR);

    const { output } = await repairCommand(["list"]);
    const [id = "none listed"] = output.match(/[0-9a-f]{32}/g) ?? [];
    expect(await repairCommand(["resend", id])).toMatchObject({ ok: true });

    expect(await feedOf(eve)).toHaveLength(1);
    expect(knock.knows(dora.knockId)).toBe(false);
  });

  it("leaves what they did in other people's feeds, as someone", async () => {
    await reply(ada, startDiscussion(ben));
    await runAt(start);
    expect((await feedOf(ben)).map(textOf)).toEqual([
      "Ada replied to your discussion on Closures",
    ]);

    cleanUp(ada);
    deleteAccount(ada);
    await runAt(start + 1_000);
    await runAt(start + 2 * DAY);

    expect((await feedOf(ben)).map(textOf)).toEqual([
      "Someone replied to your discussion on Closures",
    ]);
  });
});

describe("the command", () => {
  it("does no harm when run again, at any point", async () => {
    await reply(base.instructor, startDiscussion(ada));
    await reply(ada, startDiscussion(ben));
    await runAt(start);

    for (const at of [0, 1_000, HOUR, 2 * DAY]) {
      expect(cleanUp(ada, start + at)).toMatchObject({ ok: true });
      expect(cleanUp(ada, start + at)).toMatchObject({ ok: true });
      await runAt(start + at);
    }
    // The last 24 hours count from the last time it was run.
    knock.deliver(ada.knockId, "new-reply", {});
    await runAt(start + 3 * DAY - MINUTE);
    expect(knock.knows(ada.knockId)).toBe(true);
    await runAt(start + 3 * DAY);

    expect(knock.knows(ada.knockId)).toBe(false);
    expect(await feedOf(ben)).toHaveLength(1);
  });

  it("keeps a second run that comes while Knock is still answering", async () => {
    await reply(base.instructor, startDiscussion(ada));
    await runAt(start);
    cleanUp(ada);
    const run = runAt(start + 2 * DAY);
    cleanUp(ada, start + 2 * DAY);
    await run;

    knock.deliver(ada.knockId, "new-reply", {});
    await runAt(start + 2 * DAY + 1_000);
    expect(knock.knows(ada.knockId)).toBe(false);
  });

  it("does nothing for an address without an account", async () => {
    await reply(base.instructor, startDiscussion(ada));

    const nobody = cleanUpCommand(["nobody@example.com"]);
    expect(nobody.ok).toBe(false);
    expect(nobody.output).toContain("No account");
    expect(cleanUpCommand([])).toMatchObject({
      ok: false,
      output: expect.stringContaining("Usage"),
    });

    await runAt(start);
    expect(await feedOf(ada)).toHaveLength(1);
  });
});
