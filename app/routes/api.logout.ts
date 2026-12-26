import { redirect } from "react-router";
import type { Route } from "./+types/api.logout";
import { unlink } from "~/lib/prototype-push.server";
import { destroySession } from "~/lib/session";

export async function action({ request }: Route.ActionArgs) {
  await unlink(request, "signed out");
  const cookie = await destroySession(request);

  return redirect("/", {
    headers: { "Set-Cookie": cookie },
  });
}
