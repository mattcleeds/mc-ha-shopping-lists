/**
 * MC Shopping Lists - Offline Service Worker
 * Pre-caches all standalone PWA assets under /mc_shopping_lists_static/
 * so the app opens instantly even with zero mobile signal / Airplane Mode.
 */

const CACHE_VERSION = "1.1.0";
const CACHE_NAME = `mc-shopping-lists-v${CACHE_VERSION}`;

const PRECACHE_URLS = [
  "./offline.html",
  "./offline-app.js",
  "./mc-shopping-lists-panel.js",
  "./pwa-manifest.json",
  "./icon-192.png",
  "./icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("mc-shopping-lists-") && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Only cache same-origin assets inside our static scope; never intercept /api or /auth.
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith("/mc_shopping_lists_static/")) return;

  // Network-first with fast cache fallback so updates apply automatically when online,
  // while offline launches load immediately from cache.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === "navigate") {
          return caches.match("./offline.html", { ignoreSearch: true });
        }
        return new Response("Offline", { status: 503, statusText: "Offline" });
      })
  );
});
