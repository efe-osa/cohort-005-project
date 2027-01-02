import { setTimeout } from "node:timers/promises";
import { redirect } from "react-router";
import type { Route } from "./+types/push.$eventId";
import { markSeen } from "~/lib/notifications/feed.server";
import { findPushedLink } from "~/lib/notifications/pushes.server";
import { stopPushOfOthers } from "~/lib/notifications/subscriptions.server";
import { getCurrentUserId } from "~/lib/session";

// Where clicking a push leads. The push itself holds only the event's id,
// because only the server knows who is signed in by then.

/** How long opening the page may wait for Knock. */
const SEEN_TIMEOUT_MS = 1_500;

export async function loader({ request, params }: Route.LoaderArgs) {
  const userId = await getCurrentUserId(request);
  // The push may be from someone who left without signing out.
  await stopPushOfOthers(request, userId);

  if (userId === null) {
    const back = encodeURIComponent(`/push/${params.eventId}`);
    throw redirect(`/login?redirectTo=${back}`);
  }

  const link = findPushedLink(userId, params.eventId);
  // Says nothing about whose it was.
  if (link === null) throw redirect("/courses");

  // The page matters more than the dot. If this fails, it stays unseen.
  const marked = markSeen(userId, params.eventId).catch(() => {});
  await Promise.race([
    marked,
    setTimeout(SEEN_TIMEOUT_MS, undefined, { ref: false }),
  ]);
  throw redirect(link);
}
