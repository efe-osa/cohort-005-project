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
      fetch("/api/notifications", {
        method: "POST",
        body: new URLSearchParams({ intent: "mark-seen", id: event }),
      })
    );
    return;
  }
  // The server decides where this leads: only it knows who is signed in. Always
  // a new tab, so nobody loses what they were writing in another.
  e.waitUntil(self.clients.openWindow(`/push/${encodeURIComponent(event)}`));
});
