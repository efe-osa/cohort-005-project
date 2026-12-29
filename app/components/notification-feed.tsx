import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  Bell,
  BookOpen,
  Check,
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
import { toast } from "sonner";
import { useNotificationFeed } from "~/components/notification-state";
import { PushOffer, usePushOffer } from "~/components/push-offer";
import { usePush, type PushStatus } from "~/components/push-state";
import { NotificationType } from "~/db/schema";
import {
  fullPageLink,
  type FeedItem,
  type NotificationText,
  type Waiting,
} from "~/lib/notifications/feed";
import {
  EVERY_TYPE_OFF,
  NOTIFICATION_SETTINGS_LINK,
} from "~/lib/notifications/push";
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

// ─── Bell and popover ───

/** How many the popover shows. The full page has the rest. */
const LATEST = 10;

const countLabel = (count: number) => (count > 99 ? "99+" : count);

/** Shows nothing when nobody is signed in. */
export function NotificationBell({ className }: { className?: string }) {
  const state = useNotificationFeed();
  const push = usePush();
  const [open, setOpen] = useState(false);
  if (!state) return null;

  const { feed, items, tab, refresh } = state;
  const unseen = feed?.status === "ready" ? feed.unseen : 0;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        void refresh();
        void push?.refresh();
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
            {countLabel(unseen)}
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
          <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3 max-md:py-0 max-md:min-h-11">
            <h2 className="text-sm font-semibold">Notifications</h2>
            <MarkAllSeen className="text-xs font-medium text-muted-foreground hover:text-foreground max-md:min-h-11" />
          </div>
          <FeedTabs className="shrink-0 px-2" />
          <div className="min-h-0 overflow-y-auto max-md:overscroll-contain">
            <FeedContents onLeave={() => setOpen(false)}>
              {(shown) => (
                <ul>
                  {shown.slice(0, LATEST).map((item) => (
                    <li key={item.id}>
                      <NotificationRow
                        item={item}
                        time={formatRelativeTime(item.occurredAt)}
                        withButton
                        onOpen={() => setOpen(false)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </FeedContents>
          </div>
          <PushLine onOpen={() => setOpen(false)} />
          {items && items.length > 0 && (
            <Link
              to={fullPageLink(tab)}
              onClick={() => setOpen(false)}
              className="shrink-0 rounded-b-lg border-t py-2.5 text-center text-sm font-medium hover:bg-accent max-md:py-3"
            >
              More
            </Link>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const pushLines: Record<PushStatus, string | null> = {
  checking: null,
  failed: null,
  on: "Push is on in this browser",
  off: "Push is off in this browser",
  blocked: "Push is blocked in this browser",
  unsupported: "Push isn't available in this browser",
  "ios-unsupported": "Push isn't available on iPhone or iPad yet",
  "not-set-up": "Push isn't set up here",
};

/**
 * Whether push is on in this browser, or an offer for people with work to do in
 * Cadence. Links to the switch in Settings.
 */
function PushLine({ onOpen }: { onOpen: () => void }) {
  const push = usePush();
  const isOffered = usePushOffer(
    ({ area }) => area === "Teaching" || area === "Platform"
  );
  if (!push) return null;
  if (isOffered) {
    return (
      <PushOffer className="shrink-0 border-t px-4 py-3">
        <Link
          to={NOTIFICATION_SETTINGS_LINK}
          onClick={onOpen}
          className="flex items-center text-muted-foreground max-md:min-h-11 hover:text-foreground"
        >
          Get told on this device, even when Cadence is closed.
        </Link>
      </PushOffer>
    );
  }
  const everyTypeIsOff = push.choices.every(({ on }) => !on);
  const line =
    push.status === "on" && everyTypeIsOff
      ? EVERY_TYPE_OFF
      : pushLines[push.status];
  if (!line) return null;
  return (
    <Link
      to={NOTIFICATION_SETTINGS_LINK}
      onClick={onOpen}
      className="flex shrink-0 items-center border-t px-4 py-2 text-xs text-muted-foreground last:rounded-b-lg max-md:min-h-11 hover:bg-accent hover:text-foreground"
    >
      {line}
    </Link>
  );
}

// ─── Shared by the popover and the full page ───

/** The open tab's Notifications, or why there are none to show. */
export function FeedContents({
  children,
  onLeave,
}: {
  children: (items: FeedItem[]) => ReactNode;
  /** Called when a link in the empty feed is followed. */
  onLeave?: () => void;
}) {
  const state = useNotificationFeed();
  if (!state) return null;
  const { feed, items, failed } = state;

  if (feed?.status === "not-set-up") {
    return <Message>Notifications aren&apos;t set up here</Message>;
  }
  if (feed?.status === "failed") {
    return <Message>Your Notifications couldn&apos;t be loaded.</Message>;
  }
  if (!feed || (!items && !failed)) return <Message>Loading…</Message>;
  return (
    <>
      {failed && (
        <p
          role="status"
          className="border-b bg-muted px-4 py-2 text-xs text-muted-foreground"
        >
          Your latest Notifications couldn&apos;t be loaded.
        </p>
      )}
      {items?.length === 0 && (
        <Message>
          Nothing yet. We&apos;ll let you know here when something happens.
          {feed.waiting && (
            <Link
              to={waitingLinks[feed.waiting].to}
              onClick={onLeave}
              className="mt-3 block font-medium text-foreground underline underline-offset-4"
            >
              {waitingLinks[feed.waiting].text}
            </Link>
          )}
        </Message>
      )}
      {items && items.length > 0 && children(items)}
    </>
  );
}

const waitingLinks: Record<Waiting, { text: string; to: string }> = {
  "refund-requests": {
    text: "See the Refund Requests waiting for review",
    to: "/admin/refunds",
  },
  questions: {
    text: "See the Questions waiting for an answer",
    to: "/instructor/questions",
  },
};

function Message({ children }: { children: ReactNode }) {
  return (
    <div className="px-6 py-10 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/** Shows nothing for someone whose Notifications are all in one area. */
export function FeedTabs({ className }: { className?: string }) {
  const state = useNotificationFeed();
  const row = useRef<HTMLDivElement>(null);
  const tabs = state?.feed?.status === "ready" ? state.feed.tabs : [];
  const hasTabs = tabs.length > 0;

  // On a phone the open tab can be past the edge, for example after a reload.
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    // The popover gets its final width only after it opens.
    const observer = new ResizeObserver(() => showOpenTab(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, [state?.tab, hasTabs]);

  if (!state || !hasTabs) return null;
  return (
    <div
      ref={row}
      role="group"
      aria-label="Filter by area"
      className={cn(
        "flex border-b max-md:overflow-x-auto max-md:[scrollbar-width:none]",
        className
      )}
    >
      {tabs.map(({ tab, unseen }) => (
        <button
          key={tab}
          type="button"
          aria-pressed={tab === state.tab}
          onClick={() => state.chooseTab(tab)}
          className={cn(
            "-mb-px border-b-2 px-2 py-2 text-xs font-medium whitespace-nowrap max-md:mb-0 max-md:min-h-11 max-md:shrink-0 max-md:px-3",
            tab === state.tab
              ? "border-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          {tab}
          {unseen > 0 && (
            <span className="ml-1 text-muted-foreground">
              {countLabel(unseen)}
              <span className="sr-only"> new</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** Scrolls the row of tabs only, never the page around it. */
function showOpenTab(row: HTMLElement) {
  const open = row.querySelector('[aria-pressed="true"]');
  if (!open) return;
  const edges = row.getBoundingClientRect();
  const { left, right } = open.getBoundingClientRect();
  if (left < edges.left) row.scrollLeft -= edges.left - left;
  if (right > edges.right) row.scrollLeft += right - edges.right;
}

/** Covers the open tab. Shows nothing when it has nothing new. */
export function MarkAllSeen({ className }: { className?: string }) {
  const state = useNotificationFeed();
  if (state?.feed?.status !== "ready") return null;

  const { feed, tab, items, markAllSeen } = state;
  const unseen = feed.tabs.find((shown) => shown.tab === tab)?.unseen;
  const anyUnseen =
    (unseen ?? feed.unseen) > 0 || items?.some((item) => !item.seen);
  if (!items || !anyUnseen) return null;

  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        if (!(await markAllSeen())) toast.error("That didn't work. Try again.");
      }}
    >
      Mark all as seen
    </button>
  );
}

export function NotificationRow({
  item,
  time,
  withButton = false,
  onOpen,
}: {
  item: FeedItem;
  time: string;
  /** Show the next step, if it has one. */
  withButton?: boolean;
  onOpen?: () => void;
}) {
  const state = useNotificationFeed();
  const Icon = icons[item.type];

  function see() {
    if (!item.seen) void state?.markSeen(item.id);
  }

  async function tick() {
    if (await state?.markSeen(item.id)) return;
    toast.error("That didn't work. Try again.");
  }

  return (
    <div className="relative">
      <Link
        to={item.link}
        onClick={() => {
          see();
          onOpen?.();
        }}
        // The middle button opens a new tab, and doesn't count as a click.
        onAuxClick={(event) => {
          if (event.button === 1) see();
        }}
        className="group flex gap-3 py-3 pr-12 pl-4 text-sm hover:bg-accent"
      >
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span
          className={cn(
            "min-w-0 flex-1 max-md:wrap-break-word",
            item.seen && "text-muted-foreground"
          )}
        >
          <Text text={item.text} />
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {time}
          </span>
          {/* Part of the row's link, so it adds no second tab stop. */}
          {withButton && !item.seen && item.button && (
            <span className="mt-2 inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground group-hover:bg-primary/90">
              {item.button}
            </span>
          )}
        </span>
        {!item.seen && (
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-blue-600 max-md:absolute max-md:top-4.5 max-md:left-1.5 max-md:mt-0">
            <span className="sr-only">New</span>
          </span>
        )}
      </Link>
      {/* Beside the link, not in it: a link can't hold a button. */}
      {!item.seen && (
        <button
          type="button"
          aria-label="Mark as seen"
          title="Mark as seen"
          onClick={tick}
          className="absolute top-2 right-2 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:top-1 max-md:right-1 max-md:size-11"
        >
          <Check className="size-4 max-md:size-5" />
        </button>
      )}
    </div>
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
