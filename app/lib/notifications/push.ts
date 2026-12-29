import type { PushType } from "~/db/schema";
import type { Area } from "./feed";

// What the browser gets about push. Safe to import from components.

/** A type of push that someone could receive, and whether they want it. */
export type PushChoice = { type: PushType; area: Area; on: boolean };

export type PushSetup =
  | {
      status: "ready";
      /** Our half of the VAPID keys that a browser subscribes with. */
      publicKey: string;
      /**
       * Where this browser's pushes for the person signed in go. Null if they
       * don't have push on here.
       */
      endpoint: string | null;
      /**
       * Whether they last chose to have push on here. If so it comes back
       * without asking, even though `endpoint` is null.
       */
      wanted: boolean;
      /** False if they turned push down here, for now or for good. */
      mayOffer: boolean;
    }
  /** There are no VAPID keys. Development only. */
  | { status: "not-set-up" };

/** How someone can turn push down, besides turning it off in Settings. */
export const REFUSALS = ["not-now", "blocked", "unsupported"] as const;
export type Refusal = (typeof REFUSALS)[number];

/** What push does for someone, wherever it's offered or can be turned on. */
export const PUSH_HELP =
  "Get told on this device, even when Cadence is closed.";

/** Why someone can't have push, where the bell and Settings say the same. */
export const NO_PUSH = {
  blocked: "Push is blocked in this browser",
  "ios-unsupported": "Push isn't available on iPhone or iPad yet",
  "not-set-up": "Push isn't set up here",
} as const;

/** Shown in place of "Push is on" when nothing would ever be pushed. */
export const EVERY_TYPE_OFF =
  "Push is on in this browser, but every type is turned off";

/** The answer to a subscription from a push service we don't know. */
export const REFUSED_ADDRESS = 422;

/** The answer to a page that someone else was signed in to when it opened. */
export const STALE_PAGE = 409;

/** Which person a page was opened by, as it tells the server. */
export function pagePerson(userId: number | null) {
  return userId === null ? "nobody" : String(userId);
}

/** The id of the "Notifications" card in Settings. */
export const NOTIFICATION_SETTINGS_ID = "notifications";
export const NOTIFICATION_SETTINGS_LINK = `/settings#${NOTIFICATION_SETTINGS_ID}`;
