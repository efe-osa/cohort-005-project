import { redirect } from "react-router";
import type { Route } from "./+types/api.logout";
import { stopPushOfOthers } from "~/lib/notifications/subscriptions.server";
import { destroySession } from "~/lib/session";

export async function action({ request }: Route.ActionArgs) {
  await stopPushOfOthers(request, null);
  const cookie = await destroySession(request);

  return redirect("/", {
    headers: { "Set-Cookie": cookie },
  });
}
