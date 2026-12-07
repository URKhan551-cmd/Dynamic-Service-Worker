// ============================================================================
// Network-First:  network (with timeout) -> success: store + respond
//                                        -> failure: runtime cache -> static cache
//
// Best for content where freshness matters but offline access is a bonus:
// HTML pages, frequently changing data.
//
// fetch() behaviour that drives the design:
//   internet down / refused / timeout -> promise REJECTS     -> use the cache
//   HTTP 404 / 500                    -> promise RESOLVES    -> return it as is
// A 500 means the server answered, so we do not silently serve yesterday's copy
// (that would be a separate "serve stale on error" policy decision).
// ============================================================================

import { staticCache, networkTimeoutMs } from "./config.js";
import { getRuntimeResponse, storeRuntimeResponseSafely } from "./cacheManager.js";
import { fetchWithTimeout } from "./timeoutNetworkReq.js";
import { fetchDeduplicated } from "./utilityInFlightReq.js";

export async function networkFirst(request, { timeoutMs = networkTimeoutMs } = {}) {
  if (request.method !== "GET") {
    return fetch(request);
  }

  let networkResponse;

  // Step 1: network, with a deadline, shared between identical concurrent calls.
  // The timeout AND the cache refresh live INSIDE the shared flight: joiners
  // share its result/failure, and the cache is written once, not once per caller.
  try {
    networkResponse = await fetchDeduplicated(request, async (req) => {
      const response = await fetchWithTimeout(req, timeoutMs);
      // Only successful responses are stored; cache errors are swallowed so a
      // good network response is never discarded (and never triggers the
      // network-failure fallback below).
      await storeRuntimeResponseSafely(req, response);
      return response;
    });
  } catch (networkError) {
    console.warn("[Network First] Network failed or timed out:", request.url, networkError);

    // Step 2: runtime cache first - it holds the most recent successful copy.
    const runTimeResponse = await getRuntimeResponse(request);
    if (runTimeResponse) {
      console.log("[Network First] Runtime cache fallback:", request.url);
      return runTimeResponse;
    }

    // Step 3: precached app shell (older, but always present after install).
    const cache = await caches.open(staticCache);
    const cachedResponse = await cache.match(request);
    if (cachedResponse) {
      console.log("[Network First] Static cache fallback:", request.url);
      return cachedResponse;
    }

    // Step 4: nothing to offer. Rethrow; the router/navigation layer decides
    // what the user sees (offline page, JSON error, ...).
    throw networkError;
  }

  // Step 5: the cache was already refreshed inside the shared flight.
  return networkResponse;
}
