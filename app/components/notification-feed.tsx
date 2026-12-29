import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import {
  Bell,
  BookOpen,
  CircleCheck,
  CircleX,
  MessageSquare,
  ReceiptText,
  Reply,
  Ticket,
  UserCog,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "radix-ui";
import { NotificationType } from "~/db/schema";
import type {
  Feed,
  FeedItem,
  NotificationText,
} from "~/lib/notifications/feed";
import { cn, formatRelativeTime } from "~/lib/utils";

const icons: Record<NotificationType, LucideIcon> = {
  [NotificationType.NewReply]: Reply,
  [NotificationType.NewDiscussion]: MessageSquare,
  [NotificationType.CourseStatusChanged]: BookOpen,
  [NotificationType.SeatClaimed]: Ticket,
  [NotificationType.RoleChanged]: UserCog,
  [NotificationType.NewRefundRequest]: ReceiptText,
  [NotificationType.RefundRequestApproved]: CircleCheck,
  [NotificationType.RefundRequestDeclined]: CircleX,
};

// ─── State ───
// One copy for the whole app, because the page always holds two bells (the
// sidebar's and the phone strip's) and the phone menu adds a third.

type FeedState = {
  /** Null until it first loads. */
  feed: Feed | null;
  refresh: () => void;
  markSeen: (id: string) => void;
};

const FeedContext = createContext<FeedState | null>(null);

/**
 * `initial` is the feed from the page's first HTML, or null if someone signed in
 * without loading a page. Give it a `key` of the user's id, so that one person's
 * feed never carries over to the next.
 */
export function NotificationFeedProvider({
  initial,
  children,
}: {
  initial: Feed | null;
  children: ReactNode;
}) {
  const [feed, setFeed] = useState(initial);
  // Ones just opened. They count as seen at once, while Knock catches up.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const latestRequest = useRef(0);

  async function refresh() {
    const request = ++latestRequest.current;
    const fresh = await fetchFeed();
    if (request === latestRequest.current) setFeed(fresh);
  }

  useEffect(() => {
    if (!initial) void refresh();
  }, []);

  async function markSeen(id: string) {
    setOpened((ids) => new Set(ids).add(id));
    if (await postSeen(id)) return;
    setOpened((ids) => new Set([...ids].filter((other) => other !== id)));
  }

  return (
    <FeedContext.Provider
      value={{ feed: feed && withOpened(feed, opened), refresh, markSeen }}
    >
      {children}
    </FeedContext.Provider>
  );
}

async function fetchFeed(): Promise<Feed> {
  try {
    const response = await fetch("/api/notifications");
    if (response.ok) return await response.json();
  } catch {
    // Offline, or the server is restarting.
  }
  return { status: "failed" };
}

async function postSeen(id: string) {
  try {
    const response = await fetch("/api/notifications", {
      method: "POST",
      body: new URLSearchParams({ intent: "mark-seen", id }),
      // Finishes even if the page is closed or replaced.
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}

function withOpened(feed: Feed, opened: ReadonlySet<string>): Feed {
  if (feed.status !== "ready") return feed;
  const catchingUp = feed.items.filter(
    (item) => !item.seen && opened.has(item.id)
  );
  return {
    ...feed,
    items: feed.items.map((item) =>
      opened.has(item.id) ? { ...item, seen: true } : item
    ),
    unseen: Math.max(0, feed.unseen - catchingUp.length),
  };
}

// ─── Bell and popover ───

/** Shows nothing when nobody is signed in. */
export function NotificationBell({ className }: { className?: string }) {
  const state = useContext(FeedContext);
  const [open, setOpen] = useState(false);
  if (!state) return null;

  const { feed, refresh, markSeen } = state;
  const unseen = feed?.status === "ready" ? feed.unseen : 0;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      <Popover.Trigger
        aria-label={
          unseen > 0 ? `Notifications, ${unseen} new` : "Notifications"
        }
        className={cn(
          "relative flex shrink-0 items-center justify-center rounded-md text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent",
          className
        )}
      >
        <Bell />
        {unseen > 0 && (
          <span className="absolute top-0 right-0 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] leading-4 font-semibold text-white">
            {unseen > 99 ? "99+" : unseen}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="start"
          sideOffset={10}
          collisionPadding={8}
          aria-label="Notifications"
          className="z-50 flex max-h-[min(36rem,var(--radix-popover-content-available-height))] w-96 max-w-(--radix-popover-content-available-width) flex-col rounded-lg border bg-popover text-popover-foreground shadow-lg"
        >
          <h2 className="shrink-0 border-b px-4 py-3 text-sm font-semibold">
            Notifications
          </h2>
          <Latest
            feed={feed}
            onOpen={(item) => {
              if (!item.seen) markSeen(item.id);
              setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Latest({
  feed,
  onOpen,
}: {
  feed: Feed | null;
  onOpen: (item: FeedItem) => void;
}) {
  if (!feed) return <Message>Loading…</Message>;
  if (feed.status === "failed") {
    return <Message>Your Notifications couldn&apos;t be loaded.</Message>;
  }
  if (feed.status === "not-set-up") {
    return <Message>Notifications aren&apos;t set up here</Message>;
  }
  if (feed.items.length === 0) {
    return (
      <Message>
        Nothing yet. We&apos;ll let you know here when something happens.
      </Message>
    );
  }
  return (
    <ul className="overflow-y-auto">
      {feed.items.map((item) => (
        <li key={item.id}>
          <Row item={item} onOpen={() => onOpen(item)} />
        </li>
      ))}
    </ul>
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <p className="px-6 py-10 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

function Row({ item, onOpen }: { item: FeedItem; onOpen: () => void }) {
  const Icon = icons[item.type];
  return (
    <Link
      to={item.link}
      onClick={onOpen}
      className="group flex gap-3 px-4 py-3 text-sm hover:bg-accent"
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span
        className={cn("min-w-0 flex-1", item.seen && "text-muted-foreground")}
      >
        <Text text={item.text} />
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {formatRelativeTime(item.occurredAt)}
        </span>
        {/* Part of the row's link, so it adds no second tab stop. */}
        {!item.seen && item.button && (
          <span className="mt-2 inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground group-hover:bg-primary/90">
            {item.button}
          </span>
        )}
      </span>
      {!item.seen && (
        <span className="mt-1.5 size-2 shrink-0 rounded-full bg-blue-600">
          <span className="sr-only">New</span>
        </span>
      )}
    </Link>
  );
}

function Text({ text }: { text: NotificationText }) {
  return text.map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <strong key={index} className="font-medium">
        {part.strong}
      </strong>
    )
  );
}
