// QAgent service worker: keeps the Rider and Merchant pages usable with no connection.
//  - Pages: network first, falling back to the last copy saved here.
//  - Built assets (/_next/static, hashed and immutable): cache first.
//  - Everything else (RPC, API calls, the agent): straight to the network, never cached.
const CACHE = "qagent-v2";
const OFFLINE_PAGES = ["/rider", "/merchant"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(OFFLINE_PAGES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/icon.svg") {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
            return res;
          }),
      ),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match("/merchant"))),
    );
  }
});

// Owner alerts (approval needed, payment blocked, unusual voucher activity), sent by the agent.
self.addEventListener("push", (event) => {
  let msg = { title: "QAgent", body: "Something needs your attention.", url: "/" };
  try {
    msg = { ...msg, ...event.data.json() };
  } catch {
    /* keep the generic text */
  }
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      tag: msg.tag,
      icon: "/icon.svg",
      badge: "/icon.svg",
      data: { url: msg.url },
      requireInteraction: msg.title === "Approval needed",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (new URL(w.url).origin === self.location.origin && "focus" in w) {
          w.navigate(url);
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
