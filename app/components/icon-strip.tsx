import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router";
import { Menu, UsersRound } from "lucide-react";
import { Dialog } from "radix-ui";
import { NotificationBell } from "~/components/notification-feed";
import {
  Sidebar,
  isVisible,
  navItems,
  type SidebarProps,
} from "~/components/sidebar";
import { cn } from "~/lib/utils";

function iconLinkClass({ isActive }: { isActive: boolean }) {
  return cn(
    "flex size-11 shrink-0 items-center justify-center rounded-md transition-colors [&_svg]:size-5",
    isActive
      ? "bg-sidebar-accent text-sidebar-accent-foreground"
      : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
  );
}

/** Stands in for the sidebar on phones: the same pages as icons, plus a menu. */
export function IconStrip({ className, ...sidebar }: SidebarProps) {
  const role = sidebar.currentUser?.role ?? null;

  return (
    <aside
      className={cn(
        "flex w-14 shrink-0 flex-col items-center gap-1 border-r border-sidebar-border bg-sidebar py-2 text-sidebar-foreground",
        className
      )}
    >
      <NotificationBell className="size-11 [&_svg]:size-5" />
      {/* Only the pages scroll, so what sits above and below them stays put. */}
      <nav className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
        {navItems
          .filter((item) => isVisible(item, role))
          .map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              aria-label={item.label}
              className={iconLinkClass}
            >
              {item.icon}
            </NavLink>
          ))}
        {sidebar.isTeamAdmin && (
          <NavLink to="/team" aria-label="Team" className={iconLinkClass}>
            <UsersRound />
          </NavLink>
        )}
      </nav>
      <SidebarMenu {...sidebar} />
    </aside>
  );
}

/** The menu button, and the whole sidebar it slides out. */
function SidebarMenu(sidebar: Omit<SidebarProps, "className">) {
  const [open, setOpen] = useState(false);
  const location = useLocation();

  // The key changes on every navigation, even to the page already open.
  useEffect(() => setOpen(false), [location.key]);

  // Turning a phone sideways can bring the desktop sidebar back.
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const close = () => setOpen(false);
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        aria-label="Menu"
        className="flex size-11 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
      >
        <Menu className="size-5" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 shadow-lg duration-200 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:animate-in data-[state=open]:slide-in-from-left"
        >
          <Dialog.Title className="sr-only">Menu</Dialog.Title>
          <Sidebar {...sidebar} className="h-dvh overflow-y-auto" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
