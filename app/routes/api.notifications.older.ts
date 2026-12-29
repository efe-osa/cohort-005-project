import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.notifications.older";
import { requireUserId } from "~/lib/access.server";
import { TABS } from "~/lib/notifications/feed";
import { readOlder } from "~/lib/notifications/feed.server";

// Older Notifications, for the full page. As with the latest ones, whose they
// are always comes from the session.

const searchSchema = z.object({
  tab: z.enum(TABS).default("All"),
  after: z.string().min(1),
});

export async function loader({ request, url }: Route.LoaderArgs) {
  const userId = await requireUserId(request);
  const search = searchSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!search.success) throw data("Invalid request", { status: 400 });

  return readOlder(userId, search.data.tab, search.data.after);
}
