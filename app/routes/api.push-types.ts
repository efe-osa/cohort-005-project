import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.push-types";
import { PushType } from "~/db/schema";
import { requireUserId } from "~/lib/access.server";
import { choosePushType } from "~/lib/notifications/push-types.server";
import { parseFormData } from "~/lib/validation";

// The switches for each type of push, which apply in every browser. Nothing
// here needs push to be on, or even possible, in the browser that asks.

const actionSchema = z.object({
  type: z.nativeEnum(PushType),
  on: z.enum(["true", "false"]).transform((on) => on === "true"),
});

export async function action({ request }: Route.ActionArgs) {
  const userId = await requireUserId(request);
  const parsed = parseFormData(await request.formData(), actionSchema);
  if (!parsed.success) throw data("Invalid request", { status: 400 });

  choosePushType(userId, parsed.data.type, parsed.data.on);
  return { ok: true };
}
