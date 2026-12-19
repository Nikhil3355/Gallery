/* App-shell cache only. It never touches Google/Drive requests or photos (those are cross-origin / blob URLs). */
const CACHE = "gallery-shell-v2";
const SHELL = ["./", "index.html", "css/style.css", "js/api.js", "js/app.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/emblem-light.png", "icons/emblem-dark.png", "icons/logo-light.png", "icons/logo-dark.png", "icons/favicon-32.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;           // leave everything else alone
  e.respondWith(
    fetch(req).then(res => {                                                    // network first, so updates always arrive
      if (res.ok && /(\.(html|css|js|png|webmanifest)|\/)$/.test(url.pathname)) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match("index.html")))
  );
});