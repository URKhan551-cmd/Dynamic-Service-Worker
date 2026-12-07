// ============================================================================
// lifecycle.js - install + activate handlers.
//
//   install  : download + store the app shell (all-or-nothing)
//   activate : delete caches from older versions, then take control of pages
// ============================================================================

import {
  staticCache,
  appShellFiles,
  cachePrefix,
  runTimeCache,
  runTimeMetaDataCache,
} from "./config.js";

export function onInstall(event) {
  console.log("[SW] Install started");

  // waitUntil keeps the worker alive until the promise settles. If it rejects,
  // the install FAILS and the previous worker (if any) keeps running.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(staticCache); // creates it if missing

      // Resolve against the worker's own URL so paths are absolute and explicit,
      // and bypass the browser HTTP cache (`cache: "reload"`) so a new version
      // never precaches a stale copy from the HTTP cache.
      const requests = appShellFiles.map(
        (path) => new Request(new URL(path, self.location.href), { cache: "reload" })
      );

      // addAll is atomic: one failed download rejects the whole install.
      await cache.addAll(requests);
      console.log("[SW] App shell cached in", staticCache);
    })()
  );
}
// GET ./index.html -> Receive HTTP res  -> store req + res in cache storage.
// event.waitUntil() is still alive until the entire async operation settles; if one resource fails to download addAll() rejects. installation fails

export function onActivate(event) {
  console.log("[SW] Activate started");

  event.waitUntil(
    (async () => {
      const currentCaches = new Set([staticCache, runTimeCache, runTimeMetaDataCache]);

      const cacheNames = await caches.keys();

      // Delete only OUR old caches (prefix match) - never another app's caches
      // on the same origin.
      const outdatedCaches = cacheNames.filter(
        (name) => name.startsWith(cachePrefix) && !currentCaches.has(name)
      );

      await Promise.all(
        outdatedCaches.map((name) => {
          console.log("[SW] Removing outdated cache:", name);
          return caches.delete(name);
        })
      );

      // Take control of already-open pages immediately. Without this, the page
      // that registered the worker stays uncontrolled until the next reload.
      // (Trade-off: old pages now talk to the new worker - safe here because
      // the caches were just versioned/cleaned above.)
      await self.clients.claim();

      console.log("[SW] Activation completed");
    })()
  );
}

// Important: Our onActivate() does not call clients.claim() yet. That is a separate lifecycle decision, and we'll cover it when we study service worker updates and client control.
