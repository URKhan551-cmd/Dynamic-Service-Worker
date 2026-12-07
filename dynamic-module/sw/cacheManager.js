// ============================================================================
// cacheManager.js - storage + retention for the RUNTIME cache.
//
// Strategies (cacheFirst / networkFirst) decide WHEN to read the cache.
// This module decides HOW entries are stored, validated, expired and evicted.
//
// One logical record = two physical entries in two caches:
//
//   runTimeCache          URL            -> the real Response
//   runTimeMetaDataCache  /__sw_metadata__?url=URL -> { "cachedAt": <ms epoch> }
//
// Why metadata? We need OUR OWN "when did we store this" timestamp for expiry.
// The HTTP `Date` header describes the server's response, not our storage time.
//
// Invariants this module protects:
//   1. A servable entry always has valid metadata (otherwise it is untrusted).
//   2. Deleting an entry deletes its metadata too.
//   3. The cache never grows beyond maxEntries.
//   4. Concurrent operations never interleave (see operationQueue.js).
// ============================================================================

import {
  runTimeCache,
  runTimeMetaDataCache,
  runTimeCacheLimits,
} from "./config.js";

import { runExclusive } from "./operationQueue.js";

const { maxEntries, maxAgeSeconds } = runTimeCacheLimits;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Deterministic 1-to-1 mapping: resource URL -> metadata key.
// It must be a Request because Cache.match()/put() take Request-like keys, and
// it must be a DIFFERENT URL from the resource so it never collides with the
// real entry. Example key:  https://app/__sw_metadata__?url=https://app/a.png
function createMetadataKey(request) {
  const metadataURL = new URL("/__sw_metadata__", self.location.origin);
  metadataURL.searchParams.set("url", request.url);
  return new Request(metadataURL.href);
}

/**
 * Can this response be stored by the Cache API at all?
 * - non-OK responses (404/500) must not replace a good cached copy
 * - 206 Partial Content (e.g. video range requests): cache.put() throws
 * - `Vary: *` can never match a future request: cache.put() throws
 */
export function isCacheableResponse(response) {
  if (!response || !response.ok) return false;
  if (response.status === 206) return false;
  if (response.headers.get("Vary") === "*") return false;
  return true;
}

// Delete a response AND its metadata (invariant 2).
function deleteEntry(runtimeCache, metadataCache, request, metadataKey) {
  return Promise.all([
    runtimeCache.delete(request),
    metadataCache.delete(metadataKey),
  ]);
}

// ---------------------------------------------------------------------------
// READ  -  getRuntimeResponse()
// ---------------------------------------------------------------------------

// "Unsafe" = must only run while holding the queue (see runExclusive below).
//
// Flow: match response -> match metadata -> validate -> check age -> return.
// Anything suspicious is deleted ("self-healing") and treated as a cache miss.
async function getRuntimeResponseUnsafe(request) {
  const runtimeCache = await caches.open(runTimeCache);
  const metadataCache = await caches.open(runTimeMetaDataCache);

  const cachedResponse = await runtimeCache.match(request);
  if (!cachedResponse) {
    return undefined; // plain miss
  }

  const metadataKey = createMetadataKey(request);
  const metadataResponse = await metadataCache.match(metadataKey);

  // A response with no metadata has an unknown age, so it can't be trusted
  // (could come from old code or a half-finished write).
  if (!metadataResponse) {
    await runtimeCache.delete(request);
    console.warn("[Cache Manager] Removed response without metadata:", request.url);
    return undefined;
  }

  let metadata = null;
  try {
    metadata = await metadataResponse.json();
  } catch {
    // corrupt JSON -> handled by validation below
  }

  const cachedAt = metadata?.cachedAt;
  const now = Date.now();

  // Not a finite positive number, or in the FUTURE (clock change/corruption).
  if (!Number.isFinite(cachedAt) || cachedAt <= 0 || cachedAt > now) {
    await deleteEntry(runtimeCache, metadataCache, request, metadataKey);
    console.warn("[Cache Manager] Removed entry with invalid metadata:", request.url);
    return undefined;
  }

  const ageSeconds = (now - cachedAt) / 1000;

  if (ageSeconds > maxAgeSeconds) {
    await deleteEntry(runtimeCache, metadataCache, request, metadataKey);
    console.log("[Cache Manager] Expired:", request.url);
    return undefined;
  }

  return cachedResponse;
}

// Public read. It goes through the queue because a read can DELETE (expiry),
// and a read-then-delete racing a write could remove a freshly refreshed entry.
export function getRuntimeResponse(request) {
  return runExclusive(() => getRuntimeResponseUnsafe(request));
}

// ---------------------------------------------------------------------------
// EVICTION  -  enforceRuntimeCacheLimit()
// ---------------------------------------------------------------------------

// Must only run while holding the queue.
//
// Policy: FIFO by `cachedAt` (oldest stored first). NOT LRU - true LRU would
// need a metadata write on every read. Broken/missing metadata counts as
// cachedAt = 0, so corrupted entries are evicted first.
async function enforceRuntimeCacheLimitUnsafe() {
  const runtimeCache = await caches.open(runTimeCache);
  const metadataCache = await caches.open(runTimeMetaDataCache);

  const requests = await runtimeCache.keys();
  if (requests.length <= maxEntries) {
    return;
  }

  const entries = [];
  for (const request of requests) {
    const metadataKey = createMetadataKey(request);
    const metadataResponse = await metadataCache.match(metadataKey);

    let cachedAt = 0;
    if (metadataResponse) {
      try {
        const metadata = await metadataResponse.json();
        if (Number.isFinite(metadata?.cachedAt)) {
          cachedAt = metadata.cachedAt;
        }
      } catch {
        console.warn("[Cache Manager] Invalid metadata during eviction:", request.url);
      }
    }
    entries.push({ request, metadataKey, cachedAt });
  }

  entries.sort((a, b) => a.cachedAt - b.cachedAt); // oldest first

  const entriesToDelete = entries.slice(0, entries.length - maxEntries);

  // allSettled (not all): one failed delete must not abort the other evictions.
  const results = await Promise.allSettled(
    entriesToDelete.map(({ request, metadataKey }) =>
      deleteEntry(runtimeCache, metadataCache, request, metadataKey)
    )
  );

  const failures = results.filter((r) => r.status === "rejected");
  if (failures.length > 0) {
    console.error("[Cache Manager] Some eviction operations failed:", failures);
  }

  console.log(`[Cache Manager] Evicted ${entriesToDelete.length} entries.`);
}

// Public wrapper for standalone use. Do NOT call it from inside another
// runExclusive() block (deadlock) - putRuntimeResponse calls the Unsafe one.
export function enforceRuntimeCacheLimit() {
  return runExclusive(() => enforceRuntimeCacheLimitUnsafe());
}

// ---------------------------------------------------------------------------
// WRITE  -  putRuntimeResponse()
// ---------------------------------------------------------------------------

// Response + metadata + eviction form ONE critical section, with rollback:
//   1. remember the previous state
//   2. put response, put metadata
//   3. if either write throws (quota, etc.) -> restore previous state, rethrow
//   4. otherwise enforce the size limit inside the same critical section
//
// We clone the response because a body can be read once: the cache consumes
// the clone, the caller keeps the original to give to the browser.
export function putRuntimeResponse(request, response) {
  return runExclusive(async () => {
    const runtimeCache = await caches.open(runTimeCache);
    const metadataCache = await caches.open(runTimeMetaDataCache);

    const metadataKey = createMetadataKey(request);

    // Snapshot for rollback.
    const previousResponse = await runtimeCache.match(request);
    const previousMetadata = await metadataCache.match(metadataKey);

    try {
      await runtimeCache.put(request, response.clone());

      await metadataCache.put(
        metadataKey,
        new Response(JSON.stringify({ cachedAt: Date.now() }), {
          headers: { "Content-Type": "application/json" },
        })
      );
    } catch (writeError) {
      console.error("[Cache Manager] Write failed. Attempting rollback:", writeError);

      const rollbackResults = await Promise.allSettled([
        previousResponse
          ? runtimeCache.put(request, previousResponse.clone())
          : runtimeCache.delete(request),
        previousMetadata
          ? metadataCache.put(metadataKey, previousMetadata.clone())
          : metadataCache.delete(metadataKey),
      ]);

      const rollbackFailures = rollbackResults.filter((r) => r.status === "rejected");
      if (rollbackFailures.length > 0) {
        console.error("[Cache Manager] Rollback was incomplete:", rollbackFailures);
      }

      throw writeError; // keep the ORIGINAL error for the caller
    }

    await enforceRuntimeCacheLimitUnsafe();
  });
}

// Convenience used by the strategies: store a response if (and only if) it is
// cacheable, and NEVER let a cache failure escape - a good network response
// must still reach the page even if storage is full or unavailable.
// Returns true when the entry was stored.
export async function storeRuntimeResponseSafely(request, response) {
  if (!isCacheableResponse(response)) {
    return false;
  }
  try {
    await putRuntimeResponse(request, response);
    return true;
  } catch (cacheError) {
    console.warn("[Cache Manager] Could not update runtime cache:", request.url, cacheError);
    return false;
  }
}
