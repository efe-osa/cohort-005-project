import { and, eq, lt, ne, notExists, or, gte, sql } from "drizzle-orm";
import { createCookie, data } from "react-router";
import { z } from "zod";
import { db } from "~/db";
import { PushAnswer, pushBrowsers, pushSubscriptions } from "~/db/schema";
import { REFUSED_ADDRESS, type PushSetup, type Refusal } from "./push";
import type { Transaction } from "./outbox.server";
import { prepareOnce } from "./prepared.server";
import { isPushAddress, pushKeys } from "./push-services.server";

// Who has push on in which browser, and who wants it back when they return.

/** Holds the random id we know a browser by, whoever is signed in. */
const browserCookie = createCookie("cadence_browser", {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  maxAge: 365 * 24 * 60 * 60,
});

async function browserIdOf(request: Request) {
  const id: unknown = await browserCookie.parse(request.headers.get("Cookie"));
  const parsed = z.string().uuid().safeParse(id);
  return parsed.success ? parsed.data : null;
}

/** The user id must come from the session, never from the request. */
export async function readPushSetup(
  request: Request,
  userId: number | null
): Promise<PushSetup> {
  const keys = pushKeys();
  if (!keys) return { status: "not-set-up" };

  if (userId === null) {
    return {
      status: "ready",
      publicKey: keys.publicKey,
      endpoint: null,
      wanted: false,
      mayOffer: false,
    };
  }

  const browserId = await browserIdOf(request);
  const subscription =
    browserId === null
      ? undefined
      : db
          .select({ endpoint: pushSubscriptions.endpoint })
          .from(pushSubscriptions)
          .where(
            and(
              eq(pushSubscriptions.browserId, browserId),
              eq(pushSubscriptions.userId, userId),
              eq(pushSubscriptions.vapidPublicKey, keys.publicKey)
            )
          )
          .get();
  const record = browserId === null ? undefined : findRecord(browserId, userId);
  return {
    status: "ready",
    publicKey: keys.publicKey,
    endpoint: subscription?.endpoint ?? null,
    wanted: record?.answer === PushAnswer.On,
    mayOffer: record === undefined || mayOfferAgain(record),
  };
}

const DAY_MS = 24 * 60 * 60_000;

/** After "Not now" we offer push once more, 30 days later. */
function mayOfferAgain(record: typeof pushBrowsers.$inferSelect) {
  const { answer, notNowCount, lastNotNowAt } = record;
  if (answer !== PushAnswer.On && answer !== PushAnswer.NotNow) return false;
  if (lastNotNowAt === null) return true;
  return (
    notNowCount < 2 && Date.now() - Date.parse(lastNotNowAt) >= 30 * DAY_MS
  );
}

function findRecord(browserId: string, userId: number) {
  return db
    .select()
    .from(pushBrowsers)
    .where(
      and(
        eq(pushBrowsers.browserId, browserId),
        eq(pushBrowsers.userId, userId)
      )
    )
    .get();
}

function saveAnswer(
  tx: Transaction,
  browserId: string,
  userId: number,
  answer: PushAnswer
) {
  const values = { answer, lastVisitAt: new Date().toISOString() };
  tx.insert(pushBrowsers)
    .values({ browserId, userId, ...values })
    .onConflictDoUpdate({
      target: [pushBrowsers.browserId, pushBrowsers.userId],
      set: values,
    })
    .run();
}

/**
 * What every page does once it has loaded, whoever is signed in. It stops the
 * push of anyone who was here before without signing out. Gives back the
 * `Set-Cookie` header too, which keeps a browser we know for another year.
 */
export async function visitBrowser(request: Request, userId: number | null) {
  await stopPushOfOthers(request, userId);

  const browserId = await browserIdOf(request);
  if (browserId !== null && userId !== null) {
    db.update(pushBrowsers)
      .set({ lastVisitAt: new Date().toISOString() })
      .where(
        and(
          eq(pushBrowsers.browserId, browserId),
          eq(pushBrowsers.userId, userId)
        )
      )
      .run();
  }
  return {
    setup: await readPushSetup(request, userId),
    cookie:
      browserId === null ? null : await browserCookie.serialize(browserId),
  };
}

/**
 * Stops push in this browser for everyone but the person now signed in, or for
 * everyone if that's nobody. Call it wherever that changes. Their other
 * browsers keep it, and it comes back here when they do.
 */
export async function stopPushOfOthers(
  request: Request,
  userId: number | null
) {
  const browserId = await browserIdOf(request);
  if (browserId === null) return;
  db.delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.browserId, browserId),
        userId === null ? undefined : ne(pushSubscriptions.userId, userId)
      )
    )
    .run();
}

const unvisitedSubscriptionsDeletion = prepareOnce(() => {
  const recentVisit = db
    .select({ id: pushBrowsers.browserId })
    .from(pushBrowsers)
    .where(
      and(
        eq(pushBrowsers.browserId, pushSubscriptions.browserId),
        eq(pushBrowsers.userId, pushSubscriptions.userId),
        gte(pushBrowsers.lastVisitAt, sql.placeholder("since"))
      )
    );
  return db.delete(pushSubscriptions).where(notExists(recentVisit)).prepare();
});

const unvisitedBrowsersDeletion = prepareOnce(() =>
  db
    .delete(pushBrowsers)
    .where(lt(pushBrowsers.lastVisitAt, sql.placeholder("since")))
    .prepare()
);

/** Deletes what we know about browsers that people no longer visit. */
export function forgetUnvisitedBrowsers(now: Date) {
  const daysAgo = (days: number) =>
    new Date(now.getTime() - days * DAY_MS).toISOString();
  unvisitedSubscriptionsDeletion().run({ since: daysAgo(30) });
  unvisitedBrowsersDeletion().run({ since: daysAgo(365) });
}

/**
 * Turns push on for one person in this browser, in place of anyone who had it
 * on here before. Gives back the `Set-Cookie` header to answer with.
 */
export async function turnPushOn(
  request: Request,
  userId: number,
  subscription: { endpoint: string; p256dh: string; auth: string }
) {
  const keys = pushKeys();
  if (!keys) throw data("Push isn't set up here", { status: 503 });
  if (!isPushAddress(subscription.endpoint)) {
    throw data("This browser doesn't support push", {
      status: REFUSED_ADDRESS,
    });
  }

  const browserId = (await browserIdOf(request)) ?? crypto.randomUUID();
  db.transaction(
    (tx) => {
      // The address can be known under another id, if the cookie was cleared.
      tx.delete(pushSubscriptions)
        .where(
          or(
            eq(pushSubscriptions.browserId, browserId),
            eq(pushSubscriptions.endpoint, subscription.endpoint)
          )
        )
        .run();
      tx.insert(pushSubscriptions)
        .values({
          browserId,
          userId,
          ...subscription,
          vapidPublicKey: keys.publicKey,
        })
        .run();
      saveAnswer(tx, browserId, userId, PushAnswer.On);
    },
    { behavior: "immediate" }
  );
  return browserCookie.serialize(browserId);
}

/**
 * For someone who turns push off, so it won't come back by itself. Leaves the
 * person's other browsers, and other people in this one, alone.
 */
export async function turnPushOff(request: Request, userId: number) {
  const browserId = await browserIdOf(request);
  if (browserId === null) return;
  db.transaction(
    (tx) => {
      tx.delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.browserId, browserId),
            eq(pushSubscriptions.userId, userId)
          )
        )
        .run();
      saveAnswer(tx, browserId, userId, PushAnswer.Off);
    },
    { behavior: "immediate" }
  );
}

/**
 * Remembers that someone turned push down in this browser, which decides when
 * it may be offered again. Doesn't stop push that is on. Gives back the
 * `Set-Cookie` header to answer with.
 */
export async function savePushRefusal(
  request: Request,
  userId: number,
  refusal: Refusal
) {
  const browserId = (await browserIdOf(request)) ?? crypto.randomUUID();
  if (refusal === "not-now") {
    const now = new Date().toISOString();
    db.insert(pushBrowsers)
      .values({
        browserId,
        userId,
        answer: PushAnswer.NotNow,
        notNowCount: 1,
        lastNotNowAt: now,
        lastVisitAt: now,
      })
      .onConflictDoUpdate({
        target: [pushBrowsers.browserId, pushBrowsers.userId],
        // Leaves any other answer: another tab may have turned push on, and
        // "Off" or "Block" counts for longer than this does.
        set: {
          notNowCount: sql`${pushBrowsers.notNowCount} + 1`,
          lastNotNowAt: now,
          lastVisitAt: now,
        },
      })
      .run();
  } else {
    const answer =
      refusal === "blocked" ? PushAnswer.Blocked : PushAnswer.Unsupported;
    db.transaction((tx) => saveAnswer(tx, browserId, userId, answer), {
      behavior: "immediate",
    });
  }
  return browserCookie.serialize(browserId);
}
