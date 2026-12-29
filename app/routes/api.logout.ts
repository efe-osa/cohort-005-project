import { redirect } from "react-router";
import type { Route } from "./+types/api.logout";
import { signOut } from "~/lib/sign-in.server";

export async function action({ request }: Route.ActionArgs) {
  const cookie = await signOut(request);

  return redirect("/", {
    headers: { "Set-Cookie": cookie },
  });
}
