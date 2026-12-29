import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { useFakePush } from "~/test/fake-push";
import { useFakeResend } from "~/test/fake-resend";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import { repairCommand } from "~/lib/notifications/repair.server";
import * as pushRoute from "./api.push";
import * as lessonRoute from "./courses.$slug.lessons.$lessonId";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type FakePush = ReturnType<typeof useFakePush>;
type Browser = ReturnType<FakePush["newBrowser"]>;

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let knock: ReturnType<typeof useFakeKnock>;
let push: FakePush;
let resend: ReturnType<typeof useFakeResend>;
let lessonId: number;
let learnerId: number;
let discussionId: number;
let start: number;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  knock = useFakeKnock();
  push = useFakePush();
  resend = useFakeResend();
  vi.stubEnv("DEV", false);
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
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
  start = Date.now();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Posts to the push route, and keeps the cookie it gives back. */
async function postPush(browser: Browser, form: Record<string, string>) {
  const result: unknown = await pushRoute.action(
    await routeArgs({
      pattern: "/api/push",
      params: {},
      userId: learnerId,
      form,
      cookie: browser.cookie,
    })
  );
  if (typeof result === "object" && result !== null && "init" in result) {
    const init = result.init as ResponseInit | null;
    const cookie = new Headers(init?.headers).get("Set-Cookie");
    if (cookie) browser.cookie = cookie.split(";")[0];
  }
  return responseOf(Promise.resolve(result));
}

const turnOn = (browser: Browser) =>
  postPush(browser, { intent: "turn-on", ...browser.subscription });

/** A browser where the Learner has push on. */
async function learnersBrowser(
  service?: Parameters<FakePush["newBrowser"]>[0]
) {
  const browser = push.newBrowser(service);
  await turnOn(browser);
  return browser;
}

/** What the browser is told about push on the Learner's next page. */
async function setup(browser: Browser) {
  return pushRoute.loader(
    await routeArgs({
      pattern: "/api/push",
      params: {},
      userId: learnerId,
      cookie: browser.cookie,
    })
  );
}

/** Subscribes the same browser again, as its next page does. */
async function subscribeAgain(browser: Browser) {
  const again = push.newBrowser(browser.service);
  again.cookie = browser.cookie;
  await turnOn(again);
  return again;
}

/** The instructor replies to the Learner's Discussion. */
async function reply(at = start) {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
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
  vi.useRealTimers();
}

const runAt = (time: number) => runJob({ now: new Date(time) });

/** Runs the job every so often, and at the end. */
async function runBetween(from: number, to: number, step = MINUTE) {
  for (let time = from; time < to; time += step) await runAt(time);
  await runAt(to);
}

const logged = () =>
  [console.info, console.warn, console.error]
    .flatMap((method) => vi.mocked(method).mock.calls)
    .flat()
    .map(String)
    .join("\n");

const subjects = () => resend.emails.map(({ subject }) => subject);

describe("a push that a service doesn't take", () => {
  it("arrives once the service is back, once", async () => {
    const browser = await learnersBrowser();
    await reply();
    push.state = "down";
    await runBetween(start, start + 20 * MINUTE);
    expect(browser.received).toEqual([]);

    push.state = "up";
    await runBetween(start + 21 * MINUTE, start + 60 * MINUTE);
    expect(browser.received).toHaveLength(1);
  });

  it("is tried again after longer and longer gaps, for 24 hours", async () => {
    await learnersBrowser();
    await reply();
    push.state = "down";

    const tries: number[] = [];
    let at = start;
    while (at < start + 25 * HOUR) {
      const before = push.requests.length;
      await runAt(at);
      if (push.requests.length > before) tries.push(at - start);
      at += at < start + 30 * MINUTE ? 30 * SECOND : 15 * MINUTE;
    }

    expect(tries.slice(0, 8).map((at) => at / MINUTE)).toEqual([
      0, 0.5, 1, 2, 4, 8, 16, 26,
    ]);
    expect(tries.at(-1)).toBeGreaterThan(23.5 * HOUR);
    expect(tries.at(-1)).toBeLessThan(24 * HOUR);

    // Nothing is sent once it was given up on.
    push.state = "up";
    push.requests.length = 0;
    await runBetween(start + 25 * HOUR, start + 26 * HOUR, 10 * MINUTE);
    expect(push.requests).toEqual([]);
  });

  it.each([
    ["seconds", () => "7200"],
    ["a date", () => new Date(start + 2 * HOUR).toUTCString()],
  ])("waits as long as the service asks, in %s", async (_, retryAfter) => {
    await learnersBrowser();
    await reply();
    push.answers.google = {
      status: 429,
      headers: { "Retry-After": retryAfter() },
    };
    await runBetween(start, start + 2 * HOUR - MINUTE);
    expect(push.requests).toHaveLength(1);

    await runAt(start + 2 * HOUR);
    expect(push.requests).toHaveLength(2);
  });

  it("isn't tried sooner because the service asks for a short wait", async () => {
    await learnersBrowser();
    await reply();
    push.answers.google = { status: 503, headers: { "Retry-After": "1" } };
    await runBetween(start, start + 29 * SECOND, SECOND);
    expect(push.requests).toHaveLength(1);
  });

  it("is sent again only to the browsers that didn't get it", async () => {
    const laptop = await learnersBrowser("google");
    const phone = await learnersBrowser("mozilla");
    await reply();
    push.answers.google = { status: 500 };
    await runBetween(start, start + 10 * MINUTE);
    expect(phone.received).toHaveLength(1);

    push.answers = {};
    await runBetween(start + 11 * MINUTE, start + 30 * MINUTE);
    expect(laptop.received).toHaveLength(1);
    expect(phone.received).toHaveLength(1);
  });

  it("isn't sent once it's 3 days old, and until then says how long is left", async () => {
    const early = await learnersBrowser("google");
    const late = await learnersBrowser("mozilla");
    await reply();
    push.state = "down";
    const almostStale = start + 3 * DAY - 10 * MINUTE;
    // Knock was only just reached.
    await runAt(almostStale);

    push.state = "up";
    push.answers.mozilla = { status: 503 };
    await runAt(almostStale + 5 * MINUTE);
    expect(early.received).toEqual([expect.objectContaining({ ttl: 5 * 60 })]);

    push.answers = {};
    await runBetween(almostStale + 10 * MINUTE, almostStale + HOUR);
    expect(late.received).toEqual([]);
  });

  it("skips a browser the person has since left", async () => {
    const left = await learnersBrowser();
    const kept = await learnersBrowser();
    await reply();
    push.state = "down";
    await runAt(start);
    await postPush(left, { intent: "turn-off" });

    push.state = "up";
    await runAt(start + MINUTE);
    expect(left.received).toEqual([]);
    expect(kept.received).toHaveLength(1);
  });
});

describe("the push of an event the developer resends", () => {
  /** Has Knock miss a reply for a day, and gives back the id of its event. */
  async function giveUp(state: typeof knock.state) {
    await reply();
    knock.state = state;
    await runAt(start);
    knock.state = "down";
    await runAt(start + DAY);
    knock.state = "up";
    knock.forgetKeys();
    const [id] =
      (await repairCommand(["list"])).output.match(/[0-9a-f]{32}/) ?? [];
    if (!id) throw new Error("No event failed.");
    return id;
  }
  const resendAt = (id: string, time: number) =>
    repairCommand(["resend", id], { now: new Date(time) });

  it.each([
    ["Knock never got it", "down"],
    ["Knock had it all along", "accepts-then-breaks"],
  ] as const)("arrives once, if %s", async (_, state) => {
    const browser = await learnersBrowser();
    const id = await giveUp(state);
    expect(browser.received).toEqual([]);

    const at = start + 30 * HOUR;
    expect(await resendAt(id, at)).toMatchObject({ ok: true });
    expect(await resendAt(id, at)).toMatchObject({ ok: false });
    await runBetween(at, at + 2 * HOUR, 5 * MINUTE);

    expect(browser.received).toEqual([
      expect.objectContaining({ event: id, ttl: (72 - 30) * 3_600 }),
    ]);
    expect(push.requests).toHaveLength(1);
  });

  it("isn't sent if it's too old by then", async () => {
    await learnersBrowser();
    const id = await giveUp("down");
    const at = start + 73 * HOUR;
    expect(await resendAt(id, at)).toMatchObject({ ok: true });
    await runBetween(at, at + HOUR, 5 * MINUTE);
    expect(push.requests).toEqual([]);
  });

  it("isn't sent if Knock still doesn't take the event", async () => {
    await learnersBrowser();
    const id = await giveUp("down");
    knock.state = "down";
    const at = start + 30 * HOUR;
    expect(await resendAt(id, at)).toMatchObject({ ok: false });
    await runAt(at);
    expect(push.requests).toEqual([]);
  });
});

describe("a browser the service has forgotten", () => {
  it.each([404, 410])("is forgotten here too after a %s", async (status) => {
    const gone = await learnersBrowser("google");
    const working = await learnersBrowser("apple");
    await reply();
    push.answers.google = { status };
    await runAt(start);

    // It's told to subscribe again without asking.
    expect(await setup(gone)).toMatchObject({ endpoint: null, wanted: true });
    expect(await setup(working)).not.toMatchObject({ endpoint: null });

    push.requests.length = 0;
    await reply(start + MINUTE);
    await runBetween(start + MINUTE, start + HOUR, 5 * MINUTE);
    expect(push.requests).toEqual(["web.push.apple.com"]);
    expect(resend.emails).toEqual([]);

    push.answers = {};
    const again = await subscribeAgain(gone);
    await reply(start + 2 * HOUR);
    await runAt(start + 2 * HOUR);
    expect(again.received).toHaveLength(1);
  });

  it("doesn't come back if the person had turned push off", async () => {
    const browser = await learnersBrowser();
    await reply();
    push.answers.google = { status: 410 };
    await runAt(start);
    await postPush(browser, { intent: "turn-off" });
    expect(await setup(browser)).toMatchObject({ wanted: false });
  });
});

describe("our keys changing", () => {
  it("has each browser subscribe again on the person's next page", async () => {
    const browser = await learnersBrowser();
    const oldKey = process.env.VAPID_PUBLIC_KEY;
    push.changeKeys();

    const told = await setup(browser);
    expect(told).toMatchObject({ endpoint: null, wanted: true });
    expect(told).not.toMatchObject({ publicKey: oldKey });

    const again = await subscribeAgain(browser);
    expect(await setup(again)).toMatchObject({
      endpoint: again.subscription.endpoint,
    });
    await reply();
    await runAt(start);
    expect(again.received).toHaveLength(1);
  });

  it("drops the pushes waiting for browsers with the old key", async () => {
    await learnersBrowser();
    await reply();
    push.state = "down";
    await runAt(start);

    push.changeKeys();
    push.state = "up";
    push.requests.length = 0;
    await runBetween(start + MINUTE, start + HOUR);
    expect(push.requests).toEqual([]);
    expect(resend.emails).toEqual([]);
  });
});

const BROKEN = "[Cadence] No push has got through for an hour";

describe("every push failing", () => {
  it("is emailed to the developer once, after an hour", async () => {
    const browser = await learnersBrowser();
    await reply();
    push.state = "down";
    await runBetween(start, start + 59 * MINUTE);
    expect(resend.emails).toEqual([]);

    await runBetween(start + 60 * MINUTE, start + 62 * MINUTE);
    expect(resend.emails).toMatchObject([
      { subject: BROKEN, text: expect.stringContaining("503") },
    ]);

    await reply(start + 2 * HOUR);
    await runBetween(start + 2 * HOUR, start + 30 * HOUR, 10 * MINUTE);
    expect(resend.emails).toHaveLength(1);

    // An address is a secret, and a name is personal.
    for (const text of [logged(), resend.emails[0].text]) {
      expect(text).toContain("fcm.googleapis.com");
      expect(text).not.toContain(browser.subscription.endpoint);
      expect(text).not.toContain("Test Instructor");
    }
  });

  it("is emailed too if our own key is why, and they arrive once it's mended", async () => {
    const browser = await learnersBrowser();
    const key = process.env.VAPID_PRIVATE_KEY;
    vi.stubEnv("VAPID_PRIVATE_KEY", key?.slice(0, -3));
    await reply();
    await runBetween(start, start + 62 * MINUTE);
    expect(push.requests).toEqual([]);
    expect(subjects()).toEqual([BROKEN]);

    vi.stubEnv("VAPID_PRIVATE_KEY", key);
    await runBetween(start + 63 * MINUTE, start + 80 * MINUTE);
    expect(browser.received).toHaveLength(1);
  });

  it("isn't mentioned if it ends within the hour", async () => {
    await learnersBrowser();
    await reply();
    push.state = "down";
    await runBetween(start, start + 40 * MINUTE);
    push.state = "up";
    await runBetween(start + 41 * MINUTE, start + 3 * HOUR, 5 * MINUTE);
    expect(resend.emails).toEqual([]);
  });

  it("is emailed again if it comes back after a push got through", async () => {
    await learnersBrowser();
    await reply();
    push.state = "down";
    await runBetween(start, start + 2 * HOUR, 5 * MINUTE);
    push.state = "up";
    await runBetween(start + 2 * HOUR, start + 3 * HOUR, 5 * MINUTE);
    push.state = "down";
    await reply(start + 3 * HOUR);
    await runBetween(start + 3 * HOUR, start + 5 * HOUR, 5 * MINUTE);
    expect(subjects()).toEqual([BROKEN, BROKEN]);
  });

  it("isn't when only one service is down", async () => {
    await learnersBrowser("google");
    await learnersBrowser("mozilla");
    push.answers.google = { status: 503 };
    for (let at = start; at < start + 3 * HOUR; at += 30 * MINUTE) {
      await reply(at);
      await runBetween(at, at + 25 * MINUTE, 5 * MINUTE);
    }
    expect(resend.emails).toEqual([]);
  });

  it("is one outage while a service stays down, even if another works", async () => {
    await learnersBrowser("google");
    const mozilla = push.newBrowser("mozilla");
    push.answers.google = { status: 503 };
    await reply();
    await runBetween(start, start + 2 * HOUR, 5 * MINUTE);
    expect(subjects()).toEqual([BROKEN]);

    await turnOn(mozilla);
    await reply(start + 2 * HOUR);
    await runBetween(start + 2 * HOUR, start + 6 * HOUR, 5 * MINUTE);
    expect(mozilla.received).toHaveLength(1);
    expect(subjects()).toEqual([BROKEN]);
  });
});

describe("a service rejecting our key or our push", () => {
  const REJECTED = "[Cadence] fcm.googleapis.com is rejecting our pushes";

  it.each([400, 401, 403, 413])(
    "is emailed to the developer at once after a %s",
    async (status) => {
      const browser = await learnersBrowser();
      await reply();
      push.answers.google = { status };
      await runAt(start);
      await runAt(start + SECOND);

      expect(resend.emails).toMatchObject([
        { subject: REJECTED, text: expect.stringContaining(String(status)) },
      ]);
      expect(resend.emails[0].text).not.toContain(
        browser.subscription.endpoint
      );

      // The same push would be rejected again.
      await runBetween(start + MINUTE, start + 2 * HOUR, 5 * MINUTE);
      expect(push.requests).toHaveLength(1);
      expect(resend.emails).toHaveLength(1);
    }
  );

  it("isn't mentioned if it took the same push for another browser", async () => {
    const odd = await learnersBrowser();
    const working = await learnersBrowser();
    odd.rejected = true;
    await reply();
    await runBetween(start, start + 5 * MINUTE);
    expect(working.received).toHaveLength(1);
    expect(resend.emails).toEqual([]);
  });

  it("is mentioned once until that service takes a push again", async () => {
    await learnersBrowser("google");
    await learnersBrowser("mozilla");
    push.answers.google = { status: 403 };
    for (let at = start; at < start + 3 * HOUR; at += HOUR) {
      await reply(at);
      await runBetween(at, at + 5 * MINUTE);
    }
    expect(subjects()).toEqual([REJECTED]);

    push.answers = {};
    await reply(start + 3 * HOUR);
    await runBetween(start + 3 * HOUR, start + 3 * HOUR + 5 * MINUTE);
    push.answers.google = { status: 403 };
    await reply(start + 4 * HOUR);
    await runBetween(start + 4 * HOUR, start + 4 * HOUR + 5 * MINUTE);
    expect(subjects()).toEqual([REJECTED, REJECTED]);
  });
});
