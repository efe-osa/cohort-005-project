import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.notifications";
import { requireUserId } from "~/lib/access.server";
import { TABS } from "~/lib/notifications/feed";
import {
  markAllSeen,
  markSeen,
  readFeed,
} from "~/lib/notifications/feed.server";
import { parseFormData } from "~/lib/validation";

// The browser's only way to the feed. Whose feed it is always comes from the
// session, never from the request.

const actionSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("mark-seen"), id: z.string().min(1) }),
  z.object({
    intent: z.literal("mark-all-seen"),
    tab: z.enum(TABS),
    // When the newest one on the page arrived, as the feed gave it.
    upTo: z.string().datetime({ offset: true }),
  }),
]);

const searchSchema = z.object({ tab: z.enum(TABS).default("All") });

export async function loader({ request, url }: Route.LoaderArgs) {
  const userId = await requireUserId(request);
  const search = searchSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!search.success) throw data("Invalid request", { status: 400 });

  const feed = await readFeed(userId, { tab: search.data.tab });
  // The app's layout gets this as a value, because it can go on without a feed.
  if (feed.status === "failed") {
    throw data("Couldn't load your Notifications", { status: 503 });
  }
  return feed;
}

export async function action({ request }: Route.ActionArgs) {
  const userId = await requireUserId(request);
  const parsed = parseFormData(await request.formData(), actionSchema);
  if (!parsed.success) throw data("Invalid request", { status: 400 });

  if (parsed.data.intent === "mark-seen") {
    await markSeen(userId, parsed.data.id);
  } else {
    await markAllSeen(userId, parsed.data.tab, parsed.data.upTo);
  }
  return { ok: true };
}
