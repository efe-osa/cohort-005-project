import { and, eq, or } from "drizzle-orm";
import { createCookie, data } from "react-router";
import { z } from "zod";
import { db } from "~/db";
import { pushSubscriptions } from "~/db/schema";
import { REFUSED_ADDRESS, type PushSetup } from "./push";
import { isPushAddress, pushKeys } from "./push-services.server";

// Who has push on in which browser.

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
  userId: number
): Promise<PushSetup> {
  const keys = pushKeys();
  if (!keys) return { status: "not-set-up" };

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
  return {
    status: "ready",
    publicKey: keys.publicKey,
    endpoint: subscription?.endpoint ?? null,
  };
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
    },
    { behavior: "immediate" }
  );
  return browserCookie.serialize(browserId);
}

/** Leaves the person's other browsers, and other people in this one, alone. */
export async function turnPushOff(request: Request, userId: number) {
  const browserId = await browserIdOf(request);
  if (browserId === null) return;
  db.delete(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.browserId, browserId),
        eq(pushSubscriptions.userId, userId)
      )
    )
    .run();
}
