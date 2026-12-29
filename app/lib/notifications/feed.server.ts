import { setTimeout } from "node:timers/promises";
import { data } from "react-router";
import { z } from "zod";
import { NotificationType } from "~/db/schema";
import { knockIdOf } from "~/lib/users.server";
import { definitions } from "./definitions.server";
import {
  AREAS,
  type Area,
  type Feed,
  type FeedItem,
  type OlderItems,
  type Tab,
} from "./feed";
import {
  connectToKnock,
  describeKnockError,
  type KnockConnection,
} from "./knock.server";
import { findWaiting } from "./waiting.server";

/** The most Knock gives at once. Tabs are worked out from this many. */
const PAGE = 50;

type Page = Awaited<ReturnType<KnockConnection["readFeed"]>>;
type Entry = Page["entries"][number];

/**
 * Asks Knock for something that someone is waiting for. If that fails, `problem`
 * is logged and they are told `answer`.
 */
async function askKnock<Result>(
  ask: (knock: KnockConnection) => Promise<Result>,
  { problem, answer }: { problem: string; answer: string }
) {
  const knock = connectToKnock();
  if (!knock) throw data("Notifications aren't set up here", { status: 503 });
  try {
    return await ask(knock);
  } catch (error) {
    console.error(`[notifications] ${problem}: ${describeKnockError(error)}`);
    throw data(answer, { status: 503 });
  }
}

/** The user id must come from the session, never from the request. */
export async function readFeed(
  userId: number,
  { tab = "All", timeoutMs = 5_000 }: { tab?: Tab; timeoutMs?: number } = {}
): Promise<Feed> {
  const knock = connectToKnock();
  if (!knock) return { status: "not-set-up" };

  // One deadline for both reads.
  const signal = AbortSignal.timeout(timeoutMs);
  let latest;
  let inTab = null;
  try {
    const knockId = knockIdOf(userId);
    latest = await knock.readFeed(knockId, { limit: PAGE, signal });
    if (tab !== "All" && latest.page_info.after !== null) {
      inTab = await knock.readFeed(knockId, {
        limit: PAGE,
        having: { area: tab },
        signal,
      });
    }
  } catch (error) {
    console.error(
      `[notifications] Couldn't read a feed: ${describeKnockError(error)}`
    );
    return { status: "failed" };
  }

  const all = toItems(latest.entries);
  const open = inTab
    ? toItems(inTab.entries)
    : all.filter((item) => item.area === tab);
  const unseen = latest.meta.unseen_count;
  const tabs = toTabs(all, unseen, open);

  // An old link can ask for a tab that this person doesn't have.
  const isThere = tab !== "All" && tabs.some((shown) => shown.tab === tab);
  return {
    status: "ready",
    ...(isThere
      ? { tab, items: open, next: inTab?.page_info.after ?? null }
      : { tab: "All", items: all, next: latest.page_info.after }),
    unseen,
    tabs,
    waiting: all.length === 0 ? findWaiting(userId) : null,
  };
}

/** The next page of a tab. `after` is the `next` of the page before it. */
export async function readOlder(
  userId: number,
  tab: Tab,
  after: string
): Promise<OlderItems> {
  return askKnock(
    async (knock) => {
      const page = await knock.readFeed(knockIdOf(userId), {
        limit: PAGE,
        after,
        ...(tab !== "All" && { having: { area: tab } }),
        signal: AbortSignal.timeout(5_000),
      });
      return { items: toItems(page.entries), next: page.page_info.after };
    },
    {
      problem: "Couldn't read older ones",
      answer: "Couldn't load older Notifications",
    }
  );
}

/**
 * Nobody needs tabs until their Notifications are in two areas. Those in the
 * open tab can all be older than the latest ones, which the rest are counted
 * from: asking Knock for each count would pass its rate limit.
 */
function toTabs(latest: FeedItem[], unseen: number, open: FeedItem[]) {
  const known = [...latest, ...open];
  const areas = AREAS.filter((area) => known.some((i) => i.area === area));
  if (areas.length < 2) return [];

  const count = (items: FeedItem[], area: Area) =>
    items.filter((i) => i.area === area && !i.seen).length;
  return [
    { tab: "All" as const, unseen },
    ...areas.map((area) => ({
      tab: area,
      // They overlap, so the larger count is the fuller one.
      unseen: Math.max(count(latest, area), count(open, area)),
    })),
  ];
}

/**
 * Marks one of the person's own Notifications as seen. Looking for it in their
 * feed is what proves it's theirs. Knock's message log would also tell us, but
 * only for 30 days, and a Notification can wait unseen for longer.
 */
export async function markSeen(userId: number, eventId: string) {
  const found = await askKnock(
    async (knock) => {
      const page = await knock.readFeed(knockIdOf(userId), {
        limit: 1,
        having: { event_id: eventId },
        signal: AbortSignal.timeout(5_000),
      });
      const ids = page.entries.map(({ id }) => id);
      if (ids.length > 0) await knock.markSeen(ids);
      return ids;
    },
    {
      problem: "Couldn't mark as seen",
      answer: "Couldn't mark that as seen",
    }
  );
  if (found.length === 0) throw data("Notification not found", { status: 404 });
}

// Someone can read their feed 5 times a second, and their open pages are
// reading it too.
const PAUSE_MS = 500;

/**
 * Marks everything in one of the person's tabs as seen. Anything that arrived
 * after `upTo` is left, because they can't have known about it.
 */
export async function markAllSeen(userId: number, tab: Tab, upTo: string) {
  await askKnock(
    async (knock) => {
      const knockId = knockIdOf(userId);
      // All found first, because marking them changes what the next page holds.
      const pages: Entry[][] = [];
      let after: string | null = null;
      do {
        if (after !== null) await setTimeout(PAUSE_MS);
        const page: Page = await knock.readFeed(knockId, {
          limit: PAGE,
          unseenOnly: true,
          ...(after !== null && { after }),
          ...(tab !== "All" && { having: { area: tab } }),
          signal: AbortSignal.timeout(5_000),
        });
        pages.push(page.entries);
        after = page.page_info.after;
      } while (after !== null);

      for (const page of pages) {
        const known = page.filter(
          (entry) => Date.parse(entry.inserted_at) <= Date.parse(upTo)
        );
        if (known.length > 0) await knock.markSeen(known.map(({ id }) => id));
      }
    },
    {
      problem: "Couldn't mark all as seen",
      answer: "Couldn't mark those as seen",
    }
  );
}

const envelopeSchema = z.object({
  event_id: z.string(),
  occurred_at: z.string(),
  // The one saved with the event, because that's what Knock filters on.
  area: z.enum(AREAS).nullable().catch(null),
});

/** Leaves out anything Cadence didn't send. */
function toItems(entries: Entry[]) {
  return entries.flatMap((entry) => toItem(entry) ?? []);
}

function toItem(entry: Entry): FeedItem | null {
  const envelope = envelopeSchema.safeParse(entry.data);
  const type = z.nativeEnum(NotificationType).safeParse(entry.source.key);
  if (!envelope.success || !type.success) return null;

  const { button, describe } = definitions[type.data];
  return {
    id: envelope.data.event_id,
    type: type.data,
    area: envelope.data.area,
    ...describe(entry.data),
    button,
    seen: !!entry.seen_at,
    occurredAt: envelope.data.occurred_at,
    arrivedAt: entry.inserted_at,
  };
}
