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
  await subscription?.unsubscribe();
  for (const shown of await registration.getNotifications()) shown.close();
}
