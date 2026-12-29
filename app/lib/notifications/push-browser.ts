// The browser's own half of push: its subscription and what's on screen. Runs
// only in the browser, and knows nothing about who is signed in.

/** Why this browser can't have push, or null if it can. */
export function whyNoPush() {
  // iPads say they are Macs, but no Mac has a touch screen.
  const isIos =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIos) return "ios-unsupported";

  const supported =
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  return supported ? null : "unsupported";
}

/**
 * One change at a time, across every tab and the service worker. Otherwise two
 * tabs that both subscribe would undo each other, and push could come back for
 * someone who is just signing out.
 */
export async function inTurn<T>(task: () => Promise<T>): Promise<T> {
  // `public/push-sw.js` uses the same name.
  return await navigator.locks.request("cadence-push", task);
}

/** Where this browser's pushes go now, or null if it isn't subscribed. */
export async function currentEndpoint() {
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  return subscription?.endpoint ?? null;
}

/** Permission must have been given already. */
export async function subscribe(publicKey: string) {
  // Subscribing again would give the same address, or fail if our key changed.
  await unsubscribe();
  await navigator.serviceWorker.register("/push-sw.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  const subscription = await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  });
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys) throw new Error("The subscription is incomplete");
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

/** Stops every push to this browser, and closes those on screen. */
export async function unsubscribe() {
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return;
  const subscription = await registration.pushManager.getSubscription();
  try {
    await subscription?.unsubscribe();
  } finally {
    for (const shown of await registration.getNotifications()) shown.close();
  }
}

/** How long signing out may wait for the browser. */
const LEAVE_TIMEOUT_MS = 1_000;

/**
 * The browser's step of signing out. Never fails: if it doesn't work in time,
 * the next page finishes it.
 */
export async function leaveBrowser() {
  if (whyNoPush()) return;
  const left = inTurn(unsubscribe).catch((error: unknown) => {
    console.error("Couldn't unsubscribe from push", error);
  });
  await Promise.race([
    left,
    new Promise((resolve) => setTimeout(resolve, LEAVE_TIMEOUT_MS)),
  ]);
}
