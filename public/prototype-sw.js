// PROTOTYPE, throwaway: shows pushes and handles clicks on them.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  const { title, body, event } = e.data.json();
  e.waitUntil(self.registration.showNotification(title, {
    body, tag: event, icon: "/favicon.svg", data: { event },
    actions: [{ action: "seen", title: "Mark as seen" }],
  }));
});

self.addEventListener("notificationclick", (e) => {
  const { event } = e.notification.data;
  e.notification.close();
  if (e.action === "seen") {
    e.waitUntil(fetch("/prototype/push", { method: "POST", body: new URLSearchParams({ intent: "seen", event }) }));
    return;
  }
  // The server decides where to go: only it knows who is signed in.
  const url = `/prototype/push/open?event=${encodeURIComponent(event)}`;
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window" });
    if (!open) return self.clients.openWindow(url);
    await open.focus();
    return open.navigate(url);
  })());
});
