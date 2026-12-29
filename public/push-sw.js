// Shows pushes and handles clicks on them, even when Cadence isn't open. Served
// as it is: no build, no imports. The server's half is `PushMessage` in
// app/lib/notifications/push-services.server.ts.

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (e) => {
  const { event, title, body } = e.data.json();
  // Every push must show something, or browsers end the subscription.
  e.waitUntil(
    self.registration.showNotification(title, {
      body,
      // A repeat takes the place of the first.
      tag: event,
      icon: "/favicon.svg",
      data: { event },
      // Browsers without buttons leave this out.
      actions: [{ action: "seen", title: "Mark as seen" }],
    })
  );
});

self.addEventListener("notificationclick", (e) => {
  const { event } = e.notification.data;
  e.notification.close();

  if (e.action === "seen") {
    // The server refuses anyone but the recipient, and it stays unseen.
    e.waitUntil(
      Promise.all([
        post("/api/notifications", { intent: "mark-seen", id: event }),
        leaveIfNotTheirs(),
      ])
    );
    return;
  }
  // The server decides where this leads: only it knows who is signed in. Always
  // a new tab, so nobody loses what they were writing in another.
  e.waitUntil(self.clients.openWindow(`/push/${encodeURIComponent(event)}`));
});

function post(address, form) {
  return fetch(address, { method: "POST", body: new URLSearchParams(form) });
}

/**
 * Unsubscribes this browser unless it belongs to whoever is signed in now. For
 * the button, which opens no page that would do it.
 */
function leaveIfNotTheirs() {
  // The same name as in app/lib/notifications/push-browser.ts.
  return navigator.locks.request("cadence-push", async () => {
    const subscription = await self.registration.pushManager.getSubscription();
    const response = await post("/api/push", { intent: "visit" });
    if (!response.ok) return;
    const { endpoint } = await response.json();
    if (endpoint && endpoint === subscription?.endpoint) return;

    try {
      await subscription?.unsubscribe();
    } finally {
      for (const shown of await self.registration.getNotifications()) {
        shown.close();
      }
    }
  });
}
