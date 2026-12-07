// ============================================================================
// config.js - single source of truth for every tunable value in the worker.
//
// Why: if each module invented its own cache name, a version bump would have to
// be repeated in many files and one forgotten file would silently use the old
// cache. Every other module imports from here.
// ============================================================================

export const cachePrefix = "dynamic-sw-lab";

// Bump this when the app shell changes (new precached files, etc.).
// New version => new cache names => the new worker installs fresh caches and
// onActivate() deletes every older cache that starts with `cachePrefix`.
export const cacheVersion = "v3";

// Three caches, three jobs:
export const staticCache = `${cachePrefix}-static-${cacheVersion}`;                 // precached app shell (install time)
export const runTimeCache = `${cachePrefix}-runtime-${cacheVersion}`;               // responses discovered while the app runs
export const runTimeMetaDataCache = `${cachePrefix}-metadata-${cacheVersion}`;      // request URL -> { cachedAt } for expiry

// Files downloaded during `install`. If ANY of these fails, the install fails
// (cache.addAll is all-or-nothing) and the old worker keeps running.
export const appShellFiles = [
  "./",
  "./index.html",
  "./offline.html",
  "./styles.css",
  "./js/main.js",
];

// Absolute path of the fallback page shown when a navigation cannot be served.
export const offlineUrl = "/offline.html";

// Retention policy for the runtime cache.
export const runTimeCacheLimits = {
  maxEntries: 100,                      // FIFO eviction beyond this
  maxAgeSeconds: 7 * 24 * 60 * 60,      // 7 days
};

// Network-First gives the network this long before falling back to the cache.
export const networkTimeoutMs = 3000;
