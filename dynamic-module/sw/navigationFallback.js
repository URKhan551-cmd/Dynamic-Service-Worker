// ============================================================================
// navigationFallback.js - what the user sees when a PAGE can't be provided.
//
// Scenario: user opens /dashboard.html, never visited it, and is offline.
//   Network-First -> network fails -> no runtime entry -> no static entry -> throws.
// Without this layer the browser shows its own "no internet" error page.
//
// Why NOT inside networkFirst()? Network-First is a generic strategy; later it
// may serve an API call, and an HTML page is the wrong answer to a failed JSON
// request. Navigation-specific policy belongs to the router layer.
//
//   networkFirst()      -> network vs cache behaviour (reusable)
//   handleNavigation()  -> "page requests get offline.html" (HTML-specific)
// ============================================================================

import { staticCache, offlineUrl } from "./config.js";
// NOTE: static import on purpose. Dynamic `import()` is NOT allowed inside a
// service worker global scope (it throws TypeError), so all modules must be
// imported statically at the top level.
import { networkFirst } from "./strategiesNetworkFirst.js";

export async function handleNavigation(request) {
  try {
    return await networkFirst(request);
  } catch (error) {
    console.warn("[Navigation Fallback] Navigation failed:", request.url, error);

    // Absolute URL = explicit cache key; avoids relative-URL resolution surprises.
    const cache = await caches.open(staticCache);
    const offlinePage = await cache.match(new URL(offlineUrl, self.location.origin).href);

    if (offlinePage) {
      console.log("[Navigation Fallback] Returning offline.html");
      return offlinePage;
    }

    // Last resort: even the fallback page is missing (e.g. install never completed).
    return new Response("You are offline and the fallback page is unavailable.", {
      status: 503,
      statusText: "Service Unavailable",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

// Trade-off: offline.html is served with its stored status (200), so the
// browser treats it as a successful navigation. Acceptable for this project.
