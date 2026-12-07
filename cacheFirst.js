// Cache-First (Phase 1 sandbox - a classic script loaded by ./sw.js via importScripts).
// cache -> (miss) -> network -> store -> respond
// Relies on DYNAMIC_CACHE, defined in sw.js.

async function cacheFirst(request) {
  const cachedResponse = await caches.match(request);
  if (cachedResponse) {
    return cachedResponse;
  }

  const networkResponse = await fetch(request);

  // fetch() resolves for 404/500 too, so only store successful responses.
  if (networkResponse.ok) {
    const cache = await caches.open(DYNAMIC_CACHE);
    // clone(): a body can be read once. The cache consumes the clone,
    // the browser gets the original.
    await cache.put(request, networkResponse.clone());
  }

  return networkResponse;
}
// NOTE: no `fetch` listener here any more. Registering listeners in several
// files meant several handlers competed for one request. sw.js owns the single
// listener and routes through requestClassify.js.
