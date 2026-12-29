import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateVAPIDKeys } from "web-push";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import { startNotifications } from "~/lib/notifications/start.server";
import * as feedRoute from "./api.notifications";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as questionsRoute from "./instructor.questions";
import * as layoutRoute from "./layout.app";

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
let lessonId: number;
let learnerId: number;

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
  learnerId = base.user.id;
  enrol(learnerId);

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

async function postOnLesson(userId: number, body: string, parentId?: number) {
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

/** The lesson's Discussions, as its instructor sees them, newest last. */
async function discussions() {
  const { comments } = await lessonRoute.loader(
    await routeArgs({
      pattern: "/courses/:slug/lessons/:lessonId",
      params: { slug, lessonId: String(lessonId) },
      userId: base.instructor.id,
    })
  );
  return comments;
}

/**
 * A Discussion that was already there. Starting one through the page would also
 * tell the instructor, which these tests aren't about.
 */
async function startDiscussion(userId = learnerId) {
  return testDb
    .insert(schema.comments)
    .values({ userId, lessonId, body: "How does this work?" })
    .returning()
    .get().id;
}

/** Replies from the lesson page and gives back the Reply's id. */
async function reply(userId: number, discussionId: number, body = "Like so.") {
  await postOnLesson(userId, body, discussionId);
  const discussion = (await discussions()).find(
    ({ id }) => id === discussionId
  );
  return Math.max(...(discussion?.replies ?? []).map(({ id }) => id));
}

async function openFeed(userId: number | null) {
  return feedRoute.loader(
    await routeArgs({ pattern: "/api/notifications", params: {}, userId })
  );
}

/** The feed's Notifications. Fails the test if the feed couldn't be read. */
async function notifications(userId: number) {
  const feed = await openFeed(userId);
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed;
}

async function markSeen(userId: number | null, id: string) {
  return feedRoute.action(
    await routeArgs({
      pattern: "/api/notifications",
      params: {},
      userId,
      form: { intent: "mark-seen", id },
    })
  );
}

/** Keeps expected log lines out of the test output. */
function quiet(method: "error" | "info") {
  return vi.spyOn(console, method).mockImplementation(() => {});
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a New Reply", () => {
  it("reaches the person who started the Discussion", async () => {
    const discussionId = await startDiscussion();
    const replyId = await reply(base.instructor.id, discussionId);

    await runJob({ now: new Date() });

    expect(await notifications(learnerId)).toMatchObject({
      unseen: 1,
      items: [
        {
          type: "new-reply",
          area: "Learning",
          text: [
            { strong: "Test Instructor" },
            " replied to your discussion on ",
            { strong: "Closures" },
          ],
          link: `/courses/${slug}/lessons/${lessonId}?comment=${replyId}`,
          button: "Reply",
          seen: false,
        },
      ],
    });
  });

  it("reaches them from the Questions screen too", async () => {
    const discussionId = await startDiscussion();
    await responseOf(
      questionsRoute.action(
        await routeArgs({
          pattern: "/instructor/questions",
          params: {},
          userId: base.instructor.id,
          form: {
            intent: "reply",
            commentId: String(discussionId),
            body: "Like so.",
          },
        })
      )
    );
    await runJob({ now: new Date() });

    expect(await notifications(learnerId)).toMatchObject({
      unseen: 1,
      items: [{ type: "new-reply" }],
    });
  });

  it("reaches nobody else", async () => {
    const mia = addUser("Mia");
    enrol(mia);
    const discussionId = await startDiscussion();
    await reply(mia, discussionId);
    await reply(base.instructor.id, discussionId);
    await runJob({ now: new Date() });

    expect((await notifications(learnerId)).unseen).toBe(2);
    expect((await notifications(mia)).items).toEqual([]);
    expect((await notifications(base.instructor.id)).items).toEqual([]);
  });

  it("isn't created for a Reply to your own Discussion", async () => {
    await reply(learnerId, await startDiscussion());
    await runJob({ now: new Date() });

    expect(knock.triggers).toEqual([]);
  });

  it("isn't created for someone who can no longer open the course", async () => {
    const discussionId = await startDiscussion();
    testDb.delete(schema.enrollments).run();
    await reply(base.instructor.id, discussionId);
    await runJob({ now: new Date() });

    expect(knock.triggers).toEqual([]);
  });

  it("reaches an instructor or a Platform Admin who isn't enrolled", async () => {
    const admin = addUser("Ada", schema.UserRole.Admin);
    await reply(learnerId, await startDiscussion(admin));
    await reply(learnerId, await startDiscussion(base.instructor.id));
    await runJob({ now: new Date() });

    expect((await notifications(admin)).unseen).toBe(1);
    expect((await notifications(base.instructor.id)).unseen).toBe(1);
  });

  it("isn't created if the Reply fails", async () => {
    const discussionId = await startDiscussion();
    testDb.run(
      sql`create trigger fail_reply after insert on outbox_events
          begin select raise(abort, 'no'); end`
    );
    await postOnLesson(base.instructor.id, "Like so.", discussionId);
    testDb.run(sql`drop trigger fail_reply`);
    await runJob({ now: new Date() });

    // Neither the Reply nor its event was kept.
    expect((await discussions())[0].replies).toEqual([]);
    expect(knock.triggers).toEqual([]);
  });

  it("gives Knock no names and nothing people wrote", async () => {
    const discussionId = await startDiscussion();
    const replyId = await reply(
      base.instructor.id,
      discussionId,
      "A private answer"
    );
    await runJob({ now: new Date() });

    expect(knock.triggers).toEqual([
      {
        workflow: "new-reply",
        idempotencyKey: expect.stringMatching(/^[0-9a-f]{32}$/),
        recipients: [{ id: expect.stringMatching(/^cadence_[0-9a-f]{32}$/) }],
        data: {
          event_id: knock.triggers[0].idempotencyKey,
          area: "Learning",
          occurred_at: expect.any(String),
          replier_id: expect.stringMatching(/^cadence_[0-9a-f]{32}$/),
          comment_id: replyId,
          lesson_id: lessonId,
        },
      },
    ]);
    const sent = knock.sent.join();
    for (const detail of [
      "Test User",
      "Test Instructor",
      "@example.com",
      "Closures",
      "Test Course",
      "A private answer",
      "How does this work?",
    ]) {
      expect(sent).not.toContain(detail);
    }
  });

  it("shows the replier's current name, or Someone if they're gone", async () => {
    await reply(base.instructor.id, await startDiscussion());
    await runJob({ now: new Date() });
    const who = async () => (await notifications(learnerId)).items[0].text[0];

    testDb
      .update(schema.users)
      .set({ name: "Bea <b>" })
      .where(eq(schema.users.id, base.instructor.id))
      .run();
    expect(await who()).toEqual({ strong: "Bea <b>" });

    // Nothing can delete an account yet, so stand in for it.
    testDb
      .update(schema.users)
      .set({ knockId: "cadence_other" })
      .where(eq(schema.users.id, base.instructor.id))
      .run();
    expect(await who()).toEqual({ strong: "Someone" });
  });
});

describe("the feed", () => {
  it("shows the latest first, and counts them all", async () => {
    const discussionId = await startDiscussion();
    const replies: number[] = [];
    for (let n = 0; n < 3; n++) {
      replies.push(await reply(base.instructor.id, discussionId, `Reply ${n}`));
      await runJob({ now: new Date() });
    }

    const { items, unseen } = await notifications(learnerId);

    expect(unseen).toBe(3);
    expect(items.map(({ link }) => Number(link.split("=")[1]))).toEqual(
      replies.reverse()
    );
  });

  it("is only for someone signed in", async () => {
    expect(await responseOf(openFeed(null))).toMatchObject({ status: 401 });
    expect(await responseOf(markSeen(null, "x"))).toMatchObject({
      status: 401,
    });
  });
});

describe("marking a Notification as seen", () => {
  it("clears it from the count and keeps it in the feed", async () => {
    const discussionId = await startDiscussion();
    await reply(base.instructor.id, discussionId);
    await reply(base.instructor.id, discussionId, "And another thing.");
    await runJob({ now: new Date() });
    const [newest] = (await notifications(learnerId)).items;

    expect(await responseOf(markSeen(learnerId, newest.id))).toMatchObject({
      status: 200,
    });

    expect(await notifications(learnerId)).toMatchObject({
      unseen: 1,
      items: [{ id: newest.id, seen: true }, { seen: false }],
    });
  });

  it("is refused for someone else's", async () => {
    await reply(base.instructor.id, await startDiscussion());
    await runJob({ now: new Date() });
    const [mine] = (await notifications(learnerId)).items;

    const refused = await responseOf(markSeen(base.instructor.id, mine.id));

    expect(refused).toMatchObject({ status: 404 });
    expect(refused).toEqual(
      await responseOf(markSeen(base.instructor.id, "made-up"))
    );
    expect((await notifications(learnerId)).unseen).toBe(1);
  });

  it("fails if Knock is down, so the page can show it as unseen", async () => {
    await reply(base.instructor.id, await startDiscussion());
    await runJob({ now: new Date() });
    const [mine] = (await notifications(learnerId)).items;
    quiet("error");

    knock.state = "down";

    expect(await responseOf(markSeen(learnerId, mine.id))).toMatchObject({
      status: 503,
    });
  });
});

describe("loading a page", () => {
  async function loadPage(userId: number | null, inApp = false) {
    return layoutRoute.loader(
      await routeArgs({ pattern: "/courses", params: {}, userId, inApp })
    );
  }

  it("has the count straight away", async () => {
    await reply(base.instructor.id, await startDiscussion());
    await runJob({ now: new Date() });

    expect((await loadPage(learnerId)).feed).toMatchObject({ unseen: 1 });
    expect((await loadPage(null)).feed).toBeNull();
  });

  it("doesn't wait for Knock when moving around the app", async () => {
    knock.state = "silent";

    expect((await loadPage(learnerId, true)).feed).toBeNull();
  });

  it.each(["down", "silent"] as const)(
    "still works when Knock is %s, and says the feed failed",
    async (state) => {
      quiet("error");
      knock.state = state;

      expect(await loadPage(learnerId)).toMatchObject({
        currentUser: { id: learnerId },
        feed: { status: "failed" },
      });
    }
  );
});

describe("sending events", () => {
  it("repeats a failed one with the same key and content", async () => {
    await reply(base.instructor.id, await startDiscussion());
    const now = new Date();
    quiet("error");
    vi.stubEnv("KNOCK_API_KEY", "sk_test_wrong");
    await runJob({ now });
    knock.state = "down";
    await runJob({ now: new Date(now.getTime() + 60_000) });
    expect(await responseOf(openFeed(learnerId))).toMatchObject({
      status: 503,
    });

    vi.stubEnv("KNOCK_API_KEY", "sk_test_fake");
    knock.state = "accepts-then-breaks";
    await runJob({ now: new Date(now.getTime() + 120_000) });
    knock.state = "up";
    await runJob({ now: new Date(now.getTime() + 180_000) });
    await runJob({ now: new Date(now.getTime() + 240_000) });

    expect(knock.triggers).toHaveLength(2);
    expect(knock.triggers[1]).toEqual(knock.triggers[0]);
    expect((await notifications(learnerId)).unseen).toBe(1);
  });

  it("skips them for good when Knock isn't set up", async () => {
    const info = quiet("info");
    vi.stubEnv("KNOCK_API_KEY", undefined);
    await reply(base.instructor.id, await startDiscussion());
    const now = new Date();
    await runJob({ now });

    expect(await openFeed(learnerId)).toEqual({ status: "not-set-up" });
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("Skipped new-reply"),
      expect.objectContaining({ lesson_id: lessonId })
    );

    // Adding a key later doesn't send what was missed.
    vi.stubEnv("KNOCK_API_KEY", "sk_test_fake");
    await runJob({ now: new Date(now.getTime() + 3_600_000) });
    expect(knock.triggers).toEqual([]);
  });
});

type VapidKeys = ReturnType<typeof generateVAPIDKeys>;

/** Every setting that production needs, besides Knock's. */
function setUpProduction() {
  const keys = generateVAPIDKeys();
  vi.stubEnv("DEV", false);
  vi.stubEnv("VAPID_PUBLIC_KEY", keys.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
  vi.stubEnv("RESEND_API_KEY", "re_fake");
  vi.stubEnv("ALERT_EMAIL_ADDRESS", "developer@example.org");
  vi.stubEnv("APP_URL", "https://cadence.example");
  return keys;
}

describe("starting the server", () => {
  it.each([
    "KNOCK_API_KEY",
    "KNOCK_FEED_CHANNEL_ID",
    "VAPID_PUBLIC_KEY",
    "VAPID_PRIVATE_KEY",
    "RESEND_API_KEY",
    "ALERT_EMAIL_ADDRESS",
    "APP_URL",
  ])("is refused in production without %s", (name) => {
    setUpProduction();
    vi.stubEnv(name, undefined);

    expect(() => startNotifications()).toThrow(name);
  });

  it.each([
    ["https://cadence.example"],
    ["https://cadence.example:8443/"],
    // For a production build that runs on the developer's own computer.
    ["http://localhost:3000"],
  ])("works in production with APP_URL=%s", (address) => {
    setUpProduction();
    vi.stubEnv("APP_URL", address);

    expect(() => startNotifications()()).not.toThrow();
  });

  it.each([
    ["cadence.example"],
    ["cadence.example:443"],
    ["localhost:3000"],
    ["http://cadence.example"],
    ["mailto:hello@cadence.example"],
  ])("is refused in production with APP_URL=%s", (address) => {
    setUpProduction();
    vi.stubEnv("APP_URL", address);

    expect(() => startNotifications()()).toThrow("APP_URL");
  });

  it.each<[string, (keys: VapidKeys) => Partial<VapidKeys>]>([
    [
      "a cut-off private key",
      (k) => ({ privateKey: k.privateKey.slice(0, -3) }),
    ],
    [
      "a private key with a newline",
      (k) => ({ privateKey: `${k.privateKey}\n` }),
    ],
    ["a padded private key", (k) => ({ privateKey: `${k.privateKey}=` })],
    ["a cut-off public key", (k) => ({ publicKey: k.publicKey.slice(0, -3) })],
    [
      "keys from two pairs",
      () => ({ publicKey: generateVAPIDKeys().publicKey }),
    ],
  ])("is refused in production with %s for push", (_, change) => {
    const keys = setUpProduction();
    const { publicKey, privateKey } = { ...keys, ...change(keys) };
    vi.stubEnv("VAPID_PUBLIC_KEY", publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", privateKey);

    expect(() => startNotifications()()).toThrow("VAPID_PRIVATE_KEY");
  });

  it("runs one job, however often development reloads the code", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await reply(base.instructor.id, await startDiscussion());

    startNotifications();
    vi.resetModules();
    const reloaded = await import("~/lib/notifications/start.server");
    const stop = reloaded.startNotifications();
    await vi.advanceTimersByTimeAsync(10_000);
    stop();

    expect(knock.triggers).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
