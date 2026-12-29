import { stopPushOfOthers } from "~/lib/notifications/subscriptions.server";
import { destroySession, setCurrentUserId } from "~/lib/session";

// The only way to change who is signed in, so that nobody's push is left on in a
// browser they've left. Both give back the `Set-Cookie` header to answer with.

export async function signIn(request: Request, userId: number) {
  await stopPushOfOthers(request, userId);
  return setCurrentUserId(request, userId);
}

export async function signOut(request: Request) {
  await stopPushOfOthers(request, null);
  return destroySession(request);
}
