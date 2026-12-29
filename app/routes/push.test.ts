import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { useFakePush } from "~/test/fake-push";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import { startNotifications } from "~/lib/notifications/start.server";
import * as logoutRoute from "./api.logout";
import * as feedRoute from "./api.notifications";
import * as pushRoute from "./api.push";
import * as switchUserRoute from "./api.switch-user";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";
import * as loginRoute from "./login";
import * as openRoute from "./push.$eventId";
import * as signupRoute from "./signup";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

type FakePush = ReturnType<typeof useFakePush>;
type Browser = ReturnType<FakePush["newBrowser"]>;
type User = typeof schema.users.$inferSelect;

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let knock: ReturnType<typeof useFakeKnock>;
let push: FakePush;
let lessonId: number;
let learnerId: number;
let discussionId: number;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  knock = useFakeKnock();
  push = useFakePush();
  learnerId = base.user.id;

  testDb
    .insert(schema.enrollments)
    .values({ userId: learnerId, courseId: base.course.id })
    .run();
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
  discussionId = testDb
    .insert(schema.comments)
    .values({ userId: learnerId, lessonId, body: "How does this work?" })
    .returning()
    .get().id;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Posts to the push route, and keeps the cookie it gives back. */
async function postPush(
  browser: Browser,
  userId: number | null,
  form: Record<string, string>
) {
  const result: unknown = await pushRoute
    .action(
      await routeArgs({
        pattern: "/api/push",
        params: {},
        userId,
        form,
        cookie: browser.cookie,
      })
    )
    .catch((thrown: unknown) => thrown);
  if (typeof result === "object" && result !== null && "init" in result) {
    const init = result.init as ResponseInit | null;
    const cookie = new Headers(init?.headers).get("Set-Cookie");
    if (cookie) browser.cookie = cookie.split(";")[0];
  }
  return responseOf(Promise.resolve(result));
}

async function turnOn(browser: Browser, userId: number | null = learnerId) {
  return postPush(browser, userId, {
    intent: "turn-on",
    ...browser.subscription,
  });
}

/** The instructor replies to the Learner's Discussion. */
async function reply() {
  await lessonRoute.action(
    await routeArgs({
      pattern: "/courses/:slug/lessons/:lessonId",
      params: { slug: "test-course", lessonId: String(lessonId) },
      userId: base.instructor.id,
      form: {
        intent: "create-comment",
        body: "Like so.",
        parentId: String(discussionId),
      },
    })
  );
}

async function setup(browser: Browser, userId = learnerId) {
  return pushRoute.loader(
    await routeArgs({
      pattern: "/api/push",
      params: {},
      userId,
      cookie: browser.cookie,
    })
  );
}

function endpointOf({ subscription }: Browser) {
  return { endpoint: subscription.endpoint };
}

async function feed(userId: number) {
  const feed = await feedRoute.loader(
    await routeArgs({ pattern: "/api/notifications", params: {}, userId })
  );
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed;
}

async function newestEvent(userId: number) {
  return (await feed(userId)).items[0].id;
}

async function open(userId: number | null, eventId: string, browser?: Browser) {
  return responseOf(
    openRoute.loader(
      await routeArgs({
        pattern: "/push/:eventId",
        params: { eventId },
        userId,
        cookie: browser?.cookie,
      })
    )
  );
}

/** What every page does once it has loaded. */
async function visit(browser: Browser, userId: number | null) {
  return postPush(browser, userId, { intent: "visit" });
}

async function signOut(browser: Browser, userId = learnerId) {
  await logoutRoute.action(
    await routeArgs({
      pattern: "/api/logout",
      params: {},
      userId,
      form: {},
      cookie: browser.cookie,
    })
  );
}

/** Each way to become someone, in a browser where `userId` may be signed in. */
const waysIn = {
  "logging in": async (browser: Browser, userId: number | null, to: User) =>
    loginRoute.action(
      await routeArgs({
        pattern: "/login",
        params: {},
        userId,
        form: { email: to.email },
        cookie: browser.cookie,
      })
    ),
  "signing up with an email that has an account": async (
    browser: Browser,
    userId: number | null,
    to: User
  ) =>
    signupRoute.action(
      await routeArgs({
        pattern: "/signup",
        params: {},
        userId,
        form: { name: to.name, email: to.email },
        cookie: browser.cookie,
      })
    ),
  "switching in the DevUI panel": async (
    browser: Browser,
    userId: number | null,
    to: User
  ) =>
    switchUserRoute.action(
      await routeArgs({
        pattern: "/api/switch-user",
        params: {},
        userId,
        form: { userId: String(to.id) },
        cookie: browser.cookie,
      })
    ),
};

/** Keeps expected log lines out of the test output. */
function quiet(method: "error" | "warn") {
  return vi.spyOn(console, method).mockImplementation(() => {});
}

describe("a New Reply", () => {
  it("is pushed to every browser where the person has push on", async () => {
    const laptop = push.newBrowser("google");
    const phone = push.newBrowser("mozilla");
    const someoneElses = push.newBrowser();
    await turnOn(laptop);
    await turnOn(phone);
    await turnOn(someoneElses, base.instructor.id);

    await reply();
    await runJob({ now: new Date() });

    const expected = expect.objectContaining({
      body: "Test Instructor replied to your discussion on Closures",
    });
    expect(laptop.received).toEqual([expected]);
    expect(phone.received).toEqual([expected]);
    expect(someoneElses.received).toEqual([]);
  });

  it("waits up to 3 days from when the Reply happened", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    vi.useFakeTimers({ toFake: ["Date"] });
    const repliedAt = new Date();
    await reply();

    // Knock was down for the first two hours.
    await runJob({ now: new Date(repliedAt.getTime() + 2 * 3_600_000) });

    expect(browser.received).toEqual([
      expect.objectContaining({ ttl: 70 * 3_600 }),
    ]);
  });

  it("isn't pushed once it's 3 days old", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    await reply();

    await runJob({ now: new Date(Date.now() + 3 * 24 * 3_600_000) });

    expect(knock.triggers).toHaveLength(1);
    expect(push.requests).toEqual([]);
  });

  it("is pushed only once Knock has accepted it", async () => {
    quiet("error");
    const browser = push.newBrowser();
    await turnOn(browser);
    await reply();
    const now = new Date();

    knock.state = "down";
    await runJob({ now });
    expect(push.requests).toEqual([]);

    knock.state = "up";
    await runJob({ now: new Date(now.getTime() + 60_000) });
    await runJob({ now: new Date(now.getTime() + 120_000) });
    expect(browser.received).toHaveLength(1);
  });

  it("carries its event id, so a repeat replaces the first", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    await reply();
    await runJob({ now: new Date() });

    const eventId = await newestEvent(learnerId);
    expect(browser.received).toEqual([
      expect.objectContaining({ event: eventId, topic: eventId }),
    ]);
  });

  it("reaches the other browsers when one is out of reach", async () => {
    const log = quiet("error");
    const gone = push.newBrowser();
    const working = push.newBrowser("apple");
    await turnOn(gone);
    await turnOn(working);
    gone.forgotten = true;

    await reply();
    await runJob({ now: new Date() });

    expect(working.received).toHaveLength(1);
    // An address is a secret, so the log has only its host.
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("fcm.googleapis.com: 410");
    expect(logged).not.toContain(gone.subscription.endpoint);
  });

  it("isn't waited for forever when a push service doesn't answer", async () => {
    const log = quiet("error");
    const limits: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const limit = new AbortController();
      limits.push(limit);
      return limit.signal;
    });
    await turnOn(push.newBrowser());
    await reply();
    push.state = "silent";

    const run = runJob({ now: new Date() });
    await vi.waitFor(() => expect(push.requests).toHaveLength(1));
    limits.at(-1)?.abort();
    await run;

    expect(JSON.stringify(log.mock.calls)).toContain("Couldn't push");
  });
});

describe("turning push on and off", () => {
  it("applies to one browser", async () => {
    const laptop = push.newBrowser();
    const phone = push.newBrowser();
    await turnOn(laptop);
    await turnOn(phone);
    await postPush(laptop, learnerId, { intent: "turn-off" });

    expect(await setup(laptop)).toMatchObject({ endpoint: null });
    expect(await setup(phone)).toMatchObject(endpointOf(phone));
    await reply();
    await runJob({ now: new Date() });
    expect(laptop.received).toEqual([]);
    expect(phone.received).toHaveLength(1);
  });

  it("gives a browser to the last person who turned it on there", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    expect(await setup(shared, base.instructor.id)).toMatchObject({
      endpoint: null,
    });
    await turnOn(shared, base.instructor.id);

    expect(await setup(shared)).toMatchObject({ endpoint: null });
    await reply();
    await runJob({ now: new Date() });
    expect(shared.received).toEqual([]);
  });

  it("can't be used to turn off someone else's", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await postPush(shared, base.instructor.id, { intent: "turn-off" });
    expect(await setup(shared)).toMatchObject(endpointOf(shared));
  });

  it("replaces the old address when a browser subscribes again", async () => {
    const before = push.newBrowser();
    await turnOn(before);
    const after = push.newBrowser();
    after.cookie = before.cookie;
    await turnOn(after);

    await reply();
    await runJob({ now: new Date() });
    expect(before.received).toEqual([]);
    expect(after.received).toHaveLength(1);
  });

  it("is only for someone signed in", async () => {
    const browser = push.newBrowser();
    expect(await turnOn(browser, null)).toMatchObject({ status: 401 });
  });

  it("works with Google, Mozilla, Apple and Microsoft", async () => {
    for (const service of [
      "google",
      "mozilla",
      "apple",
      "microsoft",
    ] as const) {
      const browser = push.newBrowser(service);
      expect(await turnOn(browser)).toMatchObject({ status: 200 });
    }
    await reply();
    await runJob({ now: new Date() });
    expect(push.requests.sort()).toEqual([
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "web.push.apple.com",
      "wns2-by3p.notify.windows.com",
    ]);
  });

  it.each([
    "https://example.com/push",
    "http://fcm.googleapis.com/fcm/send/1",
    "https://fcm.googleapis.com:8443/fcm/send/1",
    "https://fcm.googleapis.com@example.com/1",
    "https://fcm.googleapis.com.example.com/1",
    "https://evilnotify.windows.com/w/1",
    "https://localhost/1",
  ])("refuses %s", async (endpoint) => {
    const browser = push.newBrowser();
    browser.subscription.endpoint = endpoint;
    expect(await turnOn(browser)).toMatchObject({ status: 422 });
    expect(await setup(browser)).toMatchObject({ endpoint: null });
  });

  it("refuses keys that a push couldn't be encrypted with", async () => {
    const browser = push.newBrowser();
    browser.subscription.auth = "short";
    expect(await turnOn(browser)).toMatchObject({ status: 400 });
  });
});

describe("clicking a push", () => {
  let eventId: string;

  beforeEach(async () => {
    await reply();
    await runJob({ now: new Date() });
    eventId = await newestEvent(learnerId);
  });

  it("opens the Reply and marks it as seen", async () => {
    const { location } = await open(learnerId, eventId);
    expect(location).toMatch(
      new RegExp(`^/courses/test-course/lessons/${lessonId}\\?comment=\\d+$`)
    );
    expect((await feed(learnerId)).unseen).toBe(0);
  });

  it("still opens it when Knock is down", async () => {
    quiet("error");
    knock.state = "down";
    const { location } = await open(learnerId, eventId);
    expect(location).toContain("/courses/test-course/lessons/");
  });

  it("asks nobody to log in, then comes back", async () => {
    expect(await open(null, eventId)).toMatchObject({
      location: `/login?redirectTo=${encodeURIComponent(`/push/${eventId}`)}`,
    });
  });

  it("tells someone else nothing, and leaves it unseen", async () => {
    const someoneElse = await open(base.instructor.id, eventId);
    expect(someoneElse).toMatchObject({ location: "/courses" });
    expect((await feed(learnerId)).unseen).toBe(1);
    // The same as for one that never existed.
    expect(await open(base.instructor.id, "0".repeat(32))).toEqual(someoneElse);
  });
});

describe("a shared browser", () => {
  /** Posts a Reply for the Learner, and counts what each browser then gets. */
  async function pushedTo(...browsers: Browser[]) {
    const before = browsers.map(({ received }) => received.length);
    await reply();
    await runJob({ now: new Date() });
    return browsers.map(({ received }, i) => received.length - before[i]);
  }

  it("gets no more push after signing out, unlike the person's others", async () => {
    const shared = push.newBrowser();
    const phone = push.newBrowser();
    await turnOn(shared);
    await turnOn(phone);

    await signOut(shared);

    expect(await pushedTo(shared, phone)).toEqual([0, 1]);
  });

  describe.each(Object.entries(waysIn))("%s", (_, become) => {
    it("over someone stops their push there", async () => {
      const shared = push.newBrowser();
      const phone = push.newBrowser();
      await turnOn(shared);
      await turnOn(phone);

      await responseOf(become(shared, learnerId, base.instructor));

      expect(await pushedTo(shared, phone)).toEqual([0, 1]);
    });

    it("as the same person keeps it", async () => {
      const browser = push.newBrowser();
      await turnOn(browser);
      await responseOf(become(browser, learnerId, base.user));
      expect(await pushedTo(browser)).toEqual([1]);
    });
  });

  it("stops the last person's push when someone new signs up", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await responseOf(
      waysIn["signing up with an email that has an account"](
        shared,
        learnerId,
        { ...base.user, name: "New", email: "new@example.com" }
      )
    );
    expect(await pushedTo(shared)).toEqual([0]);
  });

  it("has push off for the next person", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await signOut(shared);
    expect(await visit(shared, base.instructor.id)).toMatchObject({
      body: { endpoint: null, wanted: false },
    });
  });

  it("gives push back to someone who returns", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await signOut(shared);
    await turnOn(shared, base.instructor.id);
    await signOut(shared, base.instructor.id);

    expect(await visit(shared, learnerId)).toMatchObject({
      body: { endpoint: null, wanted: true },
    });
    await turnOn(shared);
    expect(await pushedTo(shared)).toEqual([1]);
  });

  it("doesn't give it back to someone who turned it off", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await postPush(shared, learnerId, { intent: "turn-off" });
    await signOut(shared);
    expect(await visit(shared, learnerId)).toMatchObject({
      body: { wanted: false },
    });
  });

  it("stops push on the next page after a session just ended", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    expect(await visit(shared, null)).toMatchObject({
      status: 200,
      body: { endpoint: null, wanted: false },
    });
    expect(await pushedTo(shared)).toEqual([0]);
  });

  it("stops push when someone else is there on the next page", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await visit(shared, base.instructor.id);
    expect(await pushedTo(shared)).toEqual([0]);
  });

  it("stops push when nobody, or someone else, clicks one", async () => {
    for (const clickedBy of [null, base.instructor.id]) {
      const shared = push.newBrowser();
      await turnOn(shared);
      expect(await pushedTo(shared)).toEqual([1]);
      await open(clickedBy, shared.received[0].event, shared);
      expect(await pushedTo(shared)).toEqual([0]);
    }
  });

  it("keeps someone's own push when they click one left behind", async () => {
    const shared = push.newBrowser();
    await turnOn(shared);
    await pushedTo(shared);
    await turnOn(shared, base.instructor.id);
    await open(base.instructor.id, shared.received[0].event, shared);
    expect(await setup(shared, base.instructor.id)).toMatchObject(
      endpointOf(shared)
    );
  });

  it("refuses a page that was opened by someone else", async () => {
    const shared = push.newBrowser();
    const stale = await postPush(shared, base.instructor.id, {
      intent: "turn-on",
      person: String(learnerId),
      ...shared.subscription,
    });
    expect(stale).toMatchObject({ status: 409 });
    expect(await setup(shared, base.instructor.id)).toMatchObject({
      endpoint: null,
    });
  });
});

describe("a browser nobody visits", () => {
  const DAY_MS = 24 * 3_600_000;
  const start = Date.now();
  const onDay = async (day: number) => {
    vi.setSystemTime(start + day * DAY_MS);
    await runJob({ now: new Date() });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: start });
  });

  it("loses its subscription after 30 days, and gets it back", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    await onDay(29);
    expect(await setup(browser)).toMatchObject(endpointOf(browser));
    await onDay(31);
    expect(await visit(browser, learnerId)).toMatchObject({
      body: { endpoint: null, wanted: true },
    });
  });

  it("isn't pushed to after 30 days, however late the job runs", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    vi.setSystemTime(start + 31 * DAY_MS);
    await reply();
    await runJob({ now: new Date() });
    expect(browser.received).toEqual([]);
  });

  it("counts from the last visit", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    await onDay(20);
    await visit(browser, learnerId);
    await onDay(49);
    expect(await setup(browser)).toMatchObject(endpointOf(browser));
  });

  it("is forgotten after 12 months without that person", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    await signOut(browser);
    await onDay(364);
    expect(await setup(browser)).toMatchObject({ wanted: true });
    // Someone else's visits don't count.
    await visit(browser, base.instructor.id);
    await onDay(366);
    expect(await setup(browser)).toMatchObject({ wanted: false });
  });

  it("is recognised for a year after each visit", async () => {
    const browser = push.newBrowser();
    await turnOn(browser);
    const result = await pushRoute.action(
      await routeArgs({
        pattern: "/api/push",
        params: {},
        userId: learnerId,
        form: { intent: "visit" },
        cookie: browser.cookie,
      })
    );
    const cookie = new Headers(result.init?.headers).get("Set-Cookie");
    expect(cookie).toContain("cadence_browser=");
    expect(cookie).toContain("Max-Age=31536000");
  });
});

describe("without the push keys", () => {
  it("development runs without push, and says so", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", undefined);
    const warn = quiet("warn");
    const browser = push.newBrowser();

    startNotifications()();
    expect(String(warn.mock.calls[0])).toContain("VAPID_PRIVATE_KEY");
    expect(await setup(browser)).toEqual({ status: "not-set-up" });
    expect(await turnOn(browser)).toMatchObject({ status: 503 });

    // The feed doesn't need them.
    await reply();
    await runJob({ now: new Date() });
    expect((await feed(learnerId)).unseen).toBe(1);
  });
});

describe("the contact address", () => {
  it.each([
    ["https://cadence.example", "https://cadence.example"],
    [undefined, "https://github.com/efe-osa/cohort-005-project"],
  ])("with APP_URL=%s is %s", async (site, contact) => {
    vi.stubEnv("APP_URL", site);
    const browser = push.newBrowser();
    await turnOn(browser);
    await reply();
    await runJob({ now: new Date() });
    expect(browser.received).toEqual([expect.objectContaining({ contact })]);
  });
});
