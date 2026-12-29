import type { NotificationType } from "~/db/schema";

// What the browser gets. Safe to import from components.

/** The tab a Notification is under. One without an area is only under All. */
export type Area = "Platform" | "Teaching" | "Learning" | "Team" | "Purchases";

/** Built by Cadence and shown as text, never as HTML. */
export type NotificationText = (string | { strong: string })[];

export type FeedItem = {
  /** Our event id. The browser never sees Knock's ids. */
  id: string;
  type: NotificationType;
  area: Area | null;
  text: NotificationText;
  /** A path inside Cadence. */
  link: string;
  /** The next step, where there is one. It goes to `link` too. */
  button: string | null;
  seen: boolean;
  /** When the event happened. */
  occurredAt: string;
  /** When it reached the feed, which is later if Knock was down. */
  arrivedAt: string;
};

export type Feed =
  | { status: "ready"; items: FeedItem[]; unseen: number }
  /** Knock is slow, down or answering with something unexpected. */
  | { status: "failed" }
  /** There are no Knock keys. Development only. */
  | { status: "not-set-up" };
