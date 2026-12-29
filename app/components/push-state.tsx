import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { REFUSED_ADDRESS, type PushSetup } from "~/lib/notifications/push";
import {
  currentEndpoint,
  subscribe,
  unsubscribe,
  whyNoPush,
} from "~/lib/notifications/push-browser";

// Whether push is on in this browser, for whoever is signed in. One copy for
// the whole app, because every bell and the card in Settings show it.

export type PushStatus =
  /** The server doesn't know, so the first HTML always says this. */
  | "checking"
  | "failed"
  | "on"
  | "off"
  | "blocked"
  | "unsupported"
  | "ios-unsupported"
  | "not-set-up";

type PushState = {
  status: PushStatus;
  /** Being turned on or off. */
  busy: boolean;
  refresh: () => Promise<void>;
  /** Call it straight from a click, or some browsers refuse to ask. */
  turnOn: () => Promise<boolean>;
  /** Both give back false if it didn't work. */
  turnOff: () => Promise<boolean>;
};

const PushContext = createContext<PushState | null>(null);

/** Null when nobody is signed in. */
export function usePush() {
  return useContext(PushContext);
}

/** Must start afresh for each person: put it inside something keyed by them. */
export function PushProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<PushStatus>("checking");
  const [busy, setBusy] = useState(false);
  // One at a time, or a check could see push half turned on.
  const last = useRef<Promise<unknown>>(Promise.resolve());

  function inTurn(task: () => Promise<PushStatus>) {
    const run = last.current.then(task).then(setStatus);
    last.current = run.catch(() => {});
    return run;
  }

  async function change(task: () => Promise<PushStatus>) {
    setBusy(true);
    try {
      await inTurn(task);
      return true;
    } catch (error) {
      console.error("Couldn't change push", error);
      // It can have stopped part-way.
      await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }

  function refresh() {
    return inTurn(() => findStatus().catch(() => "failed" as const));
  }

  async function turnOn() {
    // Nothing may come before this, or it no longer counts as part of the click.
    const permission = await Notification.requestPermission();
    if (permission === "denied") {
      setStatus("blocked");
      return true;
    }
    // Closed without an answer.
    if (permission === "default") return true;
    return change(subscribeHere);
  }

  function turnOff() {
    return change(async () => {
      // The server first: that alone is enough to stop the pushes.
      await post({ intent: "turn-off" });
      await unsubscribe().catch(() => {});
      return "off";
    });
  }

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <PushContext.Provider value={{ status, busy, refresh, turnOn, turnOff }}>
      {children}
    </PushContext.Provider>
  );
}

async function findStatus(): Promise<PushStatus> {
  const reason = whyNoPush();
  if (reason) return reason;
  const setup = await fetchSetup();
  if (setup.status === "not-set-up") return "not-set-up";
  if (Notification.permission === "denied") return "blocked";

  // On only if both sides agree. The browser can hold a subscription left by
  // someone else, and the server one the browser has dropped.
  const isOn =
    setup.endpoint !== null &&
    Notification.permission === "granted" &&
    (await currentEndpoint()) === setup.endpoint;
  return isOn ? "on" : "off";
}

async function subscribeHere(): Promise<PushStatus> {
  const setup = await fetchSetup();
  if (setup.status === "not-set-up") return "not-set-up";

  const subscription = await subscribe(setup.publicKey);
  try {
    const status = await post({ intent: "turn-on", ...subscription });
    if (status !== REFUSED_ADDRESS) return "on";
  } catch (error) {
    await unsubscribe();
    throw error;
  }
  await unsubscribe();
  return "unsupported";
}

async function fetchSetup(): Promise<PushSetup> {
  const response = await fetch("/api/push");
  if (!response.ok) throw new Error(`/api/push answered ${response.status}`);
  return response.json();
}

/** Gives back the status, and throws for any failure but a refused address. */
async function post(form: Record<string, string>) {
  const response = await fetch("/api/push", {
    method: "POST",
    body: new URLSearchParams(form),
  });
  if (!response.ok && response.status !== REFUSED_ADDRESS) {
    throw new Error(`/api/push answered ${response.status}`);
  }
  return response.status;
}
