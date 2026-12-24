// PROTOTYPE, throwaway. Do not merge or promote: rewrite it properly instead.
//
// Question (wayfinder ticket #10): what does the in-app Notification feed look
// like, and how does it behave inside Cadence's existing layout?
//
// Variants on every page of the app layout, switchable via `?variant=`:
//   A  Bell + popover   flat list, opening the feed marks everything seen
//   B  Full page        nav item, tabs by area, seen one at a time by opening it
//   C  Docked column    unseen only, grouped by area, stays open as you navigate
//   D  CHOSEN           A's bell and popover, with B's rule for "seen", B's
//                       tabs, and a "More" button that opens B's full page
//
// All data is made up and lives in memory. Nothing is saved.
import { Popover } from "radix-ui";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Form,
  Link,
  NavLink,
  useLocation,
  useNavigate,
} from "react-router";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CircleCheck,
  CircleX,
  MessageCircleQuestion,
  Reply,
  Ticket,
  Undo2,
  UserCog,
  X,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { cn } from "~/lib/utils";

/* ------------------------------------------------------------------ data */

type Kind =
  | "reply"
  | "question"
  | "refund-approved"
  | "refund-declined"
  | "refund-requested"
  | "seat-claimed"
  | "course-status"
  | "role-changed";

type Area = "Learning" | "Teaching" | "Purchases" | "Team" | "Platform" | "Account";

interface FeedItem {
  id: number;
  kind: Kind;
  text: ReactNode;
  to: string;
  minutesAgo: number;
  seen: boolean;
}

const kinds: Record<Kind, { area: Area; icon: typeof Bell }> = {
  reply: { area: "Learning", icon: Reply },
  question: { area: "Teaching", icon: MessageCircleQuestion },
  "course-status": { area: "Teaching", icon: Archive },
  "refund-approved": { area: "Purchases", icon: CircleCheck },
  "refund-declined": { area: "Purchases", icon: CircleX },
  "seat-claimed": { area: "Team", icon: Ticket },
  "refund-requested": { area: "Platform", icon: Undo2 },
  "role-changed": { area: "Account", icon: UserCog },
};

const areaOrder: Area[] = [
  "Platform",
  "Teaching",
  "Learning",
  "Team",
  "Purchases",
  "Account",
];

const TS = "Introduction to TypeScript";
const API = "Building REST APIs with Node.js";
const TW = "Design Systems with Tailwind";
const VIS = "Practical Data Visualisation";

const lesson = {
  ts: "/courses/introduction-to-typescript/lessons/1",
  api: "/courses/building-rest-apis-with-nodejs/lessons/20",
  tw: "/courses/design-systems-with-tailwind/lessons/40",
  vis: "/courses/practical-data-visualisation/lessons/49",
};

const HOUR = 60;
const DAY = 24 * HOUR;

type Seed = [Kind, ReactNode, string, number, boolean];

const reply = (who: string, title: string, to: string, ago: number, seen: boolean): Seed => [
  "reply",
  <>
    <b>{who}</b> replied to your comment on <b>{title}</b>
  </>,
  to,
  ago,
  seen,
];
const question = (
  who: string,
  title: string,
  course: string,
  to: string,
  ago: number,
  seen: boolean
): Seed => [
  "question",
  <>
    <b>{who}</b> asked a question on <b>{title}</b> in {course}
  </>,
  to,
  ago,
  seen,
];
const refundRequested = (who: string, amount: string, course: string, ago: number, seen: boolean): Seed => [
  "refund-requested",
  <>
    <b>{who}</b> asked for a refund of {amount} for <b>{course}</b>
  </>,
  "/admin/refunds",
  ago,
  seen,
];
const seat = (who: string, course: string, n: number, ago: number, seen: boolean): Seed => [
  "seat-claimed",
  <>
    <b>{who}</b> claimed a seat in <b>{course}</b>. {n} of 10 claimed.
  </>,
  "/team",
  ago,
  seen,
];
const approved = (course: string, ago: number, seen: boolean): Seed => [
  "refund-approved",
  <>
    Your refund request for <b>{course}</b> was approved. We&apos;re processing
    your refund of $49.
  </>,
  "/settings",
  ago,
  seen,
];
const declined = (course: string, ago: number, seen: boolean): Seed => [
  "refund-declined",
  <>
    Your refund request for <b>{course}</b> was declined. Reason: You&apos;ve
    finished 14 of the 20 lessons, which is past the halfway point where we can
    still offer a refund. If something in the course isn&apos;t wor…
  </>,
  "/settings",
  ago,
  seen,
];
const status = (course: string, from: string, to: string, ago: number, seen: boolean): Seed => [
  "course-status",
  <>
    <b>{course}</b> was changed from {from} to {to} by a Platform Admin
  </>,
  "/instructor",
  ago,
  seen,
];

/** One set per DevUI user, so the feed fits whoever is signed in. */
const seeds: Record<number, Seed[]> = {
  // Emma, Learner and Buyer
  5: [
    reply("Sarah Chen", "What is TypeScript?", lesson.ts, 12, false),
    declined(API, 3 * HOUR, false),
    reply("James Park", "What is a REST API?", lesson.api, DAY + 2 * HOUR, false),
    approved(TW, 6 * DAY, true),
    reply("Marcus Johnson", "What is a REST API?", lesson.api, 9 * DAY, true),
  ],
  // Sarah, instructor
  2: [
    question("Emma Wilson", "What is TypeScript?", TS, lesson.ts, 4, false),
    question("Liam Thompson", "Primitive Types", TS, lesson.ts, 50, false),
    status(TW, "Published", "Archived", 5 * HOUR, false),
    question("Ava Nakamura", "What a Design System Is For", TW, lesson.tw, DAY + HOUR, true),
    question("Olivia Martinez", "Arrays and Tuples", TS, lesson.ts, 4 * DAY, true),
    ["role-changed", <>Your role is now <b>Instructor</b></>, "/instructor", 40 * DAY, true],
  ],
  // Alex, Platform Admin
  1: [
    refundRequested("Emma Wilson", "$49", API, 8, false),
    refundRequested("Bossy McBossface", "$490", TS, 2 * HOUR, false),
    refundRequested("Noah Blackwood", "$29", VIS, DAY + 3 * HOUR, false),
    refundRequested("Zara Haddad", "$49", TW, 3 * DAY, true),
    refundRequested("Felix Andersen", "$49", TS, 8 * DAY, true),
  ],
  // Ava, Team Admin and Learner
  11: [
    seat("Felix Andersen", TS, 7, 20, false),
    seat("Zara Haddad", TS, 6, 35, false),
    reply("Sarah Chen", "What a Design System Is For", lesson.tw, 4 * HOUR, false),
    seat("Lucas Moreau", TS, 5, DAY + HOUR, true),
    seat("Mia Lindqvist", TS, 4, 2 * DAY, true),
  ],
  // Marcus, everything at once: instructor, Learner, Buyer and Team Admin
  3: [
    question("Emma Wilson", "What is a REST API?", API, lesson.api, 6, false),
    seat("Nina Kowalski", TW, 3, 18, false),
    reply("Sarah Chen", "What is TypeScript?", lesson.ts, 55, false),
    declined(TS, 3 * HOUR, false),
    question("James Park", "Encodings and What They Say", VIS, lesson.vis, 7 * HOUR, false),
    seat("Omar Rahman", TW, 2, DAY + HOUR, false),
    status(VIS, "Draft", "Published", DAY + 4 * HOUR, true),
    reply("Sarah Chen", "Arrays and Tuples", lesson.ts, 3 * DAY, true),
    approved(TW, 5 * DAY, true),
    ["role-changed", <>Your role is now <b>Instructor</b></>, "/instructor", 60 * DAY, true],
  ],
};

const people = [
  { id: 5, label: "Learner" },
  { id: 2, label: "Instructor" },
  { id: 1, label: "Platform Admin" },
  { id: 11, label: "Team Admin" },
  { id: 3, label: "Several roles" },
];

type Volume = "normal" | "empty" | "busy";

function buildFeed(userId: number, volume: Volume): FeedItem[] {
  if (volume === "empty") return [];
  const base = seeds[userId] ?? [];
  const rows = volume === "normal" ? base : Array.from({ length: 60 }, (_, i) => {
    const [kind, text, to] = base[i % Math.max(base.length, 1)] ?? seeds[5][0];
    return [kind, text, to, 3 + i * 47, i >= 43] as Seed;
  });
  return rows.map(([kind, text, to, minutesAgo, seen], i) => ({
    id: i + 1, kind, text, to, minutesAgo, seen,
  }));
}

function ago(minutes: number) {
  if (minutes < 1) return "now";
  if (minutes < HOUR) return `${minutes}m`;
  if (minutes < DAY) return `${Math.floor(minutes / HOUR)}h`;
  if (minutes < 7 * DAY) return `${Math.floor(minutes / DAY)}d`;
  return `${Math.floor(minutes / (7 * DAY))}w`;
}

function dayLabel(minutes: number) {
  if (minutes < 12 * HOUR) return "Today";
  if (minutes < DAY + 12 * HOUR) return "Yesterday";
  if (minutes < 7 * DAY) return "This week";
  return "Older";
}

/* ----------------------------------------------------------------- state */

const variants = {
  A: "Bell + popover",
  B: "Full page",
  C: "Docked column",
  D: "Chosen: popover + page",
} as const;
type VariantKey = keyof typeof variants;
const variantKeys = Object.keys(variants) as VariantKey[];

const FeedContext = createContext<ReturnType<typeof useFeedState> | null>(null);

function useFeed() {
  const feed = useContext(FeedContext);
  if (!feed) throw new Error("Feed prototype context missing");
  return feed;
}

function useFeedState(userId: number) {
  const location = useLocation();
  const navigate = useNavigate();
  const param = new URLSearchParams(location.search).get("variant");
  const [variant, setVariantState] = useState<VariantKey>(
    variantKeys.includes(param as VariantKey) ? (param as VariantKey) : "A"
  );
  const [volume, setVolumeState] = useState<Volume>("normal");
  const [items, setItems] = useState(() => buildFeed(userId, "normal"));
  const [docked, setDocked] = useState(true);
  const [tab, setTab] = useState<Area | "All">("All");
  const nextId = useRef(1000);

  // Switching user in the DevUI panel gives you that person's feed.
  useEffect(() => {
    setItems(buildFeed(userId, volume));
    setTab("All");
  }, [userId]);

  // Keep ?variant= in the URL as you click around the app.
  useEffect(() => {
    if (param === variant) return;
    const search = new URLSearchParams(location.search);
    search.set("variant", variant);
    navigate({ pathname: location.pathname, search: `?${search}`, hash: location.hash }, { replace: true });
  }, [param, variant, location.pathname]);

  return {
    variant,
    setVariant(next: VariantKey) {
      setVariantState(next);
      if (next !== "B" && next !== "D" && location.pathname === "/notifications") navigate(`/courses?variant=${next}`);
    },
    volume,
    setVolume(next: Volume) {
      setVolumeState(next);
      setItems(buildFeed(userId, next));
    },
    docked,
    setDocked,
    tab,
    setTab,
    items,
    unseen: items.filter((i) => !i.seen).length,
    markSeen: (id: number) =>
      setItems((all) => all.map((i) => (i.id === id ? { ...i, seen: true } : i))),
    // In a tab, "Mark all as seen" covers that tab only.
    markAllSeen: (area: Area | "All" = "All") =>
      setItems((all) =>
        all.map((i) => (area === "All" || kinds[i.kind].area === area ? { ...i, seen: true } : i))
      ),
    arrive() {
      const [kind, text, to] = (seeds[userId] ?? seeds[5])[0];
      setItems((all) => [
        { id: nextId.current++, kind, text, to, minutesAgo: 0, seen: false },
        ...all,
      ]);
    },
  };
}

export function FeedPrototypeProvider({ userId, children }: { userId: number; children: ReactNode }) {
  const feed = useFeedState(userId);
  return <FeedContext.Provider value={feed}>{children}</FeedContext.Provider>;
}

const countLabel = (n: number) => (n > 99 ? "99+" : String(n));

/** Only for someone whose Notifications span several areas. Account shows under All. */
function useTabs() {
  const { items, tab, setTab } = useFeed();
  const areas = areaOrder.filter(
    (a) => a !== "Account" && items.some((i) => kinds[i.kind].area === a)
  );
  const active = tab !== "All" && !areas.includes(tab) ? "All" : tab;
  const shown = items.filter((i) => active === "All" || kinds[i.kind].area === active);
  return { areas, active, shown, setTab, unseenShown: shown.filter((i) => !i.seen).length };
}

function FeedTabs({ compact = false }: { compact?: boolean }) {
  const { items } = useFeed();
  const { areas, active, setTab } = useTabs();
  if (areas.length < 2) return null;
  return (
    <div className={cn("flex border-b", compact ? "shrink-0 overflow-x-auto px-2" : "mb-6 gap-1")}>
      {(["All", ...areas] as const).map((a) => {
        const n = items.filter((i) => !i.seen && (a === "All" || kinds[i.kind].area === a)).length;
        return (
          <button
            key={a}
            onClick={() => setTab(a)}
            aria-pressed={active === a}
            className={cn(
              "border-b-2 font-medium",
              compact ? "px-2 py-2 text-xs" : "-mb-px px-3 py-2 text-sm",
              active === a
                ? "border-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {a}
            {n > 0 && <span className="ml-1 text-xs text-muted-foreground">{n}</span>}
          </button>
        );
      })}
    </div>
  );
}

const POPOVER_LIMIT = 10;

/* -------------------------------------------------- A: bell and popover */

export function VariantABell() {
  const { variant, items, unseen, markSeen, markAllSeen } = useFeed();
  const chosen = variant === "D";
  const { shown, active, unseenShown } = useTabs();
  const rows = chosen ? shown.slice(0, POPOVER_LIMIT) : items;
  const [open, setOpen] = useState(false);
  // Remember what was new when it opened, so the dots survive until it closes.
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  if (variant !== "A" && !chosen) return null;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next && !chosen) {
          setFresh(new Set(items.filter((i) => !i.seen).map((i) => i.id)));
          markAllSeen();
        }
        setOpen(next);
      }}
    >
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
            {chosen && unseenShown > 0 && (
              <button onClick={() => markAllSeen(active)} className="text-xs font-medium text-muted-foreground hover:text-foreground">
                Mark all as seen
              </button>
            )}
          </div>
          {chosen && <FeedTabs compact />}
          {items.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-muted-foreground">
              Nothing yet. We&apos;ll let you know here when something happens.
            </div>
          ) : (
            <ul className="overflow-y-auto">
              {rows.map((item) => {
                const Icon = kinds[item.kind].icon;
                const isFresh = (!chosen && fresh.has(item.id)) || !item.seen;
                return (
                  <li key={item.id} className="relative">
                    <Link
                      to={item.to}
                      onClick={() => {
                        if (chosen) markSeen(item.id);
                        setOpen(false);
                      }}
                      className={cn("flex gap-3 px-4 py-3 text-sm hover:bg-accent", chosen && "pr-12")}
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className={cn("flex-1 [&_b]:font-medium", !isFresh && "text-muted-foreground")}>
                        {item.text}
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {ago(item.minutesAgo)}
                        </span>
                      </span>
                      {isFresh && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-blue-600" />}
                    </Link>
                    {chosen && !item.seen && (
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
          {chosen && items.length > 0 && (
            <Link
              to="/notifications?variant=D"
              onClick={() => setOpen(false)}
              className="border-t py-2.5 text-center text-sm font-medium hover:bg-accent"
            >
              More
            </Link>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/* ---------------------------------------------------------- B: full page */

export function VariantBNavItem() {
  const { variant, unseen } = useFeed();
  if (variant !== "B") return null;
  return (
    <NavLink
      to="/notifications"
      className={({ isActive }) =>
        cn(
          "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
          isActive
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        )
      }
    >
      <Bell className="size-4" />
      Notifications
      {unseen > 0 && (
        <span className="ml-auto rounded-full bg-primary px-2 text-xs leading-5 text-primary-foreground">
          {countLabel(unseen)}
        </span>
      )}
    </NavLink>
  );
}

export function VariantBPage() {
  const { unseen, markSeen, markAllSeen } = useFeed();
  const { areas, active, shown, unseenShown } = useTabs();
  const days = [...new Set(shown.map((i) => dayLabel(i.minutesAgo)))];

  return (
    <div className="mx-auto max-w-4xl p-6 pb-32 lg:p-8 lg:pb-32">
      <div className="mb-6 flex items-end justify-between">
        <div>
          <h1 className="text-3xl font-bold">Notifications</h1>
          <p className="mt-1 text-muted-foreground">
            {unseen === 0 ? "You're all caught up." : `${unseen} you haven't opened yet.`}
          </p>
        </div>
        {unseenShown > 0 && (
          <Button variant="outline" size="sm" onClick={() => markAllSeen(active)}>
            <CheckCheck className="size-4" />
            Mark all as seen
          </Button>
        )}
      </div>

      <FeedTabs />

      {shown.length === 0 && (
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
            {shown.filter((i) => dayLabel(i.minutesAgo) === day).map((item) => {
              const { icon: Icon, area } = kinds[item.kind];
              return (
                <div
                  key={item.id}
                  className={cn("group flex items-start gap-4 px-4 py-3", !item.seen && "bg-blue-50 dark:bg-blue-950/30")}
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <Link
                    to={item.to}
                    onClick={() => markSeen(item.id)}
                    className={cn("flex-1 text-sm hover:underline", item.seen && "text-muted-foreground")}
                  >
                    {item.text}
                  </Link>
                  {!item.seen && (
                    <button
                      onClick={() => markSeen(item.id)}
                      title="Mark as seen"
                      className="text-muted-foreground opacity-0 hover:text-foreground focus:opacity-100 group-hover:opacity-100"
                    >
                      <Check className="size-4" />
                    </button>
                  )}
                  {active === "All" && areas.length > 1 && (
                    <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{area}</span>
                  )}
                  <span className="w-8 text-right text-xs leading-5 text-muted-foreground">{ago(item.minutesAgo)}</span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/* ------------------------------------------------------ C: docked column */

export function VariantCToggle() {
  const { variant, unseen, docked, setDocked } = useFeed();
  if (variant !== "C") return null;
  return (
    <button
      onClick={() => setDocked(!docked)}
      aria-expanded={docked}
      className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
    >
      <span className="relative">
        <Bell className="size-4" />
        {unseen > 0 && <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-destructive" />}
      </span>
      {unseen > 0 ? `${countLabel(unseen)} new` : "Nothing new"}
    </button>
  );
}

export function VariantCColumn() {
  const { variant, items, docked, setDocked, markSeen } = useFeed();
  const [showEarlier, setShowEarlier] = useState(false);
  if (variant !== "C" || !docked) return null;
  const waiting = items.filter((i) => !i.seen);
  const earlier = items.filter((i) => i.seen);

  return (
    <section
      aria-label="Notifications"
      className="flex h-screen w-80 shrink-0 flex-col border-r bg-muted/30"
    >
      <header className="flex h-14 shrink-0 items-center justify-between border-b px-4">
        <span className="text-sm font-semibold">Waiting for you</span>
        <button onClick={() => setDocked(false)} title="Hide" className="text-muted-foreground hover:text-foreground">
          <X className="size-4" />
        </button>
      </header>
      <div className="flex-1 space-y-5 overflow-y-auto p-3 pb-24">
        {waiting.length === 0 && (
          <div className="px-4 py-12 text-center">
            <CircleCheck className="mx-auto mb-3 size-8 text-green-600" />
            <p className="text-sm font-medium">Nothing waiting</p>
          </div>
        )}
        {areaOrder.map((area) => {
          const rows = waiting.filter((i) => kinds[i.kind].area === area);
          if (rows.length === 0) return null;
          return (
            <div key={area}>
              <div className="mb-2 flex justify-between px-1 text-xs font-semibold text-muted-foreground">
                {area}
                <span>{rows.length}</span>
              </div>
              <div className="space-y-2">
                {rows.map((item) => (
                  <Card key={item.id} className="group relative gap-0 p-0 shadow-none">
                    <Link
                      to={item.to}
                      onClick={() => markSeen(item.id)}
                      className="block p-3 pr-9 text-sm hover:bg-accent"
                    >
                      {item.text}
                      <span className="mt-1 block text-xs text-muted-foreground">{ago(item.minutesAgo)}</span>
                    </Link>
                    <button
                      onClick={() => markSeen(item.id)}
                      title="Done"
                      className="absolute right-2 top-2.5 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <Check className="size-4" />
                    </button>
                  </Card>
                ))}
              </div>
            </div>
          );
        })}
        {earlier.length > 0 && (
          <div className="border-t pt-3">
            <button
              onClick={() => setShowEarlier(!showEarlier)}
              className="px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {showEarlier ? "Hide" : "Show"} {earlier.length} earlier
            </button>
            {showEarlier && (
              <ul className="mt-2 space-y-2 px-1">
                {earlier.map((item) => (
                  <li key={item.id} className="text-xs text-muted-foreground">
                    <Link to={item.to} className="hover:underline">{item.text}</Link> · {ago(item.minutesAgo)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------- switcher */

export function PrototypeSwitcher({ userId }: { userId: number }) {
  const { variant, setVariant, volume, setVolume, arrive, items, unseen } = useFeed();
  const location = useLocation();
  const step = (by: number) =>
    setVariant(variantKeys[(variantKeys.indexOf(variant) + by + variantKeys.length) % variantKeys.length]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (import.meta.env.PROD) return null;

  // Pages like /team 404 for the next person, so land somewhere everyone can open.
  const landing = `${location.pathname === "/notifications" ? "/notifications" : "/courses"}?variant=${variant}`;
  const pill = (on: boolean) =>
    cn("rounded-full px-2 py-0.5", on ? "bg-yellow-300 text-black" : "text-white/70 hover:text-white");

  return (
    <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 space-y-1.5 rounded-2xl bg-black px-4 py-2.5 text-xs text-white shadow-2xl ring-2 ring-yellow-300">
      <div className="flex items-center justify-center gap-3 text-sm font-semibold">
        <button onClick={() => step(-1)} aria-label="Previous variant"><ArrowLeft className="size-4" /></button>
        <span className="w-44 text-center">{variant} ({variants[variant]})</span>
        <button onClick={() => step(1)} aria-label="Next variant"><ArrowRight className="size-4" /></button>
      </div>
      <Form method="post" action={`/api/switch-user?redirectTo=${encodeURIComponent(landing)}`} className="flex justify-center gap-1">
        {people.map((p) => (
          <button key={p.id} name="userId" value={p.id} className={pill(p.id === userId)}>{p.label}</button>
        ))}
      </Form>
      <div className="flex items-center justify-center gap-1">
        {(["normal", "empty", "busy"] as const).map((v) => (
          <button key={v} onClick={() => setVolume(v)} className={cn(pill(v === volume), "capitalize")}>{v}</button>
        ))}
        <span className="mx-1 text-white/30">|</span>
        <button onClick={arrive} className="rounded-full border border-white/40 px-2 py-0.5 hover:bg-white/10">+ one arrives</button>
        <span className="ml-2 tabular-nums text-white/60">{unseen} unseen / {items.length}</span>
      </div>
    </div>
  );
}
