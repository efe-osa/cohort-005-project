// PROTOTYPE, throwaway: where clicking a push lands.
import { redirect } from "react-router";
import type { Route } from "./+types/prototype.push-open";
import { openEvent } from "~/lib/prototype-push.server";

export async function loader({ request, url }: Route.LoaderArgs) {
  const { userId, to } = await openEvent(request, url.searchParams.get("event") ?? "");
  if (userId === null) throw redirect(`/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
  throw redirect(to ?? "/courses");
}
