import { useState, useSyncExternalStore } from "react";
import { isRouteErrorResponse, Link } from "react-router";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import type { Route } from "./+types/notifications";
import {
  FeedContents,
  FeedTabs,
  MarkAllSeen,
  NotificationRow,
} from "~/components/notification-feed";
import { useNotificationFeed } from "~/components/notification-state";
import { Button } from "~/components/ui/button";
import { requireUserId } from "~/lib/access.server";
import type { FeedItem } from "~/lib/notifications/feed";

export function meta() {
  return [{ title: "Notifications — Cadence" }];
}

/** The Notifications come from the layout, which already has them for the bell. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireUserId(request);
  return null;
}

export default function Notifications() {
  const state = useNotificationFeed();
  const hydrated = useHydrated();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const hasOlder =
    state?.feed?.status === "ready" &&
    state.feed.tab === state.tab &&
    state.feed.next !== null;

  async function loadOlder() {
    setLoadingOlder(true);
    const worked = await state?.loadOlder();
    setLoadingOlder(false);
    if (!worked) toast.error("Older Notifications couldn't be loaded.");
  }

  return (
    <div className="mx-auto max-w-3xl p-6 max-md:p-4 lg:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-3xl font-bold">Notifications</h1>
        <MarkAllSeen className="h-8 rounded-md border px-3 text-sm font-medium hover:bg-accent max-md:h-11" />
      </div>
      <FeedTabs className="mb-6" />
      {/* Days depend on the time zone, which the server doesn't know. */}
      {hydrated && (
        <FeedContents>
          {(items) =>
            groupByDay(items).map(({ day, items }) => (
              <section key={day} className="mb-6">
                <h2 className="mb-2 text-sm font-semibold text-muted-foreground">
                  {day}
                </h2>
                <ul className="divide-y overflow-hidden rounded-lg border">
                  {items.map((item) => (
                    <li key={item.id}>
                      <NotificationRow item={item} time={timeOf(item)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          }
        </FeedContents>
      )}
      {hydrated && hasOlder && (
        <Button variant="outline" onClick={loadOlder} disabled={loadingOlder}>
          {loadingOlder ? "Loading…" : "Load older"}
        </Button>
      )}
    </div>
  );
}

const neverChanges = () => () => {};

function useHydrated() {
  return useSyncExternalStore(
    neverChanges,
    () => true,
    () => false
  );
}

/** By the day each one arrived, which is the order they're in. */
function groupByDay(items: FeedItem[]) {
  const days: { day: string; items: FeedItem[] }[] = [];
  for (const item of items) {
    const day = dayLabel(new Date(item.arrivedAt));
    const latest = days.at(-1);
    if (latest?.day === day) latest.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}

function dayLabel(date: Date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (isSameDay(date, today)) return "Today";
  if (isSameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(date.getFullYear() !== today.getFullYear() && { year: "numeric" }),
  });
}

/** When it happened, with the date if that isn't the day it's listed under. */
function timeOf({ occurredAt, arrivedAt }: FeedItem) {
  const occurred = new Date(occurredAt);
  const time = occurred.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  if (isSameDay(occurred, new Date(arrivedAt))) return time;
  const date = occurred.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
  return `${date}, ${time}`;
}

function isSameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString();
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const refused = isRouteErrorResponse(error) && error.status === 401;
  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">
          {refused ? "Sign in required" : "Something went wrong"}
        </h1>
        <p className="mb-6 text-muted-foreground">
          {refused && typeof error.data === "string"
            ? error.data
            : "An unexpected error occurred while loading your Notifications."}
        </p>
        <Button asChild>
          <Link to="/">Go Home</Link>
        </Button>
      </div>
    </div>
  );
}
