import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { useFakeKnock } from "~/test/fake-knock";
import { useFakeResend } from "~/test/fake-resend";
import { responseOf, routeArgs } from "~/test/routes";
import * as schema from "~/db/schema";
import { runJob } from "~/lib/notifications/job.server";
import { repairCommand } from "~/lib/notifications/repair.server";
import * as reviewRoute from "./admin.refunds";
import * as purchaseRoute from "./courses.$slug.purchase";
import * as refundRoute from "./courses.$slug.refund";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const slug = "test-course";
const REASON = "Not what I expected.";
const DECLINE_REASON = "You used most of it.";

let testDb: ReturnType<typeof createTestDb>;
let knock: ReturnType<typeof useFakeKnock>;
let resend: ReturnType<typeof useFakeResend>;
let adminId: number;
let start: number;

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
  seedBaseData(testDb);
  testDb.update(schema.courses).set({ price: 4900 }).run();
  adminId = addUser("Ada", schema.UserRole.Admin);
  knock = useFakeKnock();
  resend = useFakeResend();
  vi.stubEnv("DEV", false);
  vi.stubEnv("REFUND_EMAIL_ADDRESSES", "everyone");
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
  start = Date.now();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const logged = () =>
  [console.log, console.info, console.warn, console.error]
    .flatMap((method) => vi.mocked(method).mock.calls)
    .flat()
    .map(String)
    .join("\n");

const subjects = () => resend.emails.map(({ subject }) => subject);

/** Someone new buys the course and asks for the money back. */
async function requestRefund(name: string) {
  const userId = addUser(name);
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
  const purchase = testDb
    .select()
    .from(schema.purchases)
    .where(eq(schema.purchases.userId, userId))
    .get();
  await responseOf(
    refundRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/refund",
        params: { slug },
        userId,
        form: { reason: REASON, purchaseId: String(purchase?.id) },
      })
    )
  );
  const request = [...(await review()).open].find((r) => r.buyerId === userId);
  if (!request) throw new Error("No Refund Request was made.");
  return request.id;
}

/** What the refund review screen is given. */
async function review() {
  return reviewRoute.loader(
    await routeArgs({ pattern: "/admin/refunds", params: {}, userId: adminId })
  );
}

const runAt = (time: number) => runJob({ now: new Date(time) });

/** Runs the job every minute, or less often over days, to save time. */
async function runBetween(from: number, to: number) {
  const step = to - from >= 5 * HOUR ? 10 * MINUTE : MINUTE;
  for (let time = from; time < to; time += step) await runAt(time);
  await runAt(to);
}

describe("an outage", () => {
  it("is emailed to the developer once, after an hour", async () => {
    knock.state = "down";
    await requestRefund("Ben");
    await runBetween(start + MINUTE, start + 60 * MINUTE);
    expect(resend.emails).toEqual([]);

    await runAt(start + 61 * MINUTE);
    expect(resend.emails).toEqual([
      {
        from: "Cadence <onboarding@resend.dev>",
        to: "developer@example.org",
        subject: "[Cadence] Notifications have been stuck for an hour",
        text: expect.stringContaining("503 service_unavailable"),
      },
    ]);
    expect(logged()).toContain("Notifications have been stuck for an hour");

    await requestRefund("Cat");
    await runBetween(start + 62 * MINUTE, start + 5 * HOUR);
    expect(resend.emails).toHaveLength(1);
  });

  it("isn't mentioned if it ends within the hour", async () => {
    knock.state = "down";
    await requestRefund("Ben");
    await runBetween(start + MINUTE, start + 40 * MINUTE);
    knock.state = "up";
    await runBetween(start + 41 * MINUTE, start + 3 * HOUR);

    expect(resend.emails).toEqual([]);
  });

  it("is emailed again if it comes back after Knock worked", async () => {
    knock.state = "down";
    await requestRefund("Ben");
    await runBetween(start + MINUTE, start + 2 * HOUR);
    knock.state = "up";
    await runBetween(start + 2 * HOUR, start + 3 * HOUR);
    knock.state = "down";
    await requestRefund("Cat");
    await runBetween(start + 3 * HOUR, start + 5 * HOUR);

    expect(resend.emails).toHaveLength(2);
  });

  it("is only logged outside production", async () => {
    vi.stubEnv("DEV", true);
    knock.state = "down";
    await requestRefund("Ben");
    await runBetween(start + MINUTE, start + 2 * HOUR);

    expect(logged()).toContain("Notifications have been stuck for an hour");
    expect(resend.requests).toBe(0);
  });
});

describe("an alert Resend doesn't take", () => {
  beforeEach(async () => {
    knock.state = "down";
    await requestRefund("Ben");
    await runAt(start + MINUTE);
  });

  it.each(["down", "refuses", "accepts-then-breaks"] as const)(
    "is sent later, once, if Resend %s",
    async (state) => {
      resend.state = state;
      await runBetween(start + HOUR, start + 2 * HOUR);
      // Not at every run.
      expect(resend.requests).toBeGreaterThan(1);
      expect(resend.requests).toBeLessThan(12);

      resend.state = "up";
      await runBetween(start + 2 * HOUR, start + 3 * HOUR);
      expect(resend.emails).toHaveLength(1);
      // Resend's own messages can hold an address.
      expect(logged()).not.toContain("@");
    }
  );
});

describe("an event Knock refuses outright", () => {
  const REFUND = "new-refund-request";

  it("is emailed to the developer at once, and still retried", async () => {
    knock.refuses = REFUND;
    await requestRefund("Ben");
    await runAt(start + MINUTE);

    expect(resend.emails).toMatchObject([
      {
        subject: "[Cadence] Knock is refusing new-refund-request",
        text: expect.stringContaining("422 invalid_params"),
      },
    ]);

    knock.refuses = null;
    await runAt(start + 2 * MINUTE);
    expect(knock.triggers.filter((t) => t.workflow === REFUND)).toHaveLength(2);
    // Nor is it called stuck later: that would be a second alert about it.
    await runBetween(start + 3 * MINUTE, start + 2 * HOUR);
    expect(resend.emails).toHaveLength(1);
  });

  it("is mentioned once, however many follow and whatever else goes wrong", async () => {
    knock.refuses = REFUND;
    await requestRefund("Ben");
    await runAt(start + MINUTE);
    await requestRefund("Cat");
    await runBetween(start + 2 * MINUTE, start + 30 * MINUTE);
    knock.state = "down";
    await runBetween(start + 31 * MINUTE, start + 50 * MINUTE);
    knock.state = "up";
    await runBetween(start + 51 * MINUTE, start + 5 * HOUR);

    expect(resend.emails).toHaveLength(1);
  });

  it("is one alert for every type if our key is what's refused", async () => {
    vi.stubEnv("KNOCK_API_KEY", "sk_wrong");
    await requestRefund("Ben");
    await runAt(start + MINUTE);

    expect(subjects()).toEqual(["[Cadence] Knock is refusing everything"]);
    expect(resend.emails[0].text).toContain("401 api_key_invalid");
  });

  it("doesn't hide an outage that starts meanwhile", async () => {
    knock.refuses = REFUND;
    await requestRefund("Ben");
    await runAt(start + MINUTE);
    knock.state = "down";
    await requestRefund("Cat");
    await runBetween(start + 2 * MINUTE, start + 2 * HOUR);

    expect(subjects()).toEqual([
      "[Cadence] Knock is refusing new-refund-request",
      "[Cadence] Notifications have been stuck for an hour",
    ]);
  });

  it("isn't one that Knock only asks to wait for", async () => {
    knock.rateLimits = true;
    await requestRefund("Ben");
    await runAt(start + MINUTE);

    expect(resend.emails).toEqual([]);
  });
});

/** The ids `npm run notifications list` shows, with their types. */
async function failedEvents() {
  const { output } = await repairCommand(["list"]);
  return [...output.matchAll(/^([0-9a-f]{32})\s+\S+\s+(\S+)/gm)].map(
    ([, id, type]) => ({ id, type })
  );
}

describe("events that were given up on", () => {
  it("are listed in one more email, once the last of them is", async () => {
    knock.state = "down";
    await requestRefund("Ben");
    await runBetween(start + MINUTE, start + 3 * HOUR);
    await requestRefund("Cat");
    // Ben's are given up on after 24 hours, and Cat's 3 hours later.
    await runBetween(start + 3 * HOUR, start + 26 * HOUR);
    expect(resend.emails).toHaveLength(1);

    await runBetween(start + 26 * HOUR, start + 40 * HOUR);
    expect(resend.emails).toHaveLength(2);
    expect(resend.emails[1].subject).toBe(
      "[Cadence] 4 events were given up on"
    );
    const failed = await failedEvents();
    expect(failed).toHaveLength(4);
    for (const { id, type } of failed) {
      expect(resend.emails[1].text).toContain(id);
      expect(resend.emails[1].text).toContain(type);
    }
    expect(resend.emails[1].text).toContain("npm run notifications");
  });

  it("aren't kept back for more than a day while the outage goes on", async () => {
    knock.state = "down";
    for (let hour = 0; hour < 60; hour += 6) {
      await requestRefund(`Buyer${hour}`);
      await runBetween(start + hour * HOUR + MINUTE, start + (hour + 6) * HOUR);
    }

    expect(subjects()).toEqual([
      "[Cadence] Notifications have been stuck for an hour",
      expect.stringMatching(/given up on$/),
    ]);
  });
});

describe("a refund email that doesn't arrive", () => {
  const undelivered = async () => {
    const { open, decided } = await review();
    return [...open, ...decided]
      .filter((request) => request.undeliveredEmails.length > 0)
      .map(({ id }) => id);
  };

  it.each(["undelivered", "bounced"] as const)(
    "shows on the review screen and is emailed to the developer if %s",
    async (status) => {
      const ben = await requestRefund("Ben");
      const cat = await requestRefund("Cat");
      await runAt(start + MINUTE);
      await runBetween(start + 2 * MINUTE, start + 30 * MINUTE);
      expect(await undelivered()).toEqual([]);

      knock.setEmailStatus("delivered", cat);
      // Hours later: a mail server can take its time.
      await runBetween(start + 30 * MINUTE, start + 5 * HOUR);
      knock.setEmailStatus(status, ben);
      await runBetween(start + 5 * HOUR, start + 6 * HOUR);

      expect(await undelivered()).toEqual([ben]);
      expect(resend.emails).toMatchObject([
        {
          subject: "[Cadence] 1 refund email wasn't delivered",
          text: expect.stringContaining(`Refund Request ${ben}`),
        },
      ]);
    }
  );

  it("isn't one that Knock is still trying to deliver", async () => {
    await requestRefund("Ben");
    await runAt(start + MINUTE);
    knock.setEmailStatus("delivery_attempted");
    await runBetween(start + 2 * MINUTE, start + HOUR);

    expect(await undelivered()).toEqual([]);
    expect(resend.emails).toEqual([]);
  });

  it("is emailed about at most once a day if none arrive", async () => {
    const ids: number[] = [];
    for (let hour = 0; hour < 5; hour += 1) {
      ids.push(await requestRefund(`Buyer${hour}`));
      await runAt(start + hour * HOUR + MINUTE);
      knock.setEmailStatus("undelivered");
      await runBetween(
        start + hour * HOUR + 2 * MINUTE,
        start + (hour + 1) * HOUR
      );
    }
    expect(await undelivered()).toEqual(ids);
    expect(resend.emails).toHaveLength(1);

    await runBetween(start + 5 * HOUR, start + 26 * HOUR);
    expect(resend.emails).toHaveLength(2);
    expect(resend.emails[1].text).toContain(`Refund Request ${ids[4]}`);
  });

  it("is found among those of others who share the Knock environment", async () => {
    const ben = await requestRefund("Ben");
    await runAt(start + MINUTE);
    for (let i = 0; i < 60; i += 1) {
      knock.deliver(
        "cadence_someone",
        "refund-email",
        { event_id: `theirs-${i}`, refund_request_id: ben + 1 },
        "email"
      );
    }
    const cat = await requestRefund("Cat");
    expect(cat).toBe(ben + 1);
    knock.setEmailStatus("bounced");
    await runBetween(start + 2 * MINUTE, start + 3 * MINUTE);
    await runAt(start + HOUR);

    expect(await undelivered()).toEqual([ben]);
  });

  it("isn't one that was held back", async () => {
    vi.stubEnv("REFUND_EMAIL_ADDRESSES", undefined);
    await requestRefund("Ben");
    await runBetween(start + MINUTE, start + 2 * HOUR);

    expect(await undelivered()).toEqual([]);
    expect(resend.emails).toEqual([]);
  });

  it("can be one Knock never took, until it's sent again", async () => {
    const ben = await requestRefund("Ben");
    knock.state = "down";
    await runAt(start + MINUTE);
    expect(await undelivered()).toEqual([]);
    await runAt(start + 25 * HOUR);
    expect(await undelivered()).toEqual([ben]);

    knock.state = "up";
    const now = new Date(start + 26 * HOUR);
    for (const { id, type } of await failedEvents()) {
      if (type.endsWith("-email")) await repairCommand(["resend", id], { now });
    }
    await runJob({ now });

    expect(await undelivered()).toEqual([]);
  });

  it("is still found if Knock turns out to have had it all along", async () => {
    const ben = await requestRefund("Ben");
    knock.state = "accepts-then-breaks";
    await runAt(start + MINUTE);
    knock.state = "down";
    await runAt(start + 25 * HOUR);
    knock.state = "up";
    knock.setEmailStatus("bounced");
    const now = new Date(start + 26 * HOUR);
    for (const { id } of await failedEvents()) {
      await repairCommand(["resend", id], { now });
    }
    expect(await undelivered()).toEqual([]);
    await runBetween(start + 26 * HOUR, start + 27 * HOUR);

    expect(await undelivered()).toEqual([ben]);
  });

  it("doesn't stop the job if Knock can't be asked", async () => {
    const ben = await requestRefund("Ben");
    await runAt(start + MINUTE);
    knock.setEmailStatus("bounced");
    knock.state = "down";
    await runBetween(start + 2 * MINUTE, start + 30 * MINUTE);
    knock.state = "up";
    await runBetween(start + 31 * MINUTE, start + HOUR);

    expect(await undelivered()).toEqual([ben]);
  });
});

it("keeps names, addresses, amounts and reasons out of alerts and logs", async () => {
  const ben = await requestRefund("Ben");
  await runAt(start + MINUTE);
  knock.setEmailStatus("bounced");
  knock.refuses = "refund-email";
  await responseOf(
    reviewRoute.action(
      await routeArgs({
        pattern: "/admin/refunds",
        params: {},
        userId: adminId,
        form: {
          intent: "decline",
          requestId: String(ben),
          declineReason: DECLINE_REASON,
        },
      })
    )
  );
  await runBetween(start + 2 * MINUTE, start + HOUR);
  knock.state = "down";
  await requestRefund("Cat");
  await runBetween(start + HOUR, start + 27 * HOUR);

  expect(subjects()).toEqual([
    "[Cadence] Knock is refusing refund-email",
    "[Cadence] 1 refund email wasn't delivered",
    "[Cadence] Notifications have been stuck for an hour",
    expect.stringMatching(/given up on$/),
  ]);
  const written = logged() + resend.emails.map(({ text }) => text).join();
  for (const detail of [
    "Ben",
    "Cat",
    "Ada",
    "@",
    "$",
    "Test Course",
    REASON,
    DECLINE_REASON,
  ]) {
    expect(written).not.toContain(detail);
  }
});
