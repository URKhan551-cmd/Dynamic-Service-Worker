// ============================================================================
// router.js - decides WHICH strategy handles each request.
//
// Separation of responsibilities:
//   router     decides which policy applies
//   strategies implement how the policy works
//   cache layer manages stored responses
//   lifecycle  manages install / activate
//
// Routing invariant: one intercepted request has exactly ONE response owner.
// ============================================================================

import { offlineUrl } from "./config.js";
import { cacheFirst } from "./strategiesCacheFirst.js";
import { cacheOnly } from "./strategiesCacheOnly.js";
import { networkOnly } from "./strategiesNetworkOnly.js";
import { handleNavigation } from "./navigationFallback.js";

// request.destination values that are safe to serve cache-first.
const cacheFirstDestinations = new Set(["script", "style", "image", "font"]);

const handlers = {
  "cache-only": cacheOnly,
  "network-only": networkOnly,
  "network-first": handleNavigation, // Network-First + offline fallback page
  "cache-first": cacheFirst,
};

/**
 * Pure routing decision (easy to unit test). Returns a strategy name, or
 * `null` meaning "do not intercept - let the browser handle it normally".
 * Rule ORDER matters: the first matching rule wins.
 */
export function classifyRequest(request, origin = self.location.origin) {
  const url = new URL(request.url);

  // Rule 1: only our own origin. Cross-origin responses may be opaque.
  if (url.origin !== origin) return null;

  // Rule 2: only GET is ever intercepted (POST/PUT/DELETE go to the network untouched).
  if (request.method !== "GET") return null;

  // Rule 3: the offline fallback page is served from the precache only.
  if (url.pathname === offlineUrl) return "cache-only";

  // Rule 4: API calls must be fresh.
  // Assumes an /api/ prefix; a separate API domain is ignored by Rule 1.
  if (url.pathname.startsWith("/api/")) return "network-only";

  // Rule 5: page navigations - fresh when possible, offline page otherwise.
  // `mode === "navigate"` is the reliable signal for a real page navigation.
  if (request.mode === "navigate") return "network-first";

  // Rule 6: static resources - fast and offline-friendly.
  if (cacheFirstDestinations.has(request.destination)) return "cache-first";

  // Anything else (e.g. fetch() to a non-API path): not intercepted.
  return null;
}

export function handleFetch(event) {
  const strategy = classifyRequest(event.request);
  if (!strategy) return; // not calling respondWith => browser handles it

  console.log(`[Router] ${strategy}:`, event.request.url);
  event.respondWith(handlers[strategy](event.request));
}
