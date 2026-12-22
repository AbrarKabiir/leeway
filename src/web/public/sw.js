// Opens Leeway without a connection. Data has its own path: this only holds the app itself.
const CACHE = "leeway-1";
self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const page = await fetch("./", { cache: "no-cache" });
      const html = await page.clone().text();
      await cache.put("./", page);
      const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:|data:|#)/.test(u));
      await Promise.all(files.map((f) => cache.add(f).catch(() => {})));
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || /^\/(api|feed|healthz)(\/|$)/.test(url.pathname)) return;
  if (url.pathname.includes("/assets/")) {
    // Built files are named by their content, so a cached one is never stale.
    e.respondWith(caches.match(e.request).then((hit) => hit ?? store(e.request)));
  } else {
    e.respondWith(store(e.request).catch(async () => (await caches.match(e.request.mode === "navigate" ? "./" : e.request)) ?? Response.error()));
  }
});
/** When a new build arrives, let go of the files only the old one used. */
async function turnOver(cache, html) {
  const old = await (await cache.match("./"))?.text();
  if (!old || old === html) return;
  for (const r of await cache.keys()) if (r.url.includes("/assets/") && !html.includes(r.url.split("/").pop())) await cache.delete(r);
}
async function store(request) {
  const r = await fetch(request);
  if (r.ok) {
    const copy = r.clone();
    const cache = await caches.open(CACHE);
    if (request.mode === "navigate") await turnOver(cache, await copy.clone().text());
    await cache.put(request.mode === "navigate" ? "./" : request, copy);
  }
  return r;
}
