// PROTOTYPE, throwaway. Three phone layouts for Notifications (below 768px):
//   A  Top bar with menu and bell. The bell opens a full-screen feed over the page.
//   B  Bar along the bottom. Its Notifications button goes straight to the full
//      page, so there is no popover on a phone.
//   C  The sidebar shrinks to a strip of icons. The bell opens the desktop
//      popover, squeezed to fit beside it. CHOSEN, with a menu button at the
//      bottom of the strip that opens the whole sidebar.
import { Dialog, Popover } from "radix-ui";
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { Bell, BookOpen, Check, Menu, UsersRound, X } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { Sidebar, isVisible, navItems, type SidebarProps } from "~/components/sidebar";
import {
  POPOVER_LIMIT,
  ago,
  countLabel,
  dayLabel,
  kinds,
  useFeed,
  useTabs,
  type FeedItem,
} from "~/components/prototype-notification-feed";
import { UserRole } from "~/db/schema";
import { cn } from "~/lib/utils";

/* ------------------------------------------------------- shared pieces */

const nextStep: Partial<Record<FeedItem["kind"], string>> = {
  reply: "Reply",
  question: "Reply",
  "refund-requested": "Review request",
  "refund-approved": "View refund",
  "refund-declined": "Read full reason",
};

function Count({ className }: { className?: string }) {
  const { unseen } = useFeed();
  if (unseen === 0) return null;
  return (
    <span className={cn("absolute min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] font-semibold leading-4 text-white", className)}>
      {countLabel(unseen)}
    </span>
  );
}

function Tabs() {
  const { items } = useFeed();
  const { areas, active, setTab } = useTabs();
  if (areas.length < 2) return null;
  return (
    <div className="flex shrink-0 overflow-x-auto border-b px-2 [scrollbar-width:none]">
      {(["All", ...areas] as const).map((a) => {
        const n = items.filter((i) => !i.seen && (a === "All" || kinds[i.kind].area === a)).length;
        return (
          <button
            key={a}
            onClick={() => setTab(a)}
            aria-pressed={active === a}
            className={cn(
              "min-h-11 shrink-0 border-b-2 px-3 text-sm font-medium",
              active === a ? "border-primary" : "border-transparent text-muted-foreground"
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

function Row({ item, withButton, onOpen }: { item: FeedItem; withButton: boolean; onOpen?: () => void }) {
  const { markSeen } = useFeed();
  const Icon = kinds[item.kind].icon;
  const step = nextStep[item.kind];
  const open = () => {
    markSeen(item.id);
    onOpen?.();
  };
  return (
    <li className="relative">
      <Link to={item.to} onClick={open} className={cn("flex gap-3 px-4 py-3 text-sm active:bg-accent", !item.seen && "pr-14")}>
        <span className="relative mt-0.5 shrink-0">
          <Icon className="size-4 text-muted-foreground" />
          {!item.seen && <span className="absolute -left-2.5 top-1 size-2 rounded-full bg-blue-600" />}
        </span>
        <span className={cn("min-w-0 flex-1 break-words [&_b]:font-medium", item.seen && "text-muted-foreground")}>
          {item.text}
          <span className="mt-0.5 block text-xs text-muted-foreground">{ago(item.minutesAgo)}</span>
        </span>
      </Link>
      {!item.seen && withButton && step && (
        <Button asChild variant="outline" size="sm" className="mb-3 ml-11 h-9">
          <Link to={item.to} onClick={open}>{step}</Link>
        </Button>
      )}
      {!item.seen && (
        // 44px square, big enough for a thumb
        <button
          onClick={() => markSeen(item.id)}
          aria-label="Mark as seen"
          className="absolute right-1 top-1 flex size-11 items-center justify-center rounded text-muted-foreground active:bg-accent"
        >
          <Check className="size-5" />
        </button>
      )}
    </li>
  );
}

function MarkAll() {
  const { markAllSeen } = useFeed();
  const { active, unseenShown } = useTabs();
  if (unseenShown === 0) return null;
  return (
    <button onClick={() => markAllSeen(active)} className="min-h-11 shrink-0 px-2 text-xs font-medium text-muted-foreground">
      Mark all as seen
    </button>
  );
}

/** Links to waiting work: Refund Requests for Alex (1), Questions for instructors. */
function Empty({ onOpen }: { onOpen?: () => void }) {
  const { userId } = useFeed();
  const waiting =
    userId === 1 ? { to: "/admin/refunds", label: "Refund Requests waiting" }
    : userId === 2 || userId === 3 ? { to: "/instructor/questions", label: "Questions waiting" }
    : null;
  return (
    <div className="px-6 py-14 text-center text-sm text-muted-foreground">
      Nothing yet. We&apos;ll let you know here when something happens.
      {waiting && (
        <Link to={waiting.to} onClick={onOpen} className="mt-4 block font-medium text-foreground underline">{waiting.label}</Link>
      )}
    </div>
  );
}

/** The latest 10, as in the desktop popover. */
function Latest({ onOpen, close }: { onOpen: () => void; close?: ReactNode }) {
  const { items } = useFeed();
  const { shown } = useTabs();
  return (
    <>
      <div className="flex min-h-14 shrink-0 items-center gap-1 border-b pl-4 pr-1">
        <span className="mr-auto font-semibold">Notifications</span>
        <MarkAll />
        {close}
      </div>
      <Tabs />
      {items.length === 0 ? <Empty onOpen={onOpen} /> : (
        <>
          <ul className="flex-1 divide-y overflow-y-auto overscroll-contain">
            {shown.slice(0, POPOVER_LIMIT).map((i) => <Row key={i.id} item={i} withButton onOpen={onOpen} />)}
          </ul>
          <Link to="/notifications" onClick={onOpen} className="flex min-h-12 shrink-0 items-center justify-center border-t text-sm font-medium">
            More
          </Link>
        </>
      )}
    </>
  );
}

/** The existing sidebar, sliding in from the left. */
function MenuDrawer({ children, ...sidebar }: SidebarProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 left-0 z-50 shadow-xl">
          <Dialog.Title className="sr-only">Menu</Dialog.Title>
          <Sidebar {...sidebar} className="h-dvh w-72 overflow-y-auto" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ----------------------------------------------- A and C: before <main> */

export function PhoneChrome(props: SidebarProps) {
  const { variant } = useFeed();
  if (variant === "A") return <TopBar {...props} />;
  if (variant === "C") return <IconStrip {...props} />;
  return null;
}

function TopBar(props: SidebarProps) {
  const { unseen } = useFeed();
  const [open, setOpen] = useState(false);
  return (
    <header className="flex h-14 shrink-0 items-center border-b bg-sidebar px-1 text-sidebar-foreground md:hidden">
      <MenuDrawer {...props}>
        <button aria-label="Menu" className="flex size-11 items-center justify-center"><Menu className="size-5" /></button>
      </MenuDrawer>
      <Link to="/" className="ml-1 text-lg font-bold tracking-tight">Cadence</Link>
      {props.currentUser && (
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger aria-label={`Notifications, ${unseen} new`} className="relative ml-auto flex size-11 items-center justify-center">
            <Bell className="size-5" />
            <Count className="right-0.5 top-1" />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col bg-background">
              <Dialog.Title className="sr-only">Notifications</Dialog.Title>
              <Latest
                onOpen={() => setOpen(false)}
                close={<Dialog.Close aria-label="Close" className="flex size-11 items-center justify-center"><X className="size-5" /></Dialog.Close>}
              />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </header>
  );
}

function IconStrip(props: SidebarProps) {
  const { currentUser, isTeamAdmin } = props;
  const { unseen } = useFeed();
  const [open, setOpen] = useState(false);
  const link = ({ isActive }: { isActive: boolean }) =>
    cn("flex size-11 items-center justify-center rounded-md [&_svg]:size-5", isActive ? "bg-sidebar-accent" : "text-sidebar-foreground/70");
  return (
    <aside data-rail className="flex h-dvh w-14 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-2 text-sidebar-foreground md:hidden">
      {currentUser && (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger aria-label={`Notifications, ${unseen} new`} className="relative flex size-11 shrink-0 items-center justify-center rounded-md data-[state=open]:bg-sidebar-accent">
            <Bell className="size-5" />
            <Count className="right-0 top-1" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="right" align="start" sideOffset={10} collisionPadding={8}
              className="z-40 flex max-h-[80dvh] w-[calc(100vw-72px)] flex-col rounded-lg border bg-popover text-popover-foreground shadow-lg">
              <Latest onOpen={() => setOpen(false)} />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
      {/* Scrolls on a short screen, so the bell and the menu always stay put. */}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto [scrollbar-width:none] [&>*]:shrink-0">
        {navItems.filter((i) => isVisible(i, currentUser?.role ?? null)).map((i) => (
          <NavLink key={i.to} to={i.to} aria-label={i.label} className={link}>{i.icon}</NavLink>
        ))}
        {isTeamAdmin && <NavLink to="/team" aria-label="Team" className={link}><UsersRound /></NavLink>}
      </div>
      {/* The whole sidebar with names, recent courses, dark mode, Settings and sign out. */}
      <MenuDrawer {...props}>
        <button aria-label="Menu" className="flex size-11 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/70"><Menu className="size-5" /></button>
      </MenuDrawer>
    </aside>
  );
}

/* ---------------------------------------------------- B: after <main> */

export function PhoneBottomBar(props: SidebarProps) {
  const { variant } = useFeed();
  if (variant !== "B") return null;
  const role = props.currentUser?.role;
  const home = navItems.find((i) =>
    i.to === (role === UserRole.Admin ? "/admin/refunds" : role === UserRole.Instructor ? "/instructor" : "/dashboard"));
  const cell = "relative flex flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium [&_svg]:size-5";
  const link = ({ isActive }: { isActive: boolean }) => cn(cell, isActive ? "text-foreground" : "text-muted-foreground");
  return (
    <nav className="flex h-16 shrink-0 border-t bg-sidebar md:hidden">
      <NavLink to="/courses" className={link}><BookOpen />Courses</NavLink>
      {home && props.currentUser && <NavLink to={home.to} className={link}>{home.icon}{home.label.replace("Refund Requests", "Refunds")}</NavLink>}
      {props.currentUser && (
        <NavLink to="/notifications" className={link}>
          <Bell />Notifications
          <Count className="left-1/2 top-1.5 ml-1" />
        </NavLink>
      )}
      <MenuDrawer {...props}>
        <button className={cn(cell, "text-muted-foreground")}><Menu />Menu</button>
      </MenuDrawer>
    </nav>
  );
}

/* ------------------------------------------------------------ full page */

export function PhonePage() {
  const { variant, items } = useFeed();
  const { shown } = useTabs();
  const days = [...new Set(shown.map((i) => dayLabel(i.minutesAgo)))];
  return (
    <div className="md:hidden">
      <div className="sticky top-0 z-10 bg-background">
        <div className="flex min-h-14 items-center border-b pl-4 pr-1">
          <h1 className="mr-auto text-lg font-bold">Notifications</h1>
          <MarkAll />
        </div>
        <Tabs />
      </div>
      {items.length === 0 && <Empty />}
      {days.map((day) => (
        <section key={day}>
          <h2 className="bg-muted/50 px-4 py-1.5 text-xs font-semibold text-muted-foreground">{day}</h2>
          <ul className="divide-y">
            {/* Only B has no popover, so there the page carries the buttons. */}
            {shown.filter((i) => dayLabel(i.minutesAgo) === day).map((i) => <Row key={i.id} item={i} withButton={variant === "B"} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* -------------------------------------------------------- Settings card */

function Switch({ on, onChange, label }: { on: boolean; onChange: () => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} onClick={onChange}
      className={cn("relative h-7 w-12 shrink-0 rounded-full transition-colors", on ? "bg-primary" : "bg-muted-foreground/30")}>
      <span className={cn("absolute left-1 top-1 size-5 rounded-full bg-background transition-transform", on && "translate-x-5")} />
    </button>
  );
}

export function PushSettingsCard({ role }: { role: UserRole }) {
  const { push, userId } = useFeed();
  const [main, setMain] = useState(false);
  const [off, setOff] = useState<string[]>([]);
  useEffect(() => setMain(push === "on"), [push]);
  const types = [
    "Replies",
    ...(role === UserRole.Student || userId === 3 ? ["Refund decisions"] : []),
    ...(role === UserRole.Instructor ? ["New Discussions", "Course status changes"] : []),
    ...(role === UserRole.Admin ? ["New refund requests"] : []),
  ];
  const line = "flex min-h-11 items-center justify-between gap-4 text-sm";
  return (
    <Card className="mt-8 max-w-md">
      <CardHeader><h2 className="text-lg font-semibold">Notifications</h2></CardHeader>
      <CardContent>
        {push === "iphone" && <p className="text-sm text-muted-foreground">Push isn&apos;t available on iPhone and iPad yet.</p>}
        {push === "blocked" && <p className="text-sm text-muted-foreground">Push is blocked. To allow it, open this site&apos;s settings in your browser and turn on notifications.</p>}
        {(push === "off" || push === "on") && (
          <div className={line}><span className="font-medium">Push in this browser</span><Switch label="Push in this browser" on={main} onChange={() => setMain(!main)} /></div>
        )}
        <div className="mt-3 border-t pt-3">
          <p className="mb-1 text-xs text-muted-foreground">These apply in every browser where you&apos;ve turned push on.</p>
          {types.map((t) => (
            <div key={t} className={line}>{t}
              <Switch label={t} on={!off.includes(t)} onChange={() => setOff(off.includes(t) ? off.filter((o) => o !== t) : [...off, t])} />
            </div>
          ))}
        </div>
        <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">Emails about your refund requests are always sent.</p>
      </CardContent>
    </Card>
  );
}

export function HideInFrame({ children }: { children: ReactNode }) {
  return useFeed().framed ? null : children;
}
