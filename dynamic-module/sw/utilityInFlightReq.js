// ============================================================================
// utilityInFlightReq.js - request de-duplication ("Single-Flight").
//
// Problem (cache stampede / thundering herd): ten parts of the page ask for the
// same uncached image at once. All ten see a cache miss, so all ten hit the
// network, and all ten write the cache. The cache can't help yet - nothing has
// been stored until the first fetch finishes.
//
// Solution: keep an in-memory Map<key, Promise<Response>> of work that is
// currently running. A second caller for the same key joins the existing
// promise instead of starting its own fetch.
//
// This Map is NOT a cache. It holds promises that haven't settled yet and an
// entry is removed as soon as its promise settles.
// ============================================================================

const inflightRequests = new Map();

function createRequestKey(request) {
  // Method + URL. (Request headers such as Accept are deliberately ignored.)
  return `${request.method}:${request.url}`;
}

/**
 * Fetch `request`, sharing one network call between concurrent identical GETs.
 *
 * @param {Request}  request
 * @param {(req: Request) => Promise<Response>} [fetcher] custom network function
 *        (e.g. one that adds a timeout). Defaults to plain fetch().
 * @returns {Promise<Response>} a response with its OWN readable body.
 */
export async function fetchDeduplicated(request, fetcher = (req) => fetch(req)) {
  // Only idempotent GETs may be shared. Never merge POST/PUT/DELETE.
  if (request.method !== "GET") {
    return fetcher(request);
  }

  const key = createRequestKey(request);

  const existing = inflightRequests.get(key);
  if (existing) {
    console.log("[Single Flight] Joining:", request.url);
    const shared = await existing;
    // A body stream can be consumed once, so every caller needs its own clone.
    return shared.clone();
  }

  console.log("[Single Flight] Starting:", request.url);

  // Start exactly one fetch for this key and publish it BEFORE awaiting, so
  // callers arriving during the await can find it.
  const requestPromise = fetcher(request);
  inflightRequests.set(key, requestPromise);

  try {
    const shared = await requestPromise;
    // The shared response is never read directly; it only acts as a source
    // for clones, so its body is always still available to clone.
    return shared.clone();
  } finally {
    // Delete only if the map still points at THIS promise (defensive: a newer
    // flight for the same key must not be removed by an older one).
    if (inflightRequests.get(key) === requestPromise) {
      inflightRequests.delete(key);
    }
  }
}

// Behaviour on failure: if the shared fetch rejects (offline/timeout), every
// joined caller rejects with the same error, and the key is cleaned up so the
// next request can try again.

// Test helper: how many flights are currently running (should be 0 when idle).
export function inflightCount() {
  return inflightRequests.size;
}
