import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.push";
import { requireUserId } from "~/lib/access.server";
import {
  readPushSetup,
  turnPushOff,
  turnPushOn,
} from "~/lib/notifications/subscriptions.server";
import { parseFormData } from "~/lib/validation";

// Push in the browser that asks, for whoever is signed in there.

/** URL-safe Base64 that holds a set number of bytes. */
const bytes = (length: number) =>
  z
    .string()
    .regex(/^[\w-]+$/)
    .refine((value) => Buffer.from(value, "base64url").length === length);

const actionSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("turn-on"),
    endpoint: z.string().url().max(2_000),
    p256dh: bytes(65),
    auth: bytes(16),
  }),
  z.object({ intent: z.literal("turn-off") }),
]);

export async function loader({ request }: Route.LoaderArgs) {
  return readPushSetup(request, await requireUserId(request));
}

export async function action({ request }: Route.ActionArgs) {
  const userId = await requireUserId(request);
  const parsed = parseFormData(await request.formData(), actionSchema);
  if (!parsed.success) throw data("Invalid request", { status: 400 });

  if (parsed.data.intent === "turn-off") {
    await turnPushOff(request, userId);
    return data({ ok: true });
  }
  const { intent: _, ...subscription } = parsed.data;
  const cookie = await turnPushOn(request, userId, subscription);
  return data({ ok: true }, { headers: { "Set-Cookie": cookie } });
}
