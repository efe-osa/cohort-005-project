// PROTOTYPE, throwaway. Do not merge or promote: rewrite it properly instead.
//
// The feed chosen in "What does the in-app feed look like?" (bell, popover,
// tabs, full page), now fed by Knock through our own server.
// Run it with `npm run prototype:feed`, then open http://localhost:5199/courses
import { Popover } from "radix-ui";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Form, Link, useLocation } from "react-router";
import {
  Archive, Bell, BellOff, Check, CheckCheck, CircleCheck, CircleX,
  MessageCircleQuestion, Reply, Ticket, Undo2, UserCog,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { cn } from "~/lib/utils";
import type { Area, Feed, FeedItem } from "~/lib/prototype-knock.server";

type Tab = Area | "All";

const icons: Record<string, typeof Bell> = {
  reply: Reply,
  discussion: MessageCircleQuestion,
  "course-status": Archive,
  "refund-approved": CircleCheck,
  "refund-declined": CircleX,
  "seat-claimed": Ticket,
  "refund-requested": Undo2,
  "role-changed": UserCog,
};

/**
 * The next step for each type, where there is one. It names where the row
 * already goes. Seat claimed and Role changed need no action, so have none.
 */
const nextStep: Record<string, string> = {
  reply: "Reply",
  discussion: "Reply",
  "course-status": "Open course",
  "refund-approved": "View refund",
  "refund-declined": "Read full reason",
  "refund-requested": "Review request",
};

const POLL_MS = 5000;
const POPOVER_LIMIT = 10;

function ago(at: string, now: number) {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d`;
  return `${Math.floor(minutes / 10080)}w`;
}

function dayLabel(at: string, now: number) {
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000
  );
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return days < 7 ? "This week" : "Older";
}

/* ----------------------------------------------------------------- state */

const FeedContext = createContext<ReturnType<typeof useFeedState> | null>(null);

function useFeed() {
  const feed = useContext(FeedContext);
  if (!feed) throw new Error("Feed prototype context missing");
  return feed;
}

const empty: Feed = { items: [], unseen: 0, tabs: [], next: null, ms: 0 };

async function fetchFeed(tab: Tab, after?: string) {
  const search = new URLSearchParams({ area: tab, ...(after ? { after } : {}) });
  const response = await fetch(`/prototype/feed?${search}`);
  if (!response.ok) throw new Error(`Feed failed: ${response.status}`);
  return (await response.json()) as Feed & { userId: number };
}

function useFeedState(userId: number, initial: Feed | null) {
  const [tab, setTab] = useState<Tab>("All");
  const [feed, setFeed] = useState<Feed | null>(initial);
  const [older, setOlder] = useState<{ items: FeedItem[]; next: string | null } | null>(null);
  // Ticks show at once; Knock's own answer catches up on the next read.
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  async function reload(next: Tab = tab) {
    try {
      const fresh = await fetchFeed(next);
      if (fresh.userId !== userId) return; // switched user while this was loading
      setFeed(fresh);
      setNow(Date.now());
      setError(fresh.error ?? null);
    } catch {
      setError("Notifications aren't available right now.");
    }
  }

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      if (document.visibilityState === "visible") await reload(tab);
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    }
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [userId, tab]);

  async function send(body: Record<string, string>) {
    const response = await fetch("/prototype/feed", { method: "POST", body: new URLSearchParams(body) });
    if (!response.ok) setError(`That didn't work (${response.status}).`);
    await reload();
  }

  const current = feed ?? empty;
  const seenHere = (i: FeedItem) => i.seen || ticked.has(i.id);
  const pending = current.items.filter((i) => !i.seen && ticked.has(i.id));
  const known = new Set(current.items.map((i) => i.id));

  return {
    tab,
    setTab(next: Tab) {
      setTab(next);
      setOlder(null);
    },
    loading: feed === null,
    error,
    now,
    ms: current.ms,
    items: [...current.items, ...(older?.items ?? []).filter((i) => !known.has(i.id))].map((i) => ({
      ...i,
      seen: seenHere(i),
    })),
    unseen: Math.max(0, current.unseen - pending.length),
    tabs: current.tabs.map((t) => ({
      ...t,
      unseen: Math.max(0, t.unseen - pending.filter((i) => i.area === t.area).length),
    })),
    next: older ? older.next : current.next,
    async loadOlder() {
      const after = older ? older.next : current.next;
      if (!after) return;
      const more = await fetchFeed(tab, after);
      setOlder({ items: [...(older?.items ?? []), ...more.items], next: more.next });
    },
    markSeen(id: string) {
      setTicked((all) => new Set(all).add(id));
      void send({ intent: "seen", id });
    },
    markAllSeen() {
      setTicked((all) => new Set([...all, ...current.items.map((i) => i.id), ...(older?.items ?? []).map((i) => i.id)]));
      void send({ intent: "all-seen", area: tab });
    },
    sendSample: (howMany: "one" | "set") => send({ intent: "send", howMany }),
  };
}

export function FeedPrototypeProvider({ userId, initial, children }: { userId: number; initial: Feed | null; children: ReactNode }) {
  return <FeedContext.Provider value={useFeedState(userId, initial)}>{children}</FeedContext.Provider>;
}

/* ----------------------------------------------------------------- parts */

const countLabel = (n: number) => (n > 99 ? "99+" : String(n));

/** Tabs are only for someone whose Notifications span several areas. */
function useTabs() {
  const { tabs, tab, unseen } = useFeed();
  const areas = tabs.filter((t) => t.area !== "Account");
  return { areas, unseenShown: tab === "All" ? unseen : (tabs.find((t) => t.area === tab)?.unseen ?? 0) };
}

function FeedTabs({ compact = false }: { compact?: boolean }) {
  const { tab, setTab, unseen } = useFeed();
  const { areas } = useTabs();
  if (areas.length < 2) return null;
  return (
    <div className={cn("flex border-b", compact ? "shrink-0 overflow-x-auto px-2" : "mb-6 gap-1")}>
      {[{ area: "All" as Tab, unseen }, ...areas].map((t) => (
        <button
          key={t.area}
          onClick={() => setTab(t.area)}
          aria-pressed={tab === t.area}
          className={cn(
            "border-b-2 font-medium",
            compact ? "px-2 py-2 text-xs" : "-mb-px px-3 py-2 text-sm",
            tab === t.area ? "border-primary" : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          {t.area}
          {t.unseen > 0 && <span className="ml-1 text-xs text-muted-foreground">{t.unseen}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * Built here from the event's data, not from the HTML Knock returns: Knock
 * doesn't escape values, so a name containing markup would run in this page.
 */
function Text({ item: { kind, data: d } }: { item: FeedItem }) {
  switch (kind) {
    case "reply":
      return <><b>{d.who}</b> replied to your discussion on <b>{d.lesson}</b></>;
    case "discussion":
      return <><b>{d.who}</b> started a discussion on <b>{d.lesson}</b> in {d.course}</>;
    case "course-status":
      return <><b>{d.course}</b> was changed from {d.from} to {d.status} by a Platform Admin</>;
    case "refund-approved":
      return <>Your refund request for <b>{d.course}</b> was approved. We&apos;re processing your refund of {d.amount}.</>;
    case "refund-declined":
      return <>Your refund request for <b>{d.course}</b> was declined. Reason: {d.reason}</>;
    case "seat-claimed":
      return <><b>{d.who}</b> claimed a seat in <b>{d.course}</b>. {d.claimed} of 10 claimed.</>;
    case "refund-requested":
      return <><b>{d.who}</b> asked for a refund of {d.amount} for <b>{d.course}</b></>;
    case "role-changed":
      return <>Your role is now <b>{d.role}</b></>;
    default:
      return <>Something happened in Cadence</>;
  }
}

export function FeedBell() {
  const { items, unseen, markSeen, markAllSeen, loading, error, now } = useFeed();
  const { unseenShown } = useTabs();
  const [open, setOpen] = useState(false);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={`Notifications, ${unseen} new`}
        className="relative ml-auto rounded-md p-2 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent"
      >
        <Bell className="size-4" />
        {unseen > 0 && (
          <span className="absolute -right-1 -top-0.5 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] font-semibold leading-4 text-white">
            {countLabel(unseen)}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="start"
          sideOffset={16}
          collisionPadding={12}
          className="z-40 flex max-h-[min(36rem,80vh)] w-96 flex-col rounded-lg border bg-popover text-popover-foreground shadow-lg"
        >
          <div className="flex items-center justify-between border-b px-4 py-3 text-sm font-semibold">
            Notifications
            {unseenShown > 0 && (
              <button onClick={markAllSeen} className="text-xs font-medium text-muted-foreground hover:text-foreground">
                Mark all as seen
              </button>
            )}
          </div>
          <FeedTabs compact />
          {items.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-muted-foreground">
              {error ?? (loading ? "Loading…" : "Nothing yet. We'll let you know here when something happens.")}
            </div>
          ) : (
            <ul className="overflow-y-auto">
              {items.slice(0, POPOVER_LIMIT).map((item) => {
                const Icon = icons[item.kind] ?? Bell;
                return (
                  <li key={item.id} className="relative">
                    <Link
                      to={item.to}
                      onClick={() => {
                        if (!item.seen) markSeen(item.id);
                        setOpen(false);
                      }}
                      className="group flex gap-3 px-4 py-3 pr-12 text-sm hover:bg-accent"
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className={cn("flex-1 [&_b]:font-medium", item.seen && "text-muted-foreground")}>
                        <Text item={item} />
                        <span className="mt-0.5 block text-xs text-muted-foreground">{ago(item.at, now)}</span>
                        {/* Part of the row's link, so it adds no second tab stop. */}
                        {!item.seen && nextStep[item.kind] && (
                          <span className="mt-2 inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground group-hover:bg-primary/90">
                            {nextStep[item.kind]}
                          </span>
                        )}
                      </span>
                      {!item.seen && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-blue-600" />}
                    </Link>
                    {!item.seen && (
                      <button
                        onClick={() => markSeen(item.id)}
                        aria-label="Mark as seen"
                        title="Mark as seen"
                        className="absolute right-3 top-2.5 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Check className="size-4" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {items.length > 0 && (
            <Link to="/notifications" onClick={() => setOpen(false)} className="border-t py-2.5 text-center text-sm font-medium hover:bg-accent">
              More
            </Link>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function FeedPage() {
  const { items, tab, unseen, markSeen, markAllSeen, next, loadOlder, loading, error, now } = useFeed();
  const { areas, unseenShown } = useTabs();
  const days = [...new Set(items.map((i) => dayLabel(i.at, now)))];

  return (
    <div className="mx-auto max-w-4xl p-6 pb-32 lg:p-8 lg:pb-32">
      <div className="mb-6 flex items-end justify-between">
        <div>
          <h1 className="text-3xl font-bold">Notifications</h1>
          <p className="mt-1 text-muted-foreground">
            {error ?? (loading ? "Loading…" : unseen === 0 ? "You're all caught up." : `${unseen} you haven't opened yet.`)}
          </p>
        </div>
        {unseenShown > 0 && (
          <Button variant="outline" size="sm" onClick={markAllSeen}>
            <CheckCheck className="size-4" />
            Mark all as seen
          </Button>
        )}
      </div>
      <FeedTabs />
      {items.length === 0 && !loading && !error && (
        <Card className="items-center py-16 text-center">
          <BellOff className="size-10 text-muted-foreground" />
          <div>
            <p className="font-medium">No Notifications yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Replies, refund decisions and other updates will appear here.
            </p>
          </div>
        </Card>
      )}
      {days.map((day) => (
        <section key={day} className="mb-6">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{day}</h2>
          <div className="divide-y rounded-lg border">
            {items.filter((i) => dayLabel(i.at, now) === day).map((item) => {
              const Icon = icons[item.kind] ?? Bell;
              return (
                <div key={item.id} className={cn("group flex items-start gap-4 px-4 py-3", !item.seen && "bg-blue-50 dark:bg-blue-950/30")}>
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <Link
                    to={item.to}
                    onClick={() => !item.seen && markSeen(item.id)}
                    className={cn("flex-1 text-sm hover:underline [&_b]:font-medium", item.seen && "text-muted-foreground")}
                  >
                    <Text item={item} />
                  </Link>
                  {!item.seen && (
                    <button
                      onClick={() => markSeen(item.id)}
                      aria-label="Mark as seen"
                      title="Mark as seen"
                      className="text-muted-foreground opacity-0 hover:text-foreground focus:opacity-100 group-hover:opacity-100"
                    >
                      <Check className="size-4" />
                    </button>
                  )}
                  {tab === "All" && areas.length > 1 && item.area !== "Account" && (
                    <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{item.area}</span>
                  )}
                  <span className="w-8 text-right text-xs leading-5 text-muted-foreground">{ago(item.at, now)}</span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      {next && (
        <Button variant="outline" size="sm" onClick={loadOlder}>Show older</Button>
      )}
    </div>
  );
}

/* ------------------------------------------------------- prototype panel */

const people = [
  { id: 5, label: "Learner" },
  { id: 2, label: "Instructor" },
  { id: 1, label: "Platform Admin" },
  { id: 11, label: "Team Admin" },
  { id: 3, label: "Several roles" },
];

export function PrototypeSwitcher({ userId }: { userId: number }) {
  const { unseen, items, ms, error, sendSample } = useFeed();
  const [sending, setSending] = useState(false);
  const location = useLocation();
  if (import.meta.env.PROD) return null;
  // Pages like /team 404 for the next person, so land somewhere everyone can open.
  const landing = location.pathname === "/notifications" ? "/notifications" : "/courses";
  const send = async (howMany: "one" | "set") => {
    setSending(true);
    await sendSample(howMany);
    setSending(false);
  };
  return (
    <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 space-y-1.5 rounded-2xl bg-black px-4 py-2.5 text-xs text-white shadow-2xl ring-2 ring-yellow-300">
      <Form method="post" action={`/api/switch-user?redirectTo=${landing}`} className="flex justify-center gap-1">
        {people.map((p) => (
          <button key={p.id} name="userId" value={p.id} className={cn("rounded-full px-2 py-0.5", p.id === userId ? "bg-yellow-300 text-black" : "text-white/70 hover:text-white")}>
            {p.label}
          </button>
        ))}
      </Form>
      {userId > 0 && (
        <div className="flex items-center justify-center gap-2">
          <button disabled={sending} onClick={() => send("one")} className="rounded-full border border-white/40 px-2 py-0.5 hover:bg-white/10 disabled:opacity-50">Send one through Knock</button>
          <button disabled={sending} onClick={() => send("set")} className="rounded-full border border-white/40 px-2 py-0.5 hover:bg-white/10 disabled:opacity-50">Send a set</button>
          <span className="tabular-nums text-white/60">{error ?? `${unseen} unseen / ${items.length} loaded, ${ms}ms`}</span>
        </div>
      )}
    </div>
  );
}
