import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.push";
import { requireUserId } from "~/lib/access.server";
import { pagePerson, REFUSALS, STALE_PAGE } from "~/lib/notifications/push";
import {
  readPushSetup,
  savePushRefusal,
  turnPushOff,
  turnPushOn,
  visitBrowser,
} from "~/lib/notifications/subscriptions.server";
import { getCurrentUserId } from "~/lib/session";
import { parseFormData } from "~/lib/validation";

// Push in the browser that asks, for whoever is signed in there.

/** URL-safe Base64 that holds a set number of bytes. */
const bytes = (length: number) =>
  z
    .string()
    .regex(/^[\w-]+$/)
    .refine((value) => Buffer.from(value, "base64url").length === length);

/**
 * Who was signed in when the page opened, from `pagePerson`. Only for refusing
 * a page that is out of date: it never decides whose push this is.
 */
const person = z.string().optional();

const actionSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("visit"), person }),
  z.object({
    intent: z.literal("turn-on"),
    person,
    endpoint: z.string().url().max(2_000),
    p256dh: bytes(65),
    auth: bytes(16),
  }),
  z.object({ intent: z.literal("turn-off"), person }),
  z.object({
    intent: z.literal("answer"),
    person,
    answer: z.enum(REFUSALS),
  }),
]);

export async function loader({ request }: Route.LoaderArgs) {
  return readPushSetup(request, await requireUserId(request));
}

export async function action({ request }: Route.ActionArgs) {
  const current = await getCurrentUserId(request);
  const parsed = parseFormData(await request.formData(), actionSchema);
  if (!parsed.success) throw data("Invalid request", { status: 400 });

  const { person } = parsed.data;
  if (person !== undefined && person !== pagePerson(current)) {
    throw data("Someone else is signed in now", { status: STALE_PAGE });
  }

  if (parsed.data.intent === "visit") {
    const { setup, cookie } = await visitBrowser(request, current);
    return data(setup, cookie ? { headers: { "Set-Cookie": cookie } } : {});
  }

  const userId = await requireUserId(request);
  if (parsed.data.intent === "turn-off") {
    await turnPushOff(request, userId);
    return data({ ok: true });
  }
  if (parsed.data.intent === "answer") {
    const cookie = await savePushRefusal(request, userId, parsed.data.answer);
    return data({ ok: true }, { headers: { "Set-Cookie": cookie } });
  }
  const { intent: _, person: __, ...subscription } = parsed.data;
  const cookie = await turnPushOn(request, userId, subscription);
  return data({ ok: true }, { headers: { "Set-Cookie": cookie } });
}
