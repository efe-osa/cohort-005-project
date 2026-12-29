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
    }
  /** There are no VAPID keys. Development only. */
  | { status: "not-set-up" };

/** Shown in place of "Push is on" when nothing would ever be pushed. */
export const EVERY_TYPE_OFF =
  "Push is on in this browser, but every type is turned off";

/** The answer to a subscription from a push service we don't know. */
export const REFUSED_ADDRESS = 422;

/** The id of the "Notifications" card in Settings. */
export const NOTIFICATION_SETTINGS_ID = "notifications";
export const NOTIFICATION_SETTINGS_LINK = `/settings#${NOTIFICATION_SETTINGS_ID}`;
