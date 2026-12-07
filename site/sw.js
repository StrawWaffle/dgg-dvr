// DGG DVR's service worker (registered by src/app.ts). It keeps what never changes, so a second
// visit doesn't ask for it again (GitHub Pages lets browsers keep files only 10 minutes):
//   - the site's code and styles (_astro/, named by their content),
//   - destiny.gg's emotes and flairs as they were (data/emote-history/files and img, named by content),
//   - the transcript search's files (data/said/, asked for with ?v=<their version>),
//   - chat from vyneer.me for hours long past, which can't change any more: watching a stream again
//     doesn't ask vyneer for it twice.
// Everything else (the pages, the lists, the videos) goes to the network as usual, and these never
// touch the cache: data/version.json and data/live-now.json, which an open overview polls for changes,
// and the home server's /now.json (another origin).
const ASSETS = "dvr-assets-1", CHAT = "dvr-chat-1";
const KEEP = { [ASSETS]: 3000, [CHAT]: 400 }; // entries; the oldest go first
const scope = new URL(self.registration.scope);
const LOGS = "https://vyneer.me/tools/logs";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!(k in KEEP)) await caches.delete(k); // an older version's
    await self.clients.claim();
  })());
});

const immutable = (u) => u.origin === scope.origin &&
  (u.pathname.startsWith(scope.pathname + "_astro/") || u.pathname.startsWith(scope.pathname + "data/emote-history/files/") ||
   u.pathname.startsWith(scope.pathname + "data/emote-history/img/") ||
   (u.pathname.startsWith(scope.pathname + "data/said/") && u.searchParams.has("v")));
// A piece of chat that ended hours ago (chat.ts asks for ?from=…&to=…): vyneer has all of it by then.
const pastChat = (u) => u.href.startsWith(LOGS + "?") && Date.parse(u.searchParams.get("to") || "") < Date.now() - 6 * 3600e3;

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (u.origin === scope.origin && /\/data\/(version|live-now)\.json$/.test(u.pathname)) return;
  if (immutable(u)) e.respondWith(cacheFirst(ASSETS, req));
  else if (pastChat(u)) e.respondWith(cacheFirst(CHAT, req));
});

async function cacheFirst(name, req) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const copy = res.clone();
    void cache.put(req, copy).then(() => trimSoon(name));
  }
  return res;
}

// Keeps each cache to its size, a while after the last thing went in.
const timers = {};
function trimSoon(name) {
  clearTimeout(timers[name]);
  timers[name] = setTimeout(async () => {
    const cache = await caches.open(name), keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP[name]))) await cache.delete(k);
  }, 5000);
}
