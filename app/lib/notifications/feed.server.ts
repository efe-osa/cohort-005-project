import { data } from "react-router";
import { z } from "zod";
import { NotificationType } from "~/db/schema";
import { knockIdOf } from "~/lib/users.server";
import { definitions } from "./definitions.server";
import type { Feed, FeedItem } from "./feed";
import { connectToKnock, describeKnockError } from "./knock.server";

/** How many the popover shows. */
const LATEST = 10;

type Entry = Awaited<
  ReturnType<NonNullable<ReturnType<typeof connectToKnock>>["readFeed"]>
>["entries"][number];

/** The user id must come from the session, never from the request. */
export async function readFeed(
  userId: number,
  { timeoutMs = 5_000 } = {}
): Promise<Feed> {
  const knock = connectToKnock();
  if (!knock) return { status: "not-set-up" };

  let page;
  try {
    page = await knock.readFeed(knockIdOf(userId), {
      limit: LATEST,
      timeoutMs,
    });
  } catch (error) {
    console.error(
      `[notifications] Couldn't read a feed: ${describeKnockError(error)}`
    );
    return { status: "failed" };
  }

  return {
    status: "ready",
    items: page.entries.flatMap((entry) => toItem(entry) ?? []),
    unseen: page.meta.unseen_count,
  };
}

/**
 * Marks one of the person's own Notifications as seen. Looking for it in their
 * feed is what proves it's theirs. Knock's message log would also tell us, but
 * only for 30 days, and a Notification can wait unseen for longer.
 */
export async function markSeen(userId: number, eventId: string) {
  const knock = connectToKnock();
  if (!knock) throw data("Notifications aren't set up here", { status: 503 });

  let found;
  try {
    const page = await knock.readFeed(knockIdOf(userId), {
      limit: 1,
      eventId,
      timeoutMs: 5_000,
    });
    found = page.entries.map(({ id }) => id);
    if (found.length > 0) await knock.markSeen(found);
  } catch (error) {
    console.error(
      `[notifications] Couldn't mark as seen: ${describeKnockError(error)}`
    );
    throw data("Couldn't mark that as seen", { status: 503 });
  }
  if (found.length === 0) throw data("Notification not found", { status: 404 });
}

const envelopeSchema = z.object({
  event_id: z.string(),
  occurred_at: z.string(),
});

/** Null for something Cadence didn't send. */
function toItem(entry: Entry): FeedItem | null {
  const envelope = envelopeSchema.safeParse(entry.data);
  const type = z.nativeEnum(NotificationType).safeParse(entry.source.key);
  if (!envelope.success || !type.success) return null;

  const { area, button, describe } = definitions[type.data];
  return {
    id: envelope.data.event_id,
    type: type.data,
    area,
    ...describe(entry.data),
    button,
    seen: !!entry.seen_at,
    occurredAt: envelope.data.occurred_at,
    arrivedAt: entry.inserted_at,
  };
}
