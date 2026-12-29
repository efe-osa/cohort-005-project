import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { useFakePush } from "~/test/fake-push";
import { responseOf, routeArgs } from "~/test/routes";
import { runJob } from "~/lib/notifications/job.server";
import * as pushRoute from "./api.push";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

type Browser = ReturnType<ReturnType<typeof useFakePush>["newBrowser"]>;

const DAY_MS = 24 * 3_600_000;
const start = Date.now();
const onDay = (day: number) => vi.setSystemTime(start + day * DAY_MS);

let push: ReturnType<typeof useFakePush>;
let browser: Browser;
let learnerId: number;
let instructorId: number;

beforeEach(() => {
  const testDb = createTestDb();
  current.db = testDb;
  const base = seedBaseData(testDb);
  useFakeKnock();
  push = useFakePush();
  browser = push.newBrowser();
  learnerId = base.user.id;
  instructorId = base.instructor.id;
  vi.useFakeTimers({ toFake: ["Date"], now: start });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Posts to the push route, and keeps the cookie it gives back. */
async function post(
  form: Record<string, string>,
  { userId = learnerId, from = browser }: From = {}
) {
  const result: unknown = await pushRoute
    .action(
      await routeArgs({
        pattern: "/api/push",
        params: {},
        userId,
        form,
        cookie: from.cookie,
      })
    )
    .catch((thrown: unknown) => thrown);
  if (typeof result === "object" && result !== null && "init" in result) {
    const init = result.init as ResponseInit | null;
    const cookie = new Headers(init?.headers).get("Set-Cookie");
    if (cookie) from.cookie = cookie.split(";")[0];
  }
  return responseOf(Promise.resolve(result));
}

type From = { userId?: number | null; from?: Browser };

const answer = (answer: string, from?: From) =>
  post({ intent: "answer", answer }, from);

const turnOn = (from: From = {}) =>
  post({ intent: "turn-on", ...(from.from ?? browser).subscription }, from);

/** Whether the next page they open may offer push. */
async function isOffered(from?: From) {
  const { body } = await post({ intent: "visit" }, from);
  return (body as { mayOffer?: boolean }).mayOffer;
}

describe("offering push", () => {
  it("is fine for someone who was never asked", async () => {
    expect(await isOffered()).toBe(true);
  });

  it("stops for 30 days after “Not now”", async () => {
    expect(await answer("not-now")).toMatchObject({ status: 200 });
    expect(await isOffered()).toBe(false);
    onDay(29);
    expect(await isOffered()).toBe(false);
    onDay(30);
    expect(await isOffered()).toBe(true);
  });

  it("stops for good after the second “Not now”", async () => {
    await answer("not-now");
    onDay(31);
    await answer("not-now");
    onDay(31 + 40);
    expect(await isOffered()).toBe(false);
    // Visits keep the record, however long it has been.
    onDay(31 + 400);
    expect(await isOffered()).toBe(false);
  });

  it("stops for good after “Block”", async () => {
    await answer("blocked");
    onDay(100);
    expect(await isOffered()).toBe(false);
  });

  it("stops for good in a browser whose push service we don't know", async () => {
    await answer("unsupported");
    onDay(100);
    expect(await isOffered()).toBe(false);
  });

  it("stops for good after turning push off in Settings", async () => {
    await turnOn();
    await post({ intent: "turn-off" });
    onDay(100);
    expect(await isOffered()).toBe(false);
  });

  it("doesn't start again when a later prompt is closed", async () => {
    // They can still open the prompt from Settings after either.
    await answer("blocked");
    await answer("not-now");
    onDay(100);
    expect(await isOffered()).toBe(false);

    const other = { from: push.newBrowser() };
    await turnOn(other);
    await post({ intent: "turn-off" }, other);
    await answer("not-now", other);
    onDay(200);
    expect(await isOffered(other)).toBe(false);
  });

  it("depends on the person and the browser", async () => {
    await answer("not-now");
    expect(await isOffered({ userId: instructorId })).toBe(true);
    expect(await isOffered({ from: push.newBrowser() })).toBe(true);
    // And comes back with them.
    expect(await isOffered()).toBe(false);
  });

  it("starts afresh once they haven't been there for 12 months", async () => {
    await answer("blocked");
    onDay(366);
    await runJob({ now: new Date() });
    expect(await isOffered()).toBe(true);
  });

  it("never happens when nobody is signed in", async () => {
    expect(await isOffered({ userId: null })).toBe(false);
    expect(await answer("not-now", { userId: null })).toMatchObject({
      status: 401,
    });
  });

  it("isn't affected by a page that someone else opened", async () => {
    const stale = await post({
      intent: "answer",
      answer: "blocked",
      person: String(instructorId),
    });
    expect(stale).toMatchObject({ status: 409 });
    expect(await isOffered()).toBe(true);
  });

  it("takes no other answers", async () => {
    // Those have intents of their own.
    expect(await answer("on")).toMatchObject({ status: 400 });
  });
});

describe("“Not now” in a tab left open", () => {
  it("leaves push on if another tab turned it on", async () => {
    await turnOn();
    await answer("not-now");
    const { body } = await post({ intent: "visit" });
    expect(body).toMatchObject({
      endpoint: browser.subscription.endpoint,
      wanted: true,
    });
  });
});
