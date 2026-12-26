// PROTOTYPE, throwaway.
import { data } from "react-router";
import type { Route } from "./+types/prototype.push";
import { getCurrentUserId } from "~/lib/session";
import { openEvent, readState, sendPushed, turnOff, turnOn, unlink } from "~/lib/prototype-push.server";

export async function loader({ request }: Route.LoaderArgs) {
  const { state, cookie } = await readState(request);
  return data(state, cookie ? { headers: { "Set-Cookie": cookie } } : undefined);
}

export async function action({ request }: Route.ActionArgs) {
  if (process.env.NODE_ENV === "production") throw data("Prototype only", { status: 404 });
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "unlink") { await unlink(request, String(form.get("why"))); return { ok: true }; }
  if (intent === "seen") {
    const { to } = await openEvent(request, String(form.get("event")));
    if (!to) throw data("Not your Notification", { status: 403 });
    return { ok: true };
  }
  const userId = await getCurrentUserId(request);
  if (!userId) throw data("Select a user from the DevUI panel", { status: 401 });
  if (intent === "on") await turnOn(request, userId, JSON.parse(String(form.get("sub"))));
  else if (intent === "off") await turnOff(request, userId);
  else if (intent === "send") {
    const wait = Math.min(Number(form.get("wait") ?? 0), 30);
    if (wait) { setTimeout(() => void sendPushed(userId), wait * 1000); return { ok: true }; }
    return sendPushed(userId);
  } else throw data("Unknown intent", { status: 400 });
  return { ok: true };
}
