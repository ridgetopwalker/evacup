/* EvacUp service worker (M0): app-shell cache only.
   - Caches same-origin static assets (HTML, JS, CSS, fonts, icons) so the app opens offline.
   - Does not cache third-party map tiles; does not send or store any user data.
   - The SHELL list is rewritten at build time to include hashed Vite assets (including the lazy MapLibre chunk). */
/* __EVACUP_PRECACHE__ */
const CACHE = "evacup-shell-dev";
const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./fonts/Inter-Variable.ttf",
  "./img/evac-icon-c.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];
/* __EVACUP_PRECACHE_END__ */

const NAV_TIMEOUT_MS = 2500;

function fetchWithTimeout(request, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fetch(request, { signal: ctrl.signal }).finally(() => clearTimeout(t));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        await Promise.all(
          SHELL.map(async (url) => {
            const res = await fetch(url, { cache: "reload" });
            if (!res.ok) throw new Error("precache failed: " + url + " " + res.status);
            await cache.put(url, res);
          }),
        );
      } catch (err) {
        await caches.delete(CACHE);
        throw err;
      }
      await self.skipWaiting();
    })(),
  );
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
  if (url.origin !== self.location.origin) return; // e.g. OSM tiles: network only, never cached

  if (req.mode === "navigate") {
    event.respondWith(
      fetchWithTimeout(req, NAV_TIMEOUT_MS)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((c) => c.put("./index.html", copy)));
          }
          return res;
        })
        .catch(() => caches.match("./index.html").then((hit) => hit || caches.match("./"))),
    );
    return;
  }

  event.respondWith(
    (async () => {
      // ignoreVary: Vite (and some CDNs) send Vary: Origin, which would
      // otherwise miss precached JS/CSS on a CORS module request.
      const hit = await caches.match(req, { ignoreVary: true });
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(req.url, res.clone());
        }
        return res;
      } catch (err) {
        const again = await caches.match(req, { ignoreVary: true });
        if (again) return again;
        throw err;
      }
    })(),
  );
});
