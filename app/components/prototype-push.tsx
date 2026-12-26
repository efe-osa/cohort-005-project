// PROTOTYPE, throwaway: the browser side of push. Sits in the root so that the
// clean-up also runs on pages with nobody signed in.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";

interface State { userId: number | null; publicKey: string; wants: boolean; endpoint: string | null; log: string[] }
const post = (body: Record<string, string>) => fetch("/prototype/push", { method: "POST", body: new URLSearchParams(body) });
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const registration = async () => {
  await navigator.serviceWorker.register("/prototype-sw.js");
  return navigator.serviceWorker.ready;
};

async function subscribe(publicKey: string) {
  const sub = await (await registration()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  await post({ intent: "on", sub: JSON.stringify(sub) });
}

/** Unsubscribes this browser and closes pushes still on screen. */
async function clear() {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe();
  for (const n of (await reg?.getNotifications()) ?? []) n.close();
  return !!sub;
}

/** Makes the browser match what the server says about the person signed in. */
async function sync(): Promise<State> {
  const read = async () => (await (await fetch("/prototype/push")).json()) as State;
  const state = await read();
  if (!supported()) return state;
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (sub && sub.endpoint !== state.endpoint) {
    await clear();
    await post({ intent: "unlink", why: "cleaned up on page load" });
  }
  if (state.userId && state.wants && Notification.permission === "granted" && sub?.endpoint !== state.endpoint) await subscribe(state.publicKey);
  else if (state.userId && state.wants && !sub && Notification.permission === "granted") await subscribe(state.publicKey);
  return read();
}

const leaving = /\/api\/(logout|switch-user)|\/login|\/signup/;
let queue: Promise<unknown> = Promise.resolve();

export function PushPrototype() {
  const location = useLocation();
  const [state, setState] = useState<State | null>(null);
  const [note, setNote] = useState("");
  const refresh = () => {
    const next = queue.then(sync).then(setState, (e) => setNote(String(e)));
    queue = next;
    return next;
  };

  useEffect(() => void refresh(), [location.key]);

  // Before anyone leaves, give the browser up to a second to unsubscribe.
  useEffect(() => {
    const cleared = new WeakSet<HTMLFormElement>();
    async function onSubmit(e: SubmitEvent) {
      const form = e.target as HTMLFormElement;
      const action = e.submitter?.getAttribute("formaction") ?? form.getAttribute("action") ?? window.location.pathname;
      if (!leaving.test(action) || !supported() || cleared.delete(form)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const started = performance.now();
      await Promise.race([clear().catch(() => false), new Promise((r) => setTimeout(r, 1000))]);
      (window as { prototypeClearMs?: number }).prototypeClearMs = Math.round(performance.now() - started);
      cleared.add(form);
      form.requestSubmit(e.submitter as HTMLElement | null);
    }
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, []);

  if (!state || import.meta.env.PROD) return null;
  const on = !!state.endpoint;
  const act = (f: () => Promise<unknown>) => () => { setNote(""); f().then(refresh, (e) => setNote(String(e))); };
  const button = "rounded-full border border-white/40 px-2 py-0.5 hover:bg-white/10";
  return (
    <div data-push={on ? "on" : "off"} className="fixed right-4 top-4 z-50 w-80 space-y-2 rounded-xl bg-black p-3 text-xs text-white shadow-2xl ring-2 ring-yellow-300">
      <div>User {state.userId ?? "none"}: push is <b>{on ? "on" : "off"}</b> in this browser. Permission: {supported() ? Notification.permission : "not supported"}</div>
      {state.userId && (
        <div className="flex flex-wrap gap-1.5">
          {on
            ? <button className={button} onClick={act(async () => { await clear(); await post({ intent: "off" }); })}>Turn off push</button>
            : <button className={button} onClick={act(async () => { if ((await Notification.requestPermission()) === "granted") await subscribe(state.publicKey); })}>Turn on push</button>}
          <button className={button} onClick={act(() => post({ intent: "send" }))}>Push me now</button>
          <button className={button} onClick={act(() => post({ intent: "send", wait: "10" }))}>In 10 seconds</button>
        </div>
      )}
      {note && <div className="text-red-300">{note}</div>}
      <ul className="text-white/60">{state.log.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  );
}
