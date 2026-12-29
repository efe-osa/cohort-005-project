import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router";
import {
  fullPageLink,
  tabInAddress,
  type Feed,
  type FeedItem,
  type OlderItems,
  type Tab,
} from "~/lib/notifications/feed";

// One copy of the feed for the whole app, because the page always holds two
// bells (the sidebar's and the phone strip's), the phone menu adds a third, and
// the full page shows the same Notifications.

const POLL_MS = 5_000;

type ReadyFeed = Extract<Feed, { status: "ready" }>;

type FeedState = {
  /** The last one that loaded, or why there isn't one. Null until then. */
  feed: Feed | null;
  /** The latest try failed. `feed` can still be an earlier one. */
  failed: boolean;
  /** The open tab, shared by the popover and the full page. */
  tab: Tab;
  /** The open tab's Notifications. Null while they load. */
  items: FeedItem[] | null;
  refresh: () => Promise<void>;
  chooseTab: (tab: Tab) => void;
  /** These three give back false if it didn't work. */
  markSeen: (id: string) => Promise<boolean>;
  markAllSeen: () => Promise<boolean>;
  loadOlder: () => Promise<boolean>;
};

const FeedContext = createContext<FeedState | null>(null);

/** Null when nobody is signed in. */
export function useNotificationFeed() {
  return useContext(FeedContext);
}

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
  const location = useLocation();
  const navigate = useNavigate();
  const [{ feed, failed, opened }, setState] = useState<Loaded>({
    feed: initial,
    failed: initial?.status === "failed",
    opened: new Set(),
  });
  const [tab, setTab] = useState(
    initial?.status === "ready"
      ? initial.tab
      : (tabInAddress(location) ?? "All")
  );
  // For requests, which are made and answered between renders.
  const latestTab = useRef(tab);
  const latestRequest = useRef(0);

  function openTab(next: Tab) {
    latestTab.current = next;
    setTab(next);
  }

  async function refresh() {
    const request = ++latestRequest.current;
    const fresh = await fetchFeed(latestTab.current);
    if (request !== latestRequest.current) return;
    // The server opens All when the tab asked for isn't there.
    if (fresh.status === "ready") openTab(fresh.tab);
    setState((state) => withFresh(state, fresh));
  }

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    // Each check is scheduled after the last one ends, so they never pile up.
    async function poll() {
      if (document.visibilityState === "visible") await refresh();
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    }
    if (initial) timer = setTimeout(poll, POLL_MS);
    else void poll();

    // Someone coming back to the page shouldn't wait for the next check.
    function onVisibilityChange() {
      if (document.visibilityState === "visible") void refresh();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // Back, forward and links can change the full page's tab too.
  const tabAsked = tabInAddress(location);
  useEffect(() => {
    if (tabAsked === null || tabAsked === latestTab.current) return;
    openTab(tabAsked);
    void refresh();
  }, [tabAsked, location.key]);

  function chooseTab(next: Tab) {
    openTab(next);
    void refresh();
    // Reloading the full page should open the same tab.
    if (tabAsked !== null) {
      void navigate(fullPageLink(next), {
        replace: true,
        preventScrollReset: true,
      });
    }
  }

  const shown = feed && withOpened(feed, opened);
  const items = shown?.status === "ready" ? itemsIn(shown, tab) : null;

  /** They count as seen at once, while Knock catches up. */
  async function postSeen(ids: string[], form: Record<string, string>) {
    setState((state) => ({
      ...state,
      opened: new Set([...state.opened, ...ids]),
    }));
    const worked = await post(form);
    if (!worked) setState((state) => withoutOpened(state, ids));
    return worked;
  }

  async function markSeen(id: string) {
    return postSeen([id], { intent: "mark-seen", id });
  }

  async function markAllSeen() {
    const newest = items?.[0];
    if (!items || !newest) return true;
    const worked = await postSeen(
      items.filter((item) => !item.seen).map(({ id }) => id),
      { intent: "mark-all-seen", tab, upTo: newest.arrivedAt }
    );
    // There can be more than this page knows about, so get the real count.
    await refresh();
    return worked;
  }

  async function loadOlder() {
    if (feed?.status !== "ready" || feed.next === null) return true;
    const older = await fetchOlder(feed.tab, feed.next);
    if (!older) return false;
    const last = feed.items.at(-1)?.id;
    setState((state) =>
      // Not if the list was replaced meanwhile: there would be a gap.
      state.feed?.status === "ready" &&
      state.feed.tab === feed.tab &&
      state.feed.items.at(-1)?.id === last
        ? { ...state, feed: withOlder(state.feed, older) }
        : state
    );
    return true;
  }

  return (
    <FeedContext.Provider
      value={{
        feed: shown,
        failed,
        tab,
        items,
        refresh,
        chooseTab,
        markSeen,
        markAllSeen,
        loadOlder,
      }}
    >
      {children}
    </FeedContext.Provider>
  );
}

// ─── Requests ───

async function fetchFeed(tab: Tab): Promise<Feed> {
  try {
    const response = await fetch(
      `/api/notifications?${new URLSearchParams({ tab })}`
    );
    if (response.ok) return await response.json();
  } catch {
    // Offline, or the server is restarting.
  }
  return { status: "failed" };
}

async function fetchOlder(tab: Tab, after: string): Promise<OlderItems | null> {
  try {
    const response = await fetch(
      `/api/notifications/older?${new URLSearchParams({ tab, after })}`
    );
    if (response.ok) return await response.json();
  } catch {
    // As above.
  }
  return null;
}

async function post(form: Record<string, string>) {
  try {
    const response = await fetch("/api/notifications", {
      method: "POST",
      body: new URLSearchParams(form),
      // Finishes even if the page is closed or replaced.
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}

// ─── What the page knows ───

type Loaded = {
  feed: Feed | null;
  failed: boolean;
  /** Ones marked as seen on this page, which Knock may not know about yet. */
  opened: ReadonlySet<string>;
};

function withFresh({ feed, opened }: Loaded, fresh: Feed): Loaded {
  if (fresh.status === "failed") {
    // One missed check shouldn't take away what someone is reading.
    const kept = feed?.status === "ready" ? feed : fresh;
    return { feed: kept, failed: true, opened };
  }
  const merged =
    fresh.status === "ready" && feed?.status === "ready"
      ? withLoadedBefore(fresh, feed, opened)
      : fresh;
  return { feed: merged, failed: false, opened };
}

/** Keeps the older ones already on the page, below the latest. */
function withLoadedBefore(
  fresh: ReadyFeed,
  before: ReadyFeed,
  opened: ReadonlySet<string>
): ReadyFeed {
  const latest = new Set(fresh.items.map(({ id }) => id));
  // If they don't meet, some that arrived in between would be missing.
  const meets = before.items.some(({ id }) => latest.has(id));
  if (before.tab !== fresh.tab || !meets) return fresh;

  const older = before.items.filter(({ id }) => !latest.has(id));
  if (older.length === 0) return fresh;
  return {
    ...fresh,
    items: [...fresh.items, ...markOpened(older, opened)],
    next: before.next,
  };
}

function withOlder(feed: ReadyFeed, older: OlderItems): ReadyFeed {
  const known = new Set(feed.items.map(({ id }) => id));
  return {
    ...feed,
    items: [...feed.items, ...older.items.filter(({ id }) => !known.has(id))],
    next: older.next,
  };
}

function markOpened(items: FeedItem[], opened: ReadonlySet<string>) {
  return items.map((item) =>
    opened.has(item.id) ? { ...item, seen: true } : item
  );
}

function withOpened(feed: Feed, opened: ReadonlySet<string>): Feed {
  if (feed.status !== "ready") return feed;
  const catchingUp = feed.items.filter(
    (item) => !item.seen && opened.has(item.id)
  );
  return {
    ...feed,
    items: markOpened(feed.items, opened),
    unseen: Math.max(0, feed.unseen - catchingUp.length),
    tabs: feed.tabs.map(({ tab, unseen }) => ({
      tab,
      unseen: Math.max(0, unseen - inTab(catchingUp, tab).length),
    })),
  };
}

/** For when marking them as seen didn't work. */
function withoutOpened(state: Loaded, ids: string[]): Loaded {
  const failed = new Set(ids);
  const { feed } = state;
  return {
    ...state,
    opened: new Set([...state.opened].filter((id) => !failed.has(id))),
    feed:
      feed?.status === "ready"
        ? {
            ...feed,
            items: feed.items.map((item) =>
              failed.has(item.id) ? { ...item, seen: false } : item
            ),
          }
        : feed,
  };
}

function inTab(items: FeedItem[], tab: Tab) {
  return tab === "All" ? items : items.filter((item) => item.area === tab);
}

/**
 * Just after a tab is opened, the feed is still the last tab's. All holds some
 * of every tab, so show those meanwhile.
 */
function itemsIn(feed: ReadyFeed, tab: Tab) {
  if (feed.tab === tab) return feed.items;
  const known = feed.tab === "All" ? inTab(feed.items, tab) : [];
  return known.length > 0 ? known : null;
}
