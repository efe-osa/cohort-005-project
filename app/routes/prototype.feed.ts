// PROTOTYPE, throwaway: the browser's only way to the feed. The user always
// comes from the session, never from the request.
import { data } from "react-router";
import type { Route } from "./+types/prototype.feed";
import { getCurrentUserId } from "~/lib/session";
import { areas, markAllSeen, markSeen, readFeed, sendSample, type Area } from "~/lib/prototype-knock.server";

const toArea = (value: unknown): Area | "All" => areas.find((a) => a === value) ?? "All";

async function requireUser(request: Request) {
  const userId = await getCurrentUserId(request);
  if (!userId) throw data("Select a user from the DevUI panel", { status: 401 });
  return userId;
}

export async function loader({ request }: Route.LoaderArgs) {
  const userId = await requireUser(request);
  const search = new URL(request.url).searchParams;
  return { userId, ...(await readFeed(userId, toArea(search.get("area")), search.get("after") ?? undefined)) };
}

export async function action({ request }: Route.ActionArgs) {
  if (process.env.NODE_ENV === "production") throw data("Prototype only", { status: 404 });
  const userId = await requireUser(request);
  const form = await request.formData();
  switch (form.get("intent")) {
    case "seen":
      await markSeen(userId, String(form.get("id")));
      break;
    case "all-seen":
      await markAllSeen(userId, toArea(form.get("area")));
      break;
    case "send":
      await sendSample(userId, form.get("howMany") === "set" ? "set" : "one");
      break;
    default:
      throw data("Unknown intent", { status: 400 });
  }
  return { ok: true };
}
