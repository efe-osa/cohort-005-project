// PROTOTYPE, throwaway. Do not merge or promote: rewrite it properly instead.
//
// Question: does the chosen feed (popover, tabs, full page) work when Knock
// stores and delivers the Notifications, and our server is the only thing that
// talks to Knock? The browser never holds a Knock key or chooses whose feed it
// reads.
import Knock from "@knocklabs/node";

const FEED = "35a5bb25-072d-4880-be39-3682a8507f6c"; // "In-app", development
export const areas = ["Platform", "Teaching", "Learning", "Team", "Purchases", "Account"] as const;
export type Area = (typeof areas)[number];

let client: Knock | undefined;
const knock = () => (client ??= new Knock({ apiKey: process.env.KNOCK_API_KEY, maxRetries: 1, timeout: 5000 }));

// No names or emails are sent as profiles, and ids can't clash with real ones.
const knockId = (userId: number) => `prototype-user-${userId}`;

export interface FeedItem {
  id: string;
  kind: string;
  area: Area;
  /** What we sent with the event. The screen builds the text from this. */
  data: Record<string, string>;
  to: string;
  at: string;
  seen: boolean;
}

export interface Feed {
  items: FeedItem[];
  unseen: number;
  /** Unseen count for each area that has any Notifications. */
  tabs: { area: Area; unseen: number }[];
  next: string | null;
  ms: number;
  error?: string;
}

async function page(userId: number, query: Knock.Users.FeedListItemsParams) {
  // The SDK's page object drops `meta`, which holds the counts, so read the raw body.
  const response = await knock().users.feeds.listItems(knockId(userId), FEED, query).asResponse();
  return (await response.json()) as {
    entries: Knock.Users.FeedListItemsResponse[];
    meta: { total_count: number; unseen_count: number };
    page_info: { after: string | null };
  };
}

// Tabs filter on a field we send with each event. Knock can also filter by
// workflow category, but those come from an account-wide list that affects
// production straight away, so the prototype leaves it alone.
const category = (area: Area | "All") =>
  area === "All" ? {} : { trigger_data: JSON.stringify({ area }) };

const areaOf: Record<string, Area> = {
  reply: "Learning", discussion: "Teaching", "course-status": "Teaching",
  "refund-approved": "Purchases", "refund-declined": "Purchases",
  "seat-claimed": "Team", "refund-requested": "Platform", "role-changed": "Account",
};

const toItem = (e: Knock.Users.FeedListItemsResponse): FeedItem => {
  const kind = e.source.key.replace("prototype-", "");
  return {
    id: e.id,
    kind,
    area: areaOf[kind] ?? "Account",
    data: (e.data ?? {}) as Record<string, string>,
    to: typeof e.data?.to === "string" && /^\/(?!\/)/.test(e.data.to) ? e.data.to : "/",
    at: e.inserted_at,
    seen: !!e.seen_at,
  };
};

/**
 * One call for All, two for a tab. Asking Knock for a count per tab took eight
 * calls and hit its rate limit, so tab counts come from the latest 50 instead.
 */
export async function readFeed(userId: number, area: Area | "All", after?: string): Promise<Feed> {
  const started = performance.now();
  try {
    const [all, inTab] = await Promise.all([
      page(userId, { page_size: 50, after: area === "All" ? after : undefined }),
      area === "All" ? null : page(userId, { page_size: 50, after, ...category(area) }),
    ]);
    const recent = all.entries.map(toItem);
    const list = inTab ?? all;
    return {
      items: list.entries.map(toItem),
      unseen: all.meta.unseen_count,
      tabs: areas.flatMap((a) => {
        const inArea = recent.filter((i) => i.area === a);
        return inArea.length > 0 ? [{ area: a, unseen: inArea.filter((i) => !i.seen).length }] : [];
      }),
      next: list.page_info.after,
      ms: Math.round(performance.now() - started),
    };
  } catch (error) {
    console.error("[prototype] Knock feed failed", error instanceof Error ? error.message : error);
    return { items: [], unseen: 0, tabs: [], next: null, ms: Math.round(performance.now() - started), error: "Notifications aren't available right now." };
  }
}

/** The message id comes from the browser, so check whose it is first. */
export async function markSeen(userId: number, messageId: string) {
  const message = await knock().messages.get(messageId);
  if (message.recipient !== knockId(userId)) throw new Response("Not your Notification", { status: 403 });
  await knock().messages.markAsSeen(messageId);
}

export async function markAllSeen(userId: number, area: Area | "All") {
  let after: string | undefined;
  const ids: string[] = [];
  do {
    const p = await page(userId, { page_size: 50, status: "unseen", after, ...category(area) });
    ids.push(...p.entries.map((e) => e.id));
    after = p.page_info.after ?? undefined;
  } while (after);
  for (let i = 0; i < ids.length; i += 50) {
    await knock().messages.batch.markAsSeen({ message_ids: ids.slice(i, i + 50) });
  }
}

/* ------------------------------------------------- made-up events to send */

const TS = "Introduction to TypeScript";
const API = "Building REST APIs with Node.js";
const TW = "Design Systems with Tailwind";
const lesson = "/courses/introduction-to-typescript/lessons/1";
type Event = [kind: string, data: Record<string, unknown>];

const reply = (who: string): Event => ["reply", { who, lesson: "What is TypeScript?", to: lesson }];
const discussion = (who: string): Event => ["discussion", { who, lesson: "Primitive Types", course: TS, to: lesson }];
const seat = (who: string, claimed: number): Event => ["seat-claimed", { who, course: TS, claimed, to: "/team" }];
const asked = (who: string, course: string): Event => ["refund-requested", { who, course, amount: "$49", to: "/admin/refunds" }];
const approved: Event = ["refund-approved", { course: TW, amount: "$49", to: "/settings" }];
const declined: Event = ["refund-declined", { course: API, to: "/settings", reason: "You've finished 14 of the 20 lessons, which is past the halfway point where we can still offer a refund. If something in the course isn't wor…" }];
const status: Event = ["course-status", { course: TW, from: "Published", to: "/instructor", status: "Archived" }];
const role: Event = ["role-changed", { role: "Instructor", to: "/instructor" }];

const samples: Record<number, Event[]> = {
  5: [approved, reply("Marcus Johnson"), declined, reply("Sarah Chen")],
  2: [role, status, discussion("Liam Thompson"), discussion("Emma Wilson")],
  1: [asked("Noah Blackwood", TW), asked("Zara Haddad", TS), asked("Emma Wilson", API)],
  11: [seat("Mia Lindqvist", 4), reply("Sarah Chen"), seat("Zara Haddad", 5)],
  3: [role, approved, status, seat("Omar Rahman", 2), declined, reply("Sarah Chen"), discussion("Emma Wilson")],
};

/** Sends one made-up event, or the person's whole set, to that person only. */
export async function sendSample(userId: number, howMany: "one" | "set") {
  const set = samples[userId] ?? samples[5];
  for (const [kind, data] of howMany === "one" ? set.slice(-1) : set) {
    await knock().workflows.trigger(`prototype-${kind}`, { recipients: [{ id: knockId(userId) }], data: { ...data, area: areaOf[kind] } });
  }
}

/* ------------------------------------------------------------------ push */

/** One pushed event: the feed entry goes to Knock, tagged with our own id. */
export async function sendOne(userId: number, event: string) {
  await knock().workflows.trigger("prototype-reply", {
    recipients: [{ id: knockId(userId) }],
    data: { who: "Marcus Johnson", lesson: "What is TypeScript?", to: lesson, area: "Learning", event_id: event },
  }, { headers: { "Idempotency-Key": event } });
  return { title: "Cadence", body: "Marcus Johnson replied to your discussion on What is TypeScript?", to: lesson };
}

/** Finds the person's Notification from our event id, then marks it seen. */
export async function markSeenByEvent(userId: number, event: string) {
  const { items } = await knock().messages.list({ trigger_data: JSON.stringify({ event_id: event }), page_size: 50 }) as unknown as { items: { id: string; recipient: unknown }[] };
  const mine = items.filter((m) => m.recipient === knockId(userId));
  if (mine.length === 0) throw new Error("Knock has no message for this event yet");
  await knock().messages.batch.markAsSeen({ message_ids: mine.map((m) => m.id) });
}
