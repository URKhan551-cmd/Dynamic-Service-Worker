// ============================================================================
// Cache-First:  cache -> (miss) -> network -> store -> respond
//
// Best for resources that rarely change or are versioned: scripts, styles,
// images, fonts. Fastest possible answer, works offline once cached.
// Trade-off: the user can see an OLD copy until the cache version is bumped
// (static) or the entry expires (runtime).
//
// Lookup order:  static cache (app shell)  ->  runtime cache (managed, expiring)
// ============================================================================

import { staticCache } from "./config.js";
import { getRuntimeResponse, storeRuntimeResponseSafely } from "./cacheManager.js";
import { fetchDeduplicated } from "./utilityInFlightReq.js";

export async function cacheFirst(request) {
  // Only GET is cacheable. Anything else goes straight to the network.
  if (request.method !== "GET") {
    return fetch(request);
  }

  // 1. Precached app shell.
  const cache = await caches.open(staticCache);
  const cachedResponse = await cache.match(request);
  if (cachedResponse) {
    console.log("[Cache First] Static cache hit:", request.url);
    return cachedResponse;
  }

  // 2. Managed runtime cache (returns undefined if missing / expired / invalid).
  const runTimeResponse = await getRuntimeResponse(request);
  if (runTimeResponse) {
    console.log("[Cache First] Runtime cache hit:", request.url);
    return runTimeResponse;
  }

  // 3. Miss everywhere -> network. Concurrent identical requests share ONE
  //    flight, and the cache write happens INSIDE that flight, so it also
  //    happens once (not once per joined caller).
  console.log("[Cache First] Cache miss:", request.url);
  const networkResponse = await fetchDeduplicated(request, async (req) => {
    const response = await fetch(req);
    // fetch() resolves for 404/500 too (valid HTTP responses), so the manager
    // checks `ok` etc. before storing. The manager clones the body.
    await storeRuntimeResponseSafely(req, response);
    return response;
  });

  // 4. Hand the response to the browser (each caller received its own clone).
  return networkResponse;
}
