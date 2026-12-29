import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import { repairCommand } from "~/lib/notifications/repair.server";
import { startNotifications } from "~/lib/notifications/start.server";
import * as feedRoute from "./api.notifications";
import * as questionsRoute from "./instructor.questions";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;
let knock: ReturnType<typeof useFakeKnock>;
let lessonId: number;
/** When the first event of a test happens. */
let start: number;
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
  knock = useFakeKnock();
  // Expected log lines stay out of the test output.
  errors = vi.spyOn(console, "error").mockImplementation(() => {});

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
  start = Date.now();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function addLearner(name: string) {
  const learner = testDb
    .insert(schema.users)
    .values({
      name,
      email: `${name}@example.com`,
      role: schema.UserRole.Student,
    })
    .returning()
    .get();
  testDb
    .insert(schema.enrollments)
    .values({ userId: learner.id, courseId: base.course.id })
    .run();
  return learner;
}

/** The instructor replies to a Discussion the learner started. */
async function replyTo(learnerId: number) {
  const discussion = testDb
    .insert(schema.comments)
    .values({ lessonId, userId: learnerId, body: "How does this work?" })
    .returning()
    .get();
  const response = await responseOf(
    questionsRoute.action(
      await routeArgs({
        pattern: "/instructor/questions",
        params: {},
        userId: base.instructor.id,
        form: {
          intent: "reply",
          commentId: String(discussion.id),
          body: "Like so.",
        },
      })
    )
  );
  expect(response.status).toBeLessThan(400);
}

async function feedOf(userId: number) {
  const feed = await feedRoute.loader(
    await routeArgs({ pattern: "/api/notifications", params: {}, userId })
  );
  if (feed.status !== "ready") throw new Error(`The feed is ${feed.status}`);
  return feed.items;
}

/** Runs the job every minute, as often as it could matter. */
async function runEveryMinute(from: number, to: number) {
  for (let time = from; time <= to; time += MINUTE) {
    await runJob({ now: new Date(time) });
  }
}

describe("retrying", () => {
  it("delivers late, once, after an outage of most of a day", async () => {
    const ada = addLearner("Ada");
    await replyTo(ada.id);

    knock.state = "accepts-then-breaks";
    await runJob({ now: new Date(start + MINUTE) });
    knock.state = "down";
    await runEveryMinute(start + 2 * MINUTE, start + 23 * HOUR);
    knock.state = "up";
    await runEveryMinute(start + 23 * HOUR, start + 23.5 * HOUR);

    expect(await feedOf(ada.id)).toHaveLength(1);
    expect(knock.triggers).toHaveLength(2);
    expect(knock.triggers[1]).toEqual(knock.triggers[0]);
  });

  it("waits longer and longer between tries, but not for hours", async () => {
    await replyTo(addLearner("Ada").id);
    knock.state = "down";
    const triedAt: number[] = [];
    // Every second while the gaps still grow, as the server does. Fewer after
    // that, to keep the test quick.
    const step = (time: number) =>
      time <= start + 40 * MINUTE ? 1_000 : 5_000;
    for (
      let time = start + 1_000;
      time < start + 2 * HOUR;
      time += step(time)
    ) {
      errors.mockClear();
      await runJob({ now: new Date(time) });
      if (errors.mock.calls.length > 0) triedAt.push(time);
    }

    const gaps = triedAt.slice(1).map((time, i) => (time - triedAt[i]) / 1_000);
    expect(gaps.slice(0, 7)).toEqual([30, 30, 60, 120, 240, 480, 600]);
    expect(new Set(gaps.slice(7))).toEqual(new Set([600]));
  });

  it("gives up 24 hours after the first try, and never sends it again", async () => {
    const ada = addLearner("Ada");
    await replyTo(ada.id);
    // The 24 hours start at the first try, not when the event happened.
    const firstTry = start + 3 * DAY;
    knock.state = "down";
    await runEveryMinute(firstTry, firstTry + DAY);
    expect(errors).toHaveBeenLastCalledWith(
      expect.stringContaining("Gave up on new-reply")
    );

    knock.state = "up";
    await runJob({ now: new Date(firstTry + DAY + MINUTE) });
    await runJob({ now: new Date(firstTry + 30 * DAY) });

    expect(knock.triggers).toEqual([]);
    expect(await feedOf(ada.id)).toEqual([]);
  });

  it("doesn't retry past the 24 hours if the server was off meanwhile", async () => {
    await replyTo(addLearner("Ada").id);
    knock.state = "down";
    await runJob({ now: new Date(start + MINUTE) });

    knock.state = "up";
    await runJob({ now: new Date(start + 2 * DAY) });

    expect(knock.triggers).toEqual([]);
  });

  it("carries on after the server restarts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const ada = addLearner("Ada");
    await replyTo(ada.id);
    knock.state = "down";
    const stop = startNotifications();
    await vi.advanceTimersByTimeAsync(5_000);
    stop();

    knock.state = "up";
    vi.resetModules();
    const restarted = await import("~/lib/notifications/start.server");
    const stopAgain = restarted.startNotifications();
    await vi.advanceTimersByTimeAsync(MINUTE);
    stopAgain();

    expect(await feedOf(ada.id)).toHaveLength(1);
  });
});

describe("one failing event", () => {
  it("doesn't hold up the others while Knock is silent about it", async () => {
    const [ada, ben] = [addLearner("Ada"), addLearner("Ben")];
    await replyTo(ada.id);
    await replyTo(ben.id);
    knock.silentAbout = ada.knockId;

    const run = runJob({ now: new Date(start + MINUTE) });
    await vi.waitFor(async () => expect(await feedOf(ben.id)).toHaveLength(1));
    knock.hangUp();
    await run;

    expect(await feedOf(ada.id)).toEqual([]);
  });

  it("doesn't stop the job if Knock's answer never ends", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(20));
    const ada = addLearner("Ada");
    await replyTo(ada.id);
    knock.state = "stalls";
    await runJob({ now: new Date(start + MINUTE) });

    knock.state = "up";
    await runJob({ now: new Date(start + 2 * MINUTE) });

    expect(await feedOf(ada.id)).toHaveLength(1);
  });
});

/** Fails an event for Ada, and gives back her and the time it was given up. */
async function failAnEvent(state: typeof knock.state = "down") {
  const ada = addLearner("Ada");
  await replyTo(ada.id);
  knock.state = state;
  await runJob({ now: new Date(start + MINUTE) });
  knock.state = "down";
  const gaveUpAt = start + MINUTE + DAY;
  await runJob({ now: new Date(gaveUpAt) });
  knock.state = "up";
  knock.forgetKeys();
  return { ada, gaveUpAt };
}

/** The ids the command lists. */
async function listed(): Promise<string[]> {
  const { output } = await repairCommand(["list"]);
  return output.match(/[0-9a-f]{32}/g) ?? [];
}

describe("the repair command", () => {
  it("lists the events that failed, and no others", async () => {
    expect(await listed()).toEqual([]);
    await failAnEvent();
    await replyTo(addLearner("Ben").id);

    expect(await listed()).toHaveLength(1);
    const { ok, output } = await repairCommand(["list"]);
    expect(ok).toBe(true);
    expect(output).toContain("new-reply");
    expect(output).toContain(new Date(start).toISOString().slice(0, 10));
  });

  it("resends one that Knock never got, then forgets it", async () => {
    const { ada } = await failAnEvent();
    const [id] = await listed();

    expect(await repairCommand(["resend", id])).toMatchObject({ ok: true });

    expect(await feedOf(ada.id)).toMatchObject([{ id }]);
    expect(await listed()).toEqual([]);
    expect(await repairCommand(["resend", id])).toMatchObject({ ok: false });
    expect(await feedOf(ada.id)).toHaveLength(1);
  });

  it("doesn't resend one that Knock already has", async () => {
    const { ada } = await failAnEvent("accepts-then-breaks");
    const [id] = await listed();

    const { ok, output } = await repairCommand(["resend", id]);

    expect(ok).toBe(true);
    expect(output).toContain("already has");
    expect(await feedOf(ada.id)).toHaveLength(1);
    expect(await listed()).toEqual([]);
  });

  it("keeps the event if Knock can't be asked or doesn't accept it", async () => {
    const { ada } = await failAnEvent();
    const [id] = await listed();

    knock.state = "down";
    expect(await repairCommand(["resend", id])).toMatchObject({ ok: false });
    knock.state = "up";
    vi.stubEnv("KNOCK_API_KEY", undefined);
    expect(await repairCommand(["resend", id])).toMatchObject({ ok: false });
    vi.stubEnv("KNOCK_API_KEY", "sk_test_fake");

    expect(await listed()).toEqual([id]);
    expect(await repairCommand(["resend", id])).toMatchObject({ ok: true });
    expect(await feedOf(ada.id)).toHaveLength(1);
  });

  it("dismisses one without sending it", async () => {
    await failAnEvent();
    const [id] = await listed();

    expect(await repairCommand(["dismiss", id])).toMatchObject({ ok: true });

    expect(await listed()).toEqual([]);
    expect(knock.triggers).toEqual([]);
  });

  it("leaves an event alone while the job is still trying it", async () => {
    const ada = addLearner("Ada");
    await replyTo(ada.id);
    const { id } = testDb.select().from(schema.outboxEvents).all()[0];

    expect(await repairCommand(["resend", id])).toMatchObject({ ok: false });
    expect(await repairCommand(["dismiss", id])).toMatchObject({ ok: false });
    await runJob({ now: new Date(start + MINUTE) });

    expect(await feedOf(ada.id)).toHaveLength(1);
  });

  it.each([[[]], [["resend"]], [["dismiss"]], [["remove", "x"]]])(
    "explains itself when given %j",
    async (args) => {
      const { ok, output } = await repairCommand(args);

      expect(ok).toBe(false);
      expect(output).toContain("resend <id>");
    }
  );
});

describe("deleting old events", () => {
  // Accepted events show nowhere in Cadence, so this looks in the table.
  const saved = () => testDb.select().from(schema.outboxEvents).all().length;

  it("deletes accepted ones after 30 days", async () => {
    await replyTo(addLearner("Ada").id);
    const acceptedAt = start + 5 * DAY;
    await runJob({ now: new Date(acceptedAt) });

    await runJob({ now: new Date(acceptedAt + 30 * DAY - MINUTE) });
    expect(saved()).toBe(1);
    await runJob({ now: new Date(acceptedAt + 30 * DAY + MINUTE) });
    expect(saved()).toBe(0);
  });

  it("deletes failed ones after 90 days", async () => {
    const { gaveUpAt } = await failAnEvent();

    await runJob({ now: new Date(gaveUpAt + 88 * DAY) });
    expect(await listed()).toHaveLength(1);
    await runJob({ now: new Date(gaveUpAt + 90 * DAY) });
    expect(await listed()).toEqual([]);
  });

  it("never deletes one that hasn't been sent", async () => {
    const ada = addLearner("Ada");
    await replyTo(ada.id);

    await runJob({ now: new Date(start + 200 * DAY) });

    expect(await feedOf(ada.id)).toHaveLength(1);
  });
});
