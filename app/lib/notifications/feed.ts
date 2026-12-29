import type { NotificationType } from "~/db/schema";

// What the browser gets. Safe to import from components.

/** In the order their tabs are shown. */
export const AREAS = [
  "Platform",
  "Teaching",
  "Learning",
  "Team",
  "Purchases",
] as const;

/** The tab a Notification is under. One without an area is only under All. */
export type Area = (typeof AREAS)[number];

export const TABS = ["All", ...AREAS] as const;
export type Tab = (typeof TABS)[number];

const FULL_PAGE = "/notifications";

export function fullPageLink(tab: Tab) {
  return tab === "All" ? FULL_PAGE : `${FULL_PAGE}?tab=${tab}`;
}

/** The tab a full page's address asks for. Null for any other page. */
export function tabInAddress(address: { pathname: string; search: string }) {
  if (address.pathname !== FULL_PAGE) return null;
  const asked = new URLSearchParams(address.search).get("tab");
  return TABS.find((tab) => tab === asked) ?? "All";
}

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

/** An older page of one tab. */
export type OlderItems = { items: FeedItem[]; next: string | null };

/** Work that was already there before Notifications were. */
export type Waiting = "refund-requests" | "discussions";

export type Feed =
  | {
      status: "ready";
      /** All, if the one asked for isn't there. */
      tab: Tab;
      /** The latest in that tab, newest first. */
      items: FeedItem[];
      /** Everything unseen, whatever tab it's under. */
      unseen: number;
      /** Empty for someone who needs no tabs. Counted from the latest 50. */
      tabs: { tab: Tab; unseen: number }[];
      /** Where older ones in that tab start. Null when there are none. */
      next: string | null;
      /** Work to point to from an empty feed. Null if the feed isn't empty. */
      waiting: Waiting | null;
    }
  /** Knock is slow, down or answering with something unexpected. */
  | { status: "failed" }
  /** There are no Knock keys. Development only. */
  | { status: "not-set-up" };
