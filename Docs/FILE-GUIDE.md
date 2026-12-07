# File guide

Every file in the repository, explained: **what it is for, how it works, what it depends on, gotchas, and what an interviewer might ask about it.**

How to read this: start with section 1 (the worker, in the order a request travels through it), then 2 (page + server), 3 (tests), 4 (notes), 5 (the Phase 1 sandbox).

| Section | Files |
| --- | --- |
| [1. The worker](#1-the-worker-dynamic-module) | `sw.js`, `sw/config.js`, `sw/lifecycle.js`, `sw/router.js`, strategies, `navigationFallback.js`, `cacheManager.js`, `operationQueue.js`, `utilityInFlightReq.js`, `timeoutNetworkReq.js`, `utilOperationQueue.js` |
| [2. Page and server](#2-page-and-server-dynamic-module) | `js/main.js`, `index.html`, `offline.html`, `styles.css`, `logo.svg`, `server.js`, `package.json` |
| [3. Tests](#3-tests-dynamic-moduletests) | `tests/helpers/env.js` and 8 test files |
| [4. Notes](#4-learning-notes-txt-files) | `explain.txt`, `ConsistNConcurrency.txt`, `sw/operationQueue.txt`, `sw/opsQueue.txt` |
| [5. Phase 1 sandbox](#5-phase-1-sandbox-repository-root) | root `index.html`, `app.js`, `sw.js`, strategy files, `Strategies.txt`, … |
| [6. Repo meta](#6-repository-meta-files) | `README.md`, `.gitignore`, `docs/*` |

---

## 1. The worker (`dynamic-module/`)

### `sw.js` — the entry point

- **Purpose:** the file the browser registers. It only *wires* three events to handlers; it contains no logic.
- **How it works:**
  ```js
  self.addEventListener("install",  onInstall);   // precache
  self.addEventListener("activate", onActivate);  // cleanup + claim
  self.addEventListener("fetch",    handleFetch); // route every request
  ```
- **Details:** `self` is the worker's global scope (no `window`, no DOM; it has `caches`, `fetch`, `clients`, `registration`). Its **location decides the default scope**: at `/sw.js` it controls the whole site; at `/app/sw.js` only `/app/…`.
- **Gotchas:** registered with `{ type: "module" }`, so `import` paths **must include `.js`** (the original had `./sw/lifecycle` without it — that kills the worker).
- **Interview:** *"Why is sw.js so small?"* — separation of concerns; the entry point is a composition root. *"Why must it be at the root?"* — scope.

### `sw/config.js` — single source of truth

- **Purpose:** every tunable value in one place so no module invents its own cache name.
- **Exports:**

  | Export | Value | Used by |
  | --- | --- | --- |
  | `cachePrefix` | `"dynamic-sw-lab"` | lifecycle (safe cleanup) |
  | `cacheVersion` | `"v3"` | builds the names below |
  | `staticCache` | `dynamic-sw-lab-static-v3` | lifecycle, cache-first, cache-only, network-first, navigation |
  | `runTimeCache` | `dynamic-sw-lab-runtime-v3` | cacheManager, lifecycle |
  | `runTimeMetaDataCache` | `dynamic-sw-lab-metadata-v3` | cacheManager, lifecycle |
  | `appShellFiles` | `./`, `./index.html`, `./offline.html`, `./styles.css`, `./js/main.js` | lifecycle |
  | `offlineUrl` | `/offline.html` | router, navigationFallback |
  | `runTimeCacheLimits` | `{ maxEntries: 100, maxAgeSeconds: 604800 }` | cacheManager |
  | `networkTimeoutMs` | `3000` | networkFirst |
- **Why bump the version?** A new version ⇒ new cache names ⇒ the new worker installs fresh caches and `onActivate` deletes the old generation. Without it Cache-First would serve stale files indefinitely.
- **Gotcha:** if any file in `appShellFiles` 404s, the **entire install fails**.
- **Interview:** *"What is your cache invalidation strategy?"* → versioned names + cleanup on activate (static), timestamps + max-age (runtime).

### `sw/lifecycle.js` — install and activate

- **`onInstall(event)`**
  1. `caches.open(staticCache)` (creates it if missing).
  2. Turns each `appShellFiles` path into an absolute `Request` (resolved against the worker URL) with `cache: "reload"` so the **HTTP cache is bypassed** and a fresh copy is stored.
  3. `cache.addAll(requests)` — atomic: one failure rejects everything.
  4. All inside `event.waitUntil(...)`: a rejection **fails the install** and the previous worker keeps running.
- **`onActivate(event)`**
  1. `caches.keys()` → names.
  2. Keep the current three; delete names that **start with `cachePrefix`** but aren't current. (Never deletes other apps' caches on the same origin.)
  3. `await self.clients.claim()` so already-open pages are controlled immediately.
- **Gotchas:** no `skipWaiting()` on purpose (see ARCHITECTURE §7). The original had a `cacheName.filter` typo (should be `cacheNames`) that threw on every activation.
- **Interview:** *"What's the difference between `skipWaiting` and `clients.claim`?"* — `skipWaiting` moves the **new worker** from waiting to activating; `claim` makes the **active worker take control of existing pages**. *"What if install fails?"* — worker becomes redundant, old one continues.

### `sw/router.js` — which strategy handles which request

- **Purpose:** *decide*, don't *do*. Rules (first match wins): other origin → ignore; non-GET → ignore; `/offline.html` → cache-only; `/api/` → network-only; `mode === "navigate"` → network-first; `script|style|image|font` → cache-first; else ignore.
- **Exports:**
  - `classifyRequest(request, origin)` — **pure function** returning `"cache-only" | "network-only" | "network-first" | "cache-first" | null`.
  - `handleFetch(event)` — calls `classifyRequest`; `null` ⇒ doesn't call `respondWith` (browser handles it); otherwise calls `respondWith(handlers[name](request))` **exactly once**.
- **Invariant:** *one intercepted request → one response owner.*
- **Gotchas:** the original compared `url.pathname` to `"./offline.html"` and `"./api/"` (never true — a pathname starts with `/`) and imported a misspelt `cacheFisrt`. Rule **order** matters (`/offline.html` before `navigate`).
- **Interview:** *"Why return a string instead of calling the strategy?"* — testability. *"What happens to a request you don't intercept?"* — normal browser behaviour.

### `sw/strategiesCacheFirst.js` — `cacheFirst(request)`

Flow: non-GET → network · **static cache** hit → return · **runtime cache** hit (fresh) → return · else **single-flight fetch**; inside that flight the response is stored via `storeRuntimeResponseSafely`; return.

- **Why `ok` matters:** `fetch()` resolves for 404/500, so success must be checked before caching.
- **Why storing is inside the flight:** N joined callers cause **one** cache write.
- **Best for:** scripts, styles, images, fonts. **Trade-off:** may show an old copy until the version is bumped (static) or the entry expires (runtime).
- **Interview:** *"Why clone?"* — body can be read once; cache gets a clone, browser gets the original (the cache manager clones internally).

### `sw/strategiesNetworkFirst.js` — `networkFirst(request, { timeoutMs })`

Flow: non-GET → network · single-flight `fetchWithTimeout` (3 s) which also refreshes the runtime cache · on **rejection** (offline/timeout) → runtime cache → static cache → rethrow.

- **Rule:** *rejected promise ⇒ fall back; resolved 404/500 ⇒ return it.* A 500 means the server answered; serving yesterday's data silently would be a separate policy.
- **Fallback order:** runtime (fresher) before static (install-time).
- **`timeoutMs` parameter** exists so tests don't wait 3 s.
- **Gotcha:** the original passed a **number** instead of the request (`fetchWithTimeout(networkTimeout)`) and imported a non-existent `./utilResponse.js`.
- **Interview:** *"Why not return cached data on a 500?"* · *"What does the timeout protect against?"* (lie-fi: connected but nothing arrives).

### `sw/strategiesNetworkOnly.js` — `networkOnly(request)`

`return fetch(request)`. No cache read/write. 404/500 resolve normally, network failure rejects, **no substitution**. Use for data that must never be stale (balances, auth).

- **Interview:** *"Why route API calls through the worker at all?"* — to make the policy explicit and observable (and a place to add logging/retry later).

### `sw/strategiesCacheOnly.js` — `cacheOnly(request)`

Non-GET → `405` · static cache hit → return it · miss → explicit `504` (`"Offline Cache Miss"`). Used for `/offline.html`, which is precached at install.

- **Gotchas fixed:** missing `await` on `cache.match()` (a Promise is always truthy ⇒ it always "hit" and returned `undefined`), and a `retturn` typo.
- **No clone needed:** the stored response goes to a single consumer.

### `sw/navigationFallback.js` — `handleNavigation(request)`

`try networkFirst` → on failure return the precached `/offline.html` → if even that is missing return a plain-text `503`.

- **Why separate from `networkFirst`:** navigation-specific policy ("pages get an HTML fallback") must not leak into a generic strategy that may serve JSON.
- **Gotcha:** uses a **static import**; the original used `await import(...)` which is **not allowed in service workers**.
- **Trade-off:** the offline page is served with status 200 (stored status), so the browser sees a "successful" navigation.

### `sw/cacheManager.js` — runtime cache storage and retention

The most substantial module. Public API:

| Function | Purpose |
| --- | --- |
| `getRuntimeResponse(request)` | Return a **fresh, valid** entry or `undefined`. Queued (an expiry check can delete). |
| `putRuntimeResponse(request, response)` | Store response + metadata, then evict. One critical section with **rollback**. |
| `enforceRuntimeCacheLimit()` | Standalone FIFO eviction (queued). |
| `isCacheableResponse(response)` | `ok`, not `206`, not `Vary: *`. |
| `storeRuntimeResponseSafely(request, response)` | Store if cacheable; swallow and log any cache error. |

Internals: `createMetadataKey` (synthetic `/__sw_metadata__?url=…` request), `getRuntimeResponseUnsafe`, `enforceRuntimeCacheLimitUnsafe`.

- **Read path:** match response → match metadata → validate `cachedAt` (finite, > 0, not in the future) → check age → return. Missing/corrupt/future/expired ⇒ **delete both and treat as a miss** (self-healing).
- **Eviction:** sort by `cachedAt` ascending, delete the oldest beyond `maxEntries`; broken metadata counts as `0` so corrupted entries go first; `Promise.allSettled` so one failed delete doesn't abort the rest. **FIFO, not LRU.**
- **Write path:** snapshot previous → put response → put metadata → on error restore snapshot + rethrow original → evict (Unsafe version, same critical section).
- **Gotchas fixed:** it imported `../config.js` and `../utils/operationQueue.js` (wrong paths) with `UPPER_SNAKE` names that didn't exist, and ended with un-commented prose (syntax error).
- **Interview:** *"Why a second cache for metadata?"* · *"Why can't the public wrapper be called inside the queue?"* (deadlock) · *"Why FIFO and not LRU?"* · *"What happens if the tab dies between the two puts?"* (response without metadata ⇒ discarded on next read).

### `sw/operationQueue.js` — `runExclusive(operation)`

A promise-chain **mutex** (see ARCHITECTURE §5.2). Two promises: `result` for the caller, `queue` (errors swallowed) for scheduling. One failing job never blocks the next.

- **Gotchas fixed:** exported the typo `runExcluisve`, and contained a **demo with top-level `await`** that would run inside the worker on import (top-level await is not allowed in service workers). The demo became `tests/operationQueue.test.js`.
- **Limits:** per worker instance; not reentrant (calling it inside itself deadlocks).
- **Interview:** *"Write runExclusive."* (whiteboard) · *"Concurrency vs parallelism?"*

### `sw/utilityInFlightReq.js` — `fetchDeduplicated(request, fetcher)`

Single-flight (ARCHITECTURE §5.6). `Map<"GET:url", Promise<Response>>`; joiners await the shared promise and receive `response.clone()`; key removed in `finally` only if it still points at this promise; non-GET bypasses. Also exports `inflightCount()` (diagnostics/tests).

- **Gotchas fixed:** a param typo (`reuest`) and a variable typo (`inflightRequest`) — both `ReferenceError`s.
- **Interview:** *"What is a cache stampede?"* · *"Why store a Promise?"* · *"Why delete only if the map still points at this promise?"* · *"What happens on failure?"*

### `sw/timeoutNetworkReq.js` — `fetchWithTimeout(request, timeoutMs)`

`AbortController` + `setTimeout`: on timeout `abort()` makes `fetch` reject (`AbortError`); `finally { clearTimeout }` releases the timer whether the request succeeded or failed. A **new** `Request(request, { signal })` is used so the original is untouched (safe because only GET is handled — no body to replay).

- **Gotchas fixed:** the file contained scratch code (duplicate `const controller`, top-level `await fetch("/api/data")`, a stray `return`) that broke the import.
- **Limit:** timer cleared at response **headers**; a stalled body isn't covered.
- **Interview:** *"Why `finally`?"* · *"Why can't fetch time out by itself?"*

### `sw/utilOperationQueue.js` — notes only

A second, broken copy of the queue (a `const queue` that is re-assigned ⇒ `TypeError`). It is imported by nothing, so it was converted into a **comment-only** file keeping its explanation of why *reads* must also be queued (the read-then-delete vs refresh race). Safe to delete if you prefer a smaller repo.

---

## 2. Page and server (`dynamic-module/`)

### `js/main.js` — page-side code

Runs in the **window**, not the worker. Registers `./sw.js` as a module worker, shows status, shows online/offline.

- `register()` → `scope`. Then `navigator.serviceWorker.ready` (resolves when a worker is **active**).
- `updateControllerStatus()` reads `navigator.serviceWorker.controller` (the worker controlling *this page*; `null` before first control).
- Listens to `controllerchange` (fired by `clients.claim()`), `online` / `offline`, and checks an existing registration on load.
- **Gotcha fixed/learned:** the property is `navigator.onLine` (capital L). `navigator.online` is `undefined`. And `onLine === true` only means "has a network", not "server reachable".

### `index.html`

Status card + register button, an `<img src="/logo.svg">` (exercises Cache-First's runtime path), and links to try every strategy. The module script is deferred automatically. The worker is **not** loaded with a `<script>` tag.

### `offline.html`

The fallback page, **precached** so it exists offline. Cache-Only serves it; `navigationFallback` returns it. Has a "Try Again" button (`location.reload()`).

### `styles.css`, `logo.svg`

Minimal dark theme (shared by every page, including the offline page). `logo.svg` is a tiny local image used to demonstrate Cache-First.

### `server.js` — dev server (Node built-ins only)

- Serves files with correct `Content-Type` (required: module workers must be JavaScript), `Cache-Control: no-cache` (stops the *HTTP* cache hiding experiments; does **not** affect Cache Storage).
- **Safety:** `path.resolve` + `path.relative` ⇒ blocks `..` traversal (also percent-encoded); hides dotfiles/`node_modules`; only `GET`/`HEAD`.
- **Status handling:** `ENOENT`/`EISDIR` → 404, bad `%`-encoding → 400, else 500.
- **Demo endpoints:** `/api/time` (JSON; Network-Only demo), `/slow?delay=ms` (HTML after a delay; timeout demo).
- Exports `server`, and only calls `listen()` when run directly — so tests can import it.
- **Gotchas fixed:** `return res,end('File Not Found')` (comma operator ⇒ the response **never ended**, the browser hung on every 404), no directory handling (500 on `/sw`), hard-coded port.

### `package.json`

`"type": "module"` (ESM everywhere), scripts `start` / `test`, `engines.node >= 20`. **No dependencies** — that is a feature (nothing to install, nothing to audit).

---

## 3. Tests (`dynamic-module/tests/`)

Run with `npm test` (Node's built-in `node:test`). They import the **real** modules and run them against a mock.

| File | Covers |
| --- | --- |
| `helpers/env.js` | In-memory **Cache API** (`MockCache`, `MockCacheStorage`): reproduces `match`→`undefined`, fresh body per `match`, `put` rejecting 206/`Vary:*`, atomic `addAll`, `caches.match` across caches. Also fake `self/location/clients` and a recording `fetch` |
| `operationQueue.test.js` | Strict ordering, failure isolation, sync throw |
| `inflight.test.js` | 10→1 fetch, independent bodies, cleanup, shared failure, non-GET, different URLs |
| `cacheManager.test.js` | Put/get, expiry boundaries, 3 self-healing cases, FIFO eviction (oldest removed with metadata), rollback, the read/refresh race, `isCacheableResponse` |
| `strategies.test.js` | Cache-First (static/runtime hit, miss→store, 404, dedupe, quota failure, non-GET), Network-First (success, runtime/static fallback, ordering, throw, 500, **timeout**, quota failure), Network-Only, Cache-Only, single write per flight |
| `router.test.js` | 12 routing cases, rule precedence, one `respondWith`, no `respondWith` when not intercepted |
| `navigationFallback.test.js` | Online, offline+visited, offline+never-seen, offline+no fallback page |
| `lifecycle.test.js` | Atomic install (+failure stores nothing), activate deletes only owned outdated caches, `claim()` called |
| `server.test.js` | `/`, MIME, `no-cache`, 404 doesn't hang, directory 404, traversal 403, dotfile 403, bad encoding 400, 405, `/api/time`, `/slow` |

**Mutation check done during development:** re-introducing each original bug (missing `await`, no `clone()`, disabled expiry, newest-first eviction, removed origin check, over-eager cache deletion, wrong `fetchWithTimeout` args, a never-ending 404) made at least one test fail.

**Not covered** (needs a real browser): scope rules, the update/waiting flow, DevTools throttling, storage quotas.

---

## 4. Learning notes (`.txt` files)

| File | Contains |
| --- | --- |
| `explain.txt` | The Cache API (`caches.open/match/keys/delete`), Cache Storage vs the HTTP cache, how `fetch` interception and `respondWith` work, the router/strategy/cache separation |
| `ConsistNConcurrency.txt` | Why the runtime cache needs consistency, the race-condition walk-through, invariants, and the intro to the promise queue |
| `sw/operationQueue.txt` | Where the queue should and should **not** be used, "not a global mutex", concurrency vs parallelism, critical section, recovery after rejection |
| `sw/opsQueue.txt` | **Identical copy** of `operationQueue.txt` (safe to delete one) |

These are valuable interview material: they record the *reasoning*, not only the code.

---

## 5. Phase 1 sandbox (repository root)

The early, flat, **classic-worker** version used while learning. It is **not** used by `dynamic-module`. To try it, serve the **repo root** on localhost (e.g. `python3 -m http.server 8000`) and open `http://localhost:8000`.

| File | Role | Notes |
| --- | --- | --- |
| `index.html`, `styles.css` | Lab page + styles | Root `styles.css` had trailing prose (invalid CSS) — now a comment |
| `app.js` | Registers `./sw.js`, shows status | Fixed `navigator.online`→`onLine`; was registering twice (`./sw.js` and `/sw.js`) |
| `sw.js` | Classic worker: precache, activate cleanup, **one** fetch listener → `handleRequestClassify`, `limitCacheSize` | Was referencing undefined `STATIC_CACHE`/`STATIC_ASSETS`, wrong cache names, a `networkRequest` typo, `"fecth"` typo and three competing fetch listeners. Loads the files below with `importScripts()` |
| `cacheFirst.js` | Cache-First function | No longer registers its own listener; only caches `ok` responses |
| `networkFirst.js` | Network-First function | Same |
| `staleWhileRevalidate.js` | **SWR**: answer from cache now, refresh in the background | Now uses `event.waitUntil` for the background refresh, handles offline without an unhandled rejection |
| `requestClassify.js` | Early router: API → network-first, static → cache-first, document → SWR | Handlers were placeholders; now wired to the real functions |
| `fundamentalApi.js` | Notes + example: `respondWith()` vs `waitUntil()` | Un-commented prose that threw a `ReferenceError` is now commented; example made valid |
| `Strategies.txt` | Strategy cheat-sheet (flows + when to use) and the **planned** folder layout | The planned `strategies/`, `cache/`, `utils/` tree differs from the flat `sw/` that was built; typos fixed |

**Where Stale-While-Revalidate lives:** only here. Porting it to the module version is the natural next step (ARCHITECTURE §9).

---

## 6. Repository meta files

| File | Role |
| --- | --- |
| `README.md` | Overview, **step-by-step run/verify/update instructions**, config, troubleshooting, limits |
| `.gitignore` | `node_modules/`, logs, `.env`, `.DS_Store` |
| `docs/ARCHITECTURE.md` | Layers, lifecycle, flows, cache layout, concurrency, decisions |
| `docs/FILE_GUIDE.md` | This file |
| `docs/INTERVIEW_PREP.md` | Pitch, Q&A, whiteboard tasks, cheat sheet, study plan |
| `docs/CHANGES.md` | Full change log: every bug, why it mattered, how it was fixed |
