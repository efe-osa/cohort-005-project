import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useRevalidator } from "react-router";
import type { PushType } from "~/db/schema";
import {
  pagePerson,
  REFUSED_ADDRESS,
  type PushChoice,
  type PushSetup,
} from "~/lib/notifications/push";
import {
  currentEndpoint,
  inTurn,
  subscribe,
  unsubscribe,
  whyNoPush,
} from "~/lib/notifications/push-browser";

// Whether push is on in this browser, for whoever is signed in. One copy for
// the whole app, because every bell and the card in Settings show it. It also
// runs on pages without either, such as login, to clear up after someone whose
// session ended there without signing out.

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
  /** The types this person could receive. They apply in every browser. */
  choices: PushChoice[];
  /** The types whose switch is being saved. */
  saving: PushType[];
  /** Gives back false if it didn't work. */
  choose: (type: PushType, on: boolean) => Promise<boolean>;
};

const PushContext = createContext<PushState | null>(null);

/** Null only outside the provider. */
export function usePush() {
  return useContext(PushContext);
}

/** `userId` is who is signed in, or null for nobody. */
export function PushProvider({
  userId,
  choices: saved,
  children,
}: {
  userId: number | null;
  choices: PushChoice[];
  children: ReactNode;
}) {
  const person = pagePerson(userId);
  const [known, setKnown] = useState<{ person: string; status: PushStatus }>();
  const [busy, setBusy] = useState(false);
  const { pathname } = useLocation();
  // An answer about the last person says nothing about this one.
  const status = known?.person === person ? known.status : "checking";
  const setStatus = (next: PushStatus) => setKnown({ person, status: next });
  // Shown until the choices are read again, so that a switch moves at once.
  const [unsaved, setUnsaved] = useState<ReadonlyMap<PushType, boolean>>(
    new Map()
  );
  const { revalidate } = useRevalidator();

  async function change(task: () => Promise<PushStatus>) {
    setBusy(true);
    try {
      setStatus(await inTurn(task));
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

  async function refresh() {
    // There can be no locks where there is no push.
    const reason = whyNoPush();
    setStatus(
      reason ??
        (await inTurn(() => checkIn(person)).catch((error: unknown) => {
          console.error("Couldn't check push", error);
          return "failed" as const;
        }))
    );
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
    return change(() => subscribeHere(person));
  }

  function turnOff() {
    return change(async () => {
      // The server first: that alone is enough to stop the pushes.
      await post({ intent: "turn-off", person });
      await unsubscribe().catch(() => {});
      return "off";
    });
  }

  async function choose(type: PushType, on: boolean) {
    setUnsaved((before) => new Map(before).set(type, on));
    try {
      await postTo("/api/push-types", { type, on: String(on) });
      await revalidate();
      return true;
    } catch (error) {
      console.error("Couldn't save a type of push", error);
      return false;
    } finally {
      // A transition, like the new choices, so that this can't show first.
      startTransition(() =>
        setUnsaved((before) => {
          const after = new Map(before);
          after.delete(type);
          return after;
        })
      );
    }
  }

  const choices = saved.map((choice) => ({
    ...choice,
    on: unsaved.get(choice.type) ?? choice.on,
  }));

  // On every page, so that one left open for weeks still counts as visited.
  useEffect(() => {
    void refresh();
  }, [person, pathname]);

  return (
    <PushContext.Provider
      value={{
        status,
        busy,
        refresh,
        turnOn,
        turnOff,
        choices,
        saving: [...unsaved.keys()],
        choose,
      }}
    >
      {children}
    </PushContext.Provider>
  );
}

/**
 * Tells the server that this person is here, and makes the browser agree with
 * it: nobody gets the last person's push, and someone who had it on gets it back.
 */
async function checkIn(person: string): Promise<PushStatus> {
  const response = await post({ intent: "visit", person });
  const setup: PushSetup = await response.json();

  // On only if both sides agree. The browser can hold a subscription left by
  // someone else, and the server one the browser has dropped.
  if (
    setup.status === "ready" &&
    setup.endpoint !== null &&
    Notification.permission === "granted" &&
    (await currentEndpoint()) === setup.endpoint
  ) {
    return "on";
  }
  // Even without a subscription, someone's pushes can still be on screen.
  await unsubscribe().catch((error: unknown) => {
    // The next page tries again.
    console.error("Couldn't unsubscribe from push", error);
  });

  if (setup.status === "not-set-up") return "not-set-up";
  if (Notification.permission === "denied") return "blocked";
  if (!setup.wanted || Notification.permission !== "granted") return "off";
  try {
    return await subscribeHere(person);
  } catch (error) {
    console.error("Couldn't turn push back on", error);
    return "off";
  }
}

async function subscribeHere(person: string): Promise<PushStatus> {
  const setup = await fetchSetup();
  if (setup.status === "not-set-up") return "not-set-up";

  const subscription = await subscribe(setup.publicKey);
  try {
    // Refused if someone else has signed in meanwhile, so it can't become theirs.
    const { status } = await post({
      intent: "turn-on",
      person,
      ...subscription,
    });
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

/** Throws for any failure but a refused address. */
async function post(form: Record<string, string>) {
  return postTo("/api/push", form, [REFUSED_ADDRESS]);
}

async function postTo(
  path: string,
  form: Record<string, string>,
  expected: number[] = []
) {
  const response = await fetch(path, {
    method: "POST",
    body: new URLSearchParams(form),
  });
  if (!response.ok && !expected.includes(response.status)) {
    throw new Error(`${path} answered ${response.status}`);
  }
  return response;
}
