import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.notifications";
import { requireUserId } from "~/lib/access.server";
import { markSeen, readFeed } from "~/lib/notifications/feed.server";
import { parseFormData } from "~/lib/validation";

// The browser's only way to the feed. Whose feed it is always comes from the
// session, never from the request.

const actionSchema = z.object({
  intent: z.literal("mark-seen"),
  id: z.string().min(1),
});

export async function loader({ request }: Route.LoaderArgs) {
  return readFeed(await requireUserId(request));
}

export async function action({ request }: Route.ActionArgs) {
  const userId = await requireUserId(request);
  const parsed = parseFormData(await request.formData(), actionSchema);
  if (!parsed.success) throw data("Invalid request", { status: 400 });

  await markSeen(userId, parsed.data.id);
  return { ok: true };
}
