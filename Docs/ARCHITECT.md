# Architecture

This document explains **how the pieces fit together and why they are shaped this way**.
For a file-by-file tour see [`FILE_GUIDE.md`](FILE_GUIDE.md).

Contents: [1. Layers](#1-layers-and-responsibilities) · [2. Lifecycle](#2-lifecycle) · [3. Request flows](#3-request-flows) ·
[4. Cache layout](#4-cache-layout) · [5. Concurrency design](#5-concurrency-design) · [6. Failure matrix](#6-failure-matrix) ·
[7. Design decisions](#7-design-decisions) · [8. Security](#8-security-notes) · [9. Extending](#9-how-to-extend)

---

## 1. Layers and responsibilities

The most important idea in the project: **each module has exactly one job**.

| Layer | Module(s) | Responsibility | Knows about |
| --- | --- | --- | --- |
| Entry | `sw.js` | Wire browser events to handlers | lifecycle, router |
| Configuration | `sw/config.js` | Names, versions, limits, file lists | nothing |
| Lifecycle | `sw/lifecycle.js` | Install (precache), activate (cleanup, claim) | config |
| Routing | `sw/router.js` | Decide **which** strategy applies | config, strategies |
| Strategies | `strategies*.js`, `navigationFallback.js` | Implement **how** a policy works | cache manager, utilities, config |
| Cache layer | `sw/cacheManager.js` | Store / validate / expire / evict runtime entries | config, queue |
| Concurrency | `sw/operationQueue.js`, `sw/utilityInFlightReq.js` | Serialise cache work, share in-flight fetches | nothing |
| Network helper | `sw/timeoutNetworkReq.js` | fetch with deadline | nothing |
| Page | `js/main.js` | Register the worker, show status | (browser APIs) |

```text
sw.js
 ├── lifecycle.js ─────────────► config.js
 └── router.js ────────────────► config.js
      ├── strategiesCacheOnly.js ─► config.js
      ├── strategiesNetworkOnly.js
      ├── strategiesCacheFirst.js ─┬─► cacheManager.js ─► operationQueue.js, config.js
      │                            └─► utilityInFlightReq.js
      └── navigationFallback.js ─► strategiesNetworkFirst.js ─┬─► cacheManager.js
                                                              ├─► timeoutNetworkReq.js
                                                              └─► utilityInFlightReq.js
```

Dependencies only point **downwards**. Nothing in the cache layer knows about routing; nothing in routing knows how responses are stored.
That is why each layer can be unit-tested alone (see `tests/`).

## 2. Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Installing: navigator.serviceWorker.register()
    Installing --> Waiting: install handler resolved
    Installing --> Redundant: install handler rejected
    Waiting --> Activating: no older worker OR old tabs closed OR skipWaiting()
    Activating --> Activated: activate handler resolved
    Activated --> Redundant: replaced by a newer worker
```

| Phase | Code | What happens here |
| --- | --- | --- |
| Register | `js/main.js` → `register("./sw.js", { type: "module" })` | Browser downloads `sw.js`, decides the **scope** (its directory → `/`) |
| Install | `onInstall` | Opens `staticCache`, downloads every `appShellFiles` entry with `cache: "reload"`, stores them via `addAll` (**atomic**) |
| Waiting | _(automatic)_ | If an older worker still controls tabs, the new one waits. We deliberately do **not** call `skipWaiting()` |
| Activate | `onActivate` | Deletes caches that start with `cachePrefix` but are not the current three; then `clients.claim()` |
| Control | `handleFetch` | From now on every same-scope fetch event goes through the router |

Key facts to remember:

- `event.waitUntil(promise)` keeps the worker alive until the promise settles; **a rejection fails the install**.
- A new worker never takes over pages mid-visit unless you opt in (`skipWaiting` / `claim`). That protects users from a page and a worker of different versions talking to each other.
- The browser re-checks `sw.js` (and the modules it imports) for **byte differences**; any change triggers a new install cycle.
- The worker is **event-driven**: the browser may stop it when idle and start it again for the next event. Global variables do **not** survive; persistent state must live in Cache Storage / IndexedDB.

## 3. Request flows

### 3.1 Cache-First (script, style, image, font)

```text
request ─► static cache? ──hit──────────────────────────────► respond
              │ miss
              ▼
          runtime cache (managed)? ──hit (fresh, valid)─────► respond
              │ miss / expired / invalid
              ▼
          single-flight fetch ──► [ fetch → store in runtime cache ] ──► respond
                                    (one fetch + one write for N callers)
```

### 3.2 Network-First (page navigations)

```mermaid
sequenceDiagram
    participant P as Page
    participant R as router
    participant N as handleNavigation
    participant F as networkFirst
    participant NET as Network
    participant C as Caches
    P->>R: GET /dashboard.html (mode=navigate)
    R->>N: network-first
    N->>F: networkFirst(request)
    F->>NET: fetch (3s timeout, single-flight)
    alt network answers
        NET-->>F: 200 OK
        F->>C: store in runtime cache (+metadata)
        F-->>P: network response
    else network fails / times out
        F->>C: runtime cache?
        alt found
            C-->>P: cached page
        else not found
            F->>C: static cache?
            alt found
                C-->>P: precached page
            else not found
                F-->>N: throw
                N->>C: static cache: /offline.html
                N-->>P: offline page (or 503 text if even that is missing)
            end
        end
    end
```

Note the fallback order: **runtime first, then static**. The runtime copy was stored on the last successful visit, so it is fresher than the copy
precached at install time.

### 3.3 Network-Only (`/api/*`)

`request → fetch → response`. No cache is read or written. A network failure propagates to the page as a failed request.

### 3.4 Cache-Only (`/offline.html`)

`request → static cache → response`, or an explicit `504` if missing (never `undefined`, which is not a valid response).

## 4. Cache layout

Three caches, all prefixed `dynamic-sw-lab-` and suffixed with the version (`v3`):

| Cache | Key | Value | Written by |
| --- | --- | --- | --- |
| `…-static-v3` | URL of each app-shell file | the file's Response | `onInstall` only |
| `…-runtime-v3` | URL of any cached resource | the Response | `putRuntimeResponse` |
| `…-metadata-v3` | `https://origin/__sw_metadata__?url=<resource URL>` | JSON `{ "cachedAt": <epoch ms> }` | `putRuntimeResponse` |

**Why a separate metadata cache?** The Cache API stores no "when did *we* store this" value, and the HTTP `Date` header describes the
server's response, not our storage time. Expiry needs our own timestamp. Keeping it in a second cache leaves the real response untouched.

**Why a synthetic key?** `Cache.match()` takes a `Request`. The metadata key must be a *different* URL from the resource (so it never
collides) but derivable from it deterministically (1 resource ↔ 1 metadata record). Encoding the resource URL in a query string does both.

**Invariants** (enforced by `cacheManager.js`):

1. A servable runtime entry always has valid metadata. Otherwise it is untrusted and deleted.
2. Deleting an entry deletes its metadata too.
3. The runtime cache never exceeds `maxEntries`.
4. Cache-mutating operations never interleave (the queue).

## 5. Concurrency design

### 5.1 The problem: JavaScript is single-threaded, but `await` is a gap

```js
await runtimeCache.put(request, response.clone());   // ← other code can run here
await metadataCache.put(metadataKey, metadata);      // ← and here
```

While one request is suspended at an `await`, another fetch handler can start its own cache operation. Two writes + two eviction passes can
interleave and leave a response without metadata, evict an entry that was just written, or delete a freshly refreshed entry:

```text
A: read A.webp + metadata → looks expired
B: refresh A.webp, write new timestamp
A: …still thinks it is expired → deletes the fresh entry   ✗  (read-then-delete vs write race)
```

Cache Storage has **no transaction across two caches**, so we coordinate in code.

### 5.2 The solution: a promise-chain mutex (`runExclusive`)

```js
let queue = Promise.resolve();
export function runExclusive(operation) {
  const result = queue.then(() => operation()); // wait for everything queued before me
  queue = result.then(() => undefined, () => undefined); // keep the chain alive even if I fail
  return result; // but report MY outcome to MY caller
}
```

- Two promises on purpose: `result` reports the caller's outcome; `queue` is the scheduling chain with errors swallowed so **one failed job cannot block all later jobs**.
- `Promise.all([...])` does not serialise anything; the queue does.
- It is a **critical-section** guard (mutual exclusion for cooperating code), not an OS mutex.

### 5.3 The "Unsafe / public" pattern

```text
getRuntimeResponse()  = runExclusive( getRuntimeResponseUnsafe )
putRuntimeResponse()  = runExclusive( write + write + enforceRuntimeCacheLimitUnsafe )
enforceRuntimeCacheLimit() = runExclusive( enforceRuntimeCacheLimitUnsafe )
```

`...Unsafe` functions assume the caller already holds the queue. Calling the **public** version from inside a critical section would enqueue a job
that waits for the current job to finish — which is waiting for it: **deadlock**. So the write path calls the Unsafe eviction directly.

### 5.4 What is deliberately *not* in the queue

The **network fetch**. A fetch can take seconds; putting it in the queue would make every cache operation wait. Pattern:

```text
fetch from network (outside the queue)  →  enter queue → write response + metadata → evict → leave queue
```

### 5.5 Rollback

`putRuntimeResponse` snapshots the previous response/metadata, tries both writes, and on any failure (quota, storage error) restores the snapshot with
`Promise.allSettled` (rollback itself may fail → log, don't hide the original error) and rethrows the **original** error.

### 5.6 Single-flight (`fetchDeduplicated`)

Different problem: 10 requests for the same uncached resource → 10 cache misses → 10 network calls (**cache stampede**).

```text
inflight: Map< "GET:url" , Promise<Response> >      ← work in progress, NOT a cache
1st caller → starts fetch, publishes the promise, awaits
2nd..Nth   → find the promise, join it
settled    → key removed (only if it still points at this promise)
```

- The Map holds a **Promise**, because the Response doesn't exist yet.
- Every caller receives `response.clone()`: a body stream can be read once.
- The cache write is performed **inside** the shared flight, so it also happens once.
- Failure (offline/timeout) rejects every joined caller and the key is cleaned up, so a later request can retry.

### 5.7 Scope of both mechanisms

They coordinate code in **one worker instance**. They do not coordinate other tabs' scripts, a different worker version, or code that bypasses them.
That is acceptable here because only the worker writes these caches.

## 6. Failure matrix

| Situation | `fetch()` does… | Result in this project |
| --- | --- | --- |
| Internet down / connection refused | **rejects** | Network-First → runtime → static → offline page. Network-Only → error to page |
| Request hangs | never settles | Network-First aborts at 3 s (`AbortController`), then same as above |
| HTTP 404 / 500 | **resolves** (`ok === false`) | Returned as-is, **not cached**, does not overwrite a good cached copy |
| HTTP 206 / `Vary: *` | resolves | Not cached (`cache.put` would throw) |
| Cache write fails (quota) | — | Rollback; the network response is still delivered |
| Metadata missing / corrupt / in the future | — | Entry deleted (self-healing), treated as a miss |
| Entry older than 7 days | — | Deleted, treated as a miss |
| `offline.html` missing from cache | — | Plain-text `503` |
| A precache file 404s at install | `addAll` rejects | Install fails; the previous worker keeps running |

## 7. Design decisions

| Decision | Alternative | Why this way |
| --- | --- | --- |
| Router returns a strategy **name** (`classifyRequest`) | Router calls strategies inline | Pure function → trivially unit-testable; handler table maps name → function |
| One `respondWith` per request | Several listeners | Competing handlers fight over one request; one owner is predictable |
| Only same-origin `GET` is intercepted | Cache everything | Writes must never be cached; cross-origin responses may be opaque |
| `request.mode === "navigate"` for pages | `destination === "document"` | `navigate` identifies real page navigations (not iframes/fetches of documents) |
| Offline fallback in `navigationFallback.js` | Inside `networkFirst` | Network-First is generic and may serve JSON; an HTML page is the wrong failure for an API |
| Static `import` | Lazy `import()` | Dynamic `import()` is not allowed in a service worker |
| Cache `ok` responses only | Cache whatever returns | A 500 must not replace yesterday's good copy |
| Runtime fallback before static | Static first | Runtime copy is more recent than the install-time copy |
| FIFO eviction | LRU | LRU needs a metadata write per read; FIFO is cheap and good enough for a runtime cache |
| Separate metadata cache | Store timestamp in a header | Leaves the cached response untouched; simple to inspect |
| Serialise reads **and** writes | Lock only writes | An expiry check deletes, so a read can destroy a concurrent refresh |
| Network fetch outside the queue | Fetch inside | A slow fetch would block every cache operation |
| `clients.claim()` on activate | Wait for next reload | First visit becomes offline-capable immediately |
| No `skipWaiting()` | Always skip waiting | Avoids a page and a worker of different versions mixing; opt-in later via a message |
| `cache: "reload"` when precaching | Plain `addAll(strings)` | Prevents installing a stale copy from the HTTP cache |
| Module worker (`type: "module"`) | `importScripts()` | Real `import`/`export`, same as the rest of the codebase |
| `config.js` single source of truth | Constants per file | One forgotten rename would silently use an old cache |

## 8. Security notes

- Service workers require a **secure context** (HTTPS or `localhost`) because they can intercept and rewrite every request of a page.
- The worker only touches **same-origin GET** requests and never caches error responses.
- `server.js` resolves every path and checks it is inside the project root (blocks `..` traversal, including percent-encoded), hides dotfiles, and only answers `GET`/`HEAD`.
- ⚠️ The dev server serves the whole `dynamic-module` folder (including `server.js` and the `.txt` notes). Fine for a local lab; for production serve only a `public/` directory.
- Never cache responses containing personal data in a shared-computer scenario without a logout/cleanup path (not applicable to this demo, relevant in real apps).

## 9. How to extend

| Goal | Where to change |
| --- | --- |
| New strategy (e.g. Stale-While-Revalidate) | Add `strategiesStaleWhileRevalidate.js`; add a name in `classifyRequest` + `handlers` in `router.js`; add tests |
| New cached route | Add a rule in `classifyRequest` (mind the **order**) |
| Different limits / names / timeout | `sw/config.js` only |
| Ship a new app version | Bump `cacheVersion` (and add new files to `appShellFiles`) |
| "Update available" UI | In `main.js` listen for `registration.waiting`, `postMessage({type:"SKIP_WAITING"})`; in `sw.js` handle the `message` event → `self.skipWaiting()` |
| True LRU | On read, update `cachedAt` (or a `lastAccess`) in metadata inside the queue; evict by that field |
