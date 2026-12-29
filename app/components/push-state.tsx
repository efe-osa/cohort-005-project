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
  type Refusal,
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
  /**
   * Call it straight from a click, or some browsers refuse to ask. Gives back
   * what push is then: still "off" if the prompt was closed, "failed" if it
   * didn't work.
   */
  turnOn: () => Promise<PushStatus>;
  /** Gives back false if it didn't work. */
  turnOff: () => Promise<boolean>;
  /** Whether push may be offered now. `usePushOffer` adds what it's about. */
  canOffer: boolean;
  /** For "Not now" in an offer. */
  notNow: () => Promise<void>;
  /** The types this person could receive. They apply in every browser. */
  choices: PushChoice[];
  /** Then nothing would ever be pushed, even where push is on. */
  everyTypeIsOff: boolean;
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
  /** The browser's prompt is open. It can stay so while they use the app. */
  const [asking, setAsking] = useState(false);
  /** Who the server says push may be offered to here. */
  const [offerTo, setOfferTo] = useState<string | null>(null);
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
      const next = await inTurn(task);
      setStatus(next);
      return next;
    } catch (error) {
      console.error("Couldn't change push", error);
      // It can have stopped part-way.
      await refresh();
      return "failed";
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    // There can be no locks where there is no push.
    const reason = whyNoPush();
    setStatus(
      reason ??
        (await inTurn(async () => {
          const { status, mayOffer } = await checkIn(person);
          setOfferTo(mayOffer ? person : null);
          return status;
        }).catch((error: unknown) => {
          console.error("Couldn't check push", error);
          return "failed" as const;
        }))
    );
  }

  /** Stops the offers at once, and remembers why. */
  async function refuse(refusal: Refusal) {
    setOfferTo(null);
    // In turn, or a check that has already started could bring the offer back.
    await inTurn(async () => {
      await saveRefusal(person, refusal);
      setOfferTo(null);
    }).catch((error: unknown) => {
      // They may be asked again on the next page. That's no reason to bother
      // them now.
      console.error("Couldn't save an answer about push", error);
    });
  }

  async function turnOn(): Promise<PushStatus> {
    // Nothing may come before this, or it no longer counts as part of the click.
    const answer = Notification.requestPermission();

    // Someone who ignores the prompt can leave without ever closing it. Then
    // this is the last chance to remember that they were asked.
    let saved = false;
    const onHide = () => {
      if (saved || document.visibilityState !== "hidden") return;
      saved = true;
      saveRefusal(person, "not-now").catch((error: unknown) => {
        saved = false;
        console.error("Couldn't save an answer about push", error);
      });
    };
    document.addEventListener("visibilitychange", onHide);
    setAsking(true);
    try {
      const permission = await answer;
      document.removeEventListener("visibilitychange", onHide);
      if (permission === "denied") {
        setStatus("blocked");
        await refuse("blocked");
        return "blocked";
      }
      // Closed without an answer.
      if (permission === "default") {
        if (saved) setOfferTo(null);
        else await refuse("not-now");
        return "off";
      }
      const status = await change(() => subscribeHere(person));
      if (status === "unsupported") await refuse("unsupported");
      return status;
    } finally {
      document.removeEventListener("visibilitychange", onHide);
      setAsking(false);
    }
  }

  async function turnOff() {
    const status = await change(async () => {
      // The server first: that alone is enough to stop the pushes.
      await post({ intent: "turn-off", person });
      setOfferTo(null);
      await unsubscribe().catch(() => {});
      return "off";
    });
    return status !== "failed";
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
        canOffer: status === "off" && offerTo === person && !asking && !busy,
        notNow: () => refuse("not-now"),
        choices,
        everyTypeIsOff: choices.every(({ on }) => !on),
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
async function checkIn(person: string) {
  const response = await post({ intent: "visit", person });
  const setup: PushSetup = await response.json();
  return {
    status: await agreeWith(setup, person),
    mayOffer: setup.status === "ready" && setup.mayOffer,
  };
}

async function agreeWith(
  setup: PushSetup,
  person: string
): Promise<PushStatus> {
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

/** `keepalive`, so that it still arrives if the page is closing. */
async function saveRefusal(person: string, refusal: Refusal) {
  await postTo(
    "/api/push",
    { intent: "answer", person, answer: refusal },
    { keepalive: true }
  );
}

async function fetchSetup(): Promise<PushSetup> {
  const response = await fetch("/api/push");
  if (!response.ok) throw new Error(`/api/push answered ${response.status}`);
  return response.json();
}

/** Throws for any failure but a refused address. */
async function post(form: Record<string, string>) {
  return postTo("/api/push", form, { expected: [REFUSED_ADDRESS] });
}

async function postTo(
  path: string,
  form: Record<string, string>,
  {
    expected = [],
    keepalive = false,
  }: { expected?: number[]; keepalive?: boolean } = {}
) {
  const response = await fetch(path, {
    method: "POST",
    body: new URLSearchParams(form),
    keepalive,
  });
  if (!response.ok && !expected.includes(response.status)) {
    throw new Error(`${path} answered ${response.status}`);
  }
  return response;
}
