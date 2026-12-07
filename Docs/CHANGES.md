# Change log: bugs fixed and improvements made

The **architecture was not changed**: same folders, same modules, same responsibilities (entry → lifecycle → router → strategies → cache manager → queue / single-flight / timeout).
Original code is still available in git: it is the `main` branch (commit `27d3400`). See any original file with `git show main:dynamic-module/sw/router.js`.

Summary: **the module worker could not load at all** (syntax errors and unresolved imports), then several logic bugs sat behind that. All are fixed and covered by tests.

Contents: [A. Crash-level bugs](#a-crash-level-bugs-the-worker-could-not-load-or-install) · [B. Logic bugs](#b-logic-bugs-found-behind-the-crashes) ·
[C. Design improvements](#c-design-improvements) · [D. Additions](#d-additions) · [E. Phase 1 sandbox](#e-phase-1-sandbox-root-files) · [F. Verification](#f-how-this-was-verified) · [G. Not changed](#g-intentionally-not-changed)

---

## A. Crash-level bugs (the worker could not load or install)

| # | File | Original problem | Effect | Fix |
| --- | --- | --- | --- | --- |
| A1 | `sw.js` | `import … from "./sw/lifecycle"` (no `.js`) | Browsers don't guess extensions ⇒ module fails to load | Added `.js` |
| A2 | `sw/router.js` | Imported `cacheFisrt` (typo); the module exports `cacheFirst` | Link error: worker fails to start | Correct name |
| A3 | `sw/strategiesCacheFirst.js` | Imported `./utilInFlightReq.js`; file is `utilityInFlightReq.js` | Module not found | Correct path |
| A4 | `sw/strategiesNetwrokFirst.js` | Filename typo, while router & navigationFallback import `strategiesNetworkFirst.js` | Module not found | `git mv` to the correct name |
| A5 | `sw/strategiesNetworkFirst.js` | Imported `fetchWithTimeout` from non-existent `./utilResponse.js` | Module not found | Import from `./timeoutNetworkReq.js` |
| A6 | `sw/cacheManager.js` | Imported `../config.js` and `../utils/operationQueue.js` (wrong paths) and `RUNTIME_CACHE…` names that `config.js` doesn't export | Module not found / missing exports | `./config.js`, `./operationQueue.js`, real export names |
| A7 | `sw/cacheManager.js` | ~10 lines of **un-commented prose** at the end ("This is a mini database transaction pattern.") | `SyntaxError` | Moved the reasoning into proper comments / docs |
| A8 | `sw/operationQueue.js` | Exported `runExcluisve` (typo) while everyone imports `runExclusive` | Missing export | Fixed name |
| A9 | `sw/operationQueue.js` | A demo with **top-level `await`** ran on import | Not allowed in service workers; also executes demo code in production | Removed; became `tests/operationQueue.test.js` |
| A10 | `sw/timeoutNetworkReq.js` | Scratch notes with duplicate `const controller`, top-level `await fetch("/api/data")`, a stray `return` | `SyntaxError` | Only `fetchWithTimeout` remains; notes became comments |
| A11 | `sw/strategiesCacheOnly.js` | `retturn cachedResponse;` | `SyntaxError` | Fixed |
| A12 | `sw/lifecycle.js` | `cacheName.filter(...)` (variable is `cacheNames`) | `ReferenceError` on every activation | Fixed |
| A13 | `sw/navigationFallback.js` | `await import('./strategiesNetworkFirst.js')` | **Dynamic `import()` is not allowed in a service worker** (throws `TypeError`) | Static import at the top |
| A14 | `sw/utilityInFlightReq.js` | `createRequestKey(reuest)` uses `request`; `inflightRequest.get` instead of `inflightRequests` | `ReferenceError` on first use | Fixed |
| A15 | `sw/utilOperationQueue.js` | `const queue` later re-assigned; duplicate of the real queue | `TypeError` if ever imported | Converted to a notes-only file |
| A16 | `server.js` | `return res,end('File Not Found')` (comma operator) | **The response never ended**: every 404 hung the browser | `res.end(...)` via a `send()` helper |

## B. Logic bugs found behind the crashes

| # | File | Original problem | Effect | Fix |
| --- | --- | --- | --- | --- |
| B1 | `sw/strategiesNetworkFirst.js` | `fetchDeduplicated(request, (req) => fetchWithTimeout(networkTimeout))` | Passed a **number** as the request ⇒ every network-first fetch failed | `fetchWithTimeout(req, timeoutMs)` |
| B2 | `sw/strategiesCacheOnly.js` | `const cachedResponse = cache.match(request)` without `await` | A Promise is always truthy ⇒ always "hit", returned `undefined` | `await` |
| B3 | `sw/router.js` | `url.pathname === "./offline.html"` and `startsWith("./api/")` | A pathname starts with `/`, never `./` ⇒ those rules **never matched** | `/offline.html`, `/api/` |
| B4 | `sw/router.js` | `request.method !== "GET" && url.pathname === "./offline.html"` | Nonsense condition; non-GET handling didn't exist | Rule 2: non-GET is never intercepted |
| B5 | `sw/strategiesNetworkFirst.js` | Fallback checked static (install-time) cache **before** the runtime (latest) cache | Offline users saw the *oldest* copy of a page they had refreshed | Runtime first, then static |
| B6 | `sw/*` | `cache.put()` of `206` or `Vary: *` responses | Both make `put()` throw | `isCacheableResponse()` guard |
| B7 | `strategiesCacheFirst.js`, `strategiesNetworkFirst.js` | With single-flight, **each joined caller** also wrote to the cache | N callers ⇒ N identical writes (the notes list "multiple simultaneous writes" as a problem single-flight must prevent) | Write happens **inside** the shared flight ⇒ 1 fetch + 1 write |
| B8 | `sw/lifecycle.js` | `cache.addAll(["./index.html", …])` used the HTTP cache | A new version could precache a stale copy | `Request(url, { cache: "reload" })` with absolute URLs |
| B9 | `sw/lifecycle.js` | No `clients.claim()` | The page that registered the worker stayed uncontrolled until a reload; `main.js` showed "reload after activation" | `await self.clients.claim()` after cleanup |
| B10 | `server.js` | Directory path (`/sw`) ⇒ `EISDIR` ⇒ 500 | Wrong status | `ENOENT` and `EISDIR` ⇒ 404 |
| B11 | `js/main.js`, root `app.js` | `navigator.online` (undefined) | Page **always** reported "Offline" | `navigator.onLine` |
| B12 | root `app.js` | Registered the worker twice (`./sw.js` and `/sw.js`) | Duplicate registration attempts | Once |

## C. Design improvements

| Area | Change | Why |
| --- | --- | --- |
| Router | Extracted pure `classifyRequest()` returning a strategy name; `handleFetch` maps name → handler | Unit-testable; one `respondWith` per request |
| Config | Added `offlineUrl` and `networkTimeoutMs` to `config.js` | Removes magic strings/numbers; honours the "single source of truth" rule already stated in the notes |
| Cache manager | Added `isCacheableResponse` and `storeRuntimeResponseSafely` | One place for "can we store this / never let storage errors lose a good response" |
| Network-First | `timeoutMs` option | Tests don't wait 3 s; callers can tune per use |
| Single-flight | Exported `inflightCount()` | Diagnostics and tests |
| Server | `PORT` env var; MIME types for png/jpg/webp/ico/woff/woff2/txt/svg; 405 for non-GET/HEAD; dotfile and `node_modules` hiding; `HEAD` support; exports `server` and listens only when run directly | Safer and testable |
| Page | `main.js` shows existing registration on load, online/offline state, disables the button while registering | Better feedback |
| Comments | Long scratch/essay comments replaced by concise "what and **why**" comments; the reasoning lives in `docs/` and the `.txt` notes | Readable code, nothing lost (also in git history) |
| Naming | Typos in comments, logs and the `Strategies.txt` headings fixed | Professional polish |

## D. Additions

| Addition | Purpose |
| --- | --- |
| `dynamic-module/tests/` (77 tests, built-in runner, no dependencies) + in-memory Cache API mock | Proves behaviour without a browser; regression safety |
| `npm test` script, `engines`, `description` in `package.json` | Standard project metadata |
| `/api/time` and `/slow?delay=` demo endpoints | Lets you exercise Network-Only and the timeout by hand |
| `logo.svg` + `<img>` in `index.html` | A visible Cache-First (runtime) example |
| Links panel in `index.html` | One click per strategy |
| `.gitignore` | Standard |
| `README.md` rewrite, `docs/ARCHITECTURE.md`, `docs/FILE_GUIDE.md`, `docs/INTERVIEW_PREP.md`, this file | Documentation |

## E. Phase 1 sandbox (root files)

The root files are the early classic-worker version. Repaired so they work as a coherent demo (`importScripts` + one fetch listener), **without moving anything**:

| File | Fixes |
| --- | --- |
| `sw.js` | Undefined `STATIC_CACHE`/`STATIC_ASSETS`; cache name mismatch (`dynamic-v2` vs `dynamic-v3`); `networkRequest.clone()` (should be `networkResponse`); `"fecth"` typo; three competing fetch listeners ⇒ one; `limitCacheSize` kept; `clients.claim()` |
| `cacheFirst.js`, `networkFirst.js` | Own `fetch` listener removed; only `ok` responses cached; shared `DYNAMIC_CACHE` constant |
| `staleWhileRevalidate.js` | Cache name typo (`dynamic-2`); `event.waitUntil` for the background refresh; offline no longer causes an unhandled rejection |
| `requestClassify.js` | Placeholder handlers now call the real strategies |
| `fundamentalApi.js` | Un-commented prose threw `ReferenceError`; now notes + a valid example |
| `app.js` | `navigator.onLine`; single registration |
| `styles.css` | Trailing prose (invalid CSS) turned into a comment |
| `Strategies.txt` | Typos (`CAHCE`, `installaton`, `happenned`) |

## F. How this was verified

No real browser was available in the environment where the changes were made, so verification was done as follows:

1. **Syntax**: `node --check` on every JS file (3 files failed before, 0 now).
2. **Module graph**: a script checked that every `import { … } from "./…"` points to an existing file **and** an existing export (14 files, 0 problems); `sw.js` was imported with a fake `self` and registered exactly `install`, `activate`, `fetch`.
3. **Worker rules**: confirmed no dynamic `import()` and no top-level `await` remain in worker code.
4. **Unit tests**: 77 tests against an in-memory Cache API mock (real worker modules).
5. **Mutation check**: 8 original bugs were re-introduced one at a time (missing `await`, no `clone()`, disabled expiry, newest-first eviction, removed origin check, deleting foreign caches, wrong `fetchWithTimeout` args, a 404 that never ends); the suite failed each time.
6. **Real HTTP server**: `npm start` + `curl` for `/`, `/sw.js`, `/offline.html`, `/js/main.js`, `/api/time`, 404, directory, traversal, dotfile, and `POST`.
7. **Phase 1 worker**: executed in a `vm` sandbox with the same mock to check install / activate / fetch routing.

**Please still do the manual browser walkthrough in the README** before your interview: real browsers add scope rules, update checks and DevTools behaviour that a mock cannot reproduce.

## G. Intentionally not changed

- Folder structure, file names (except the one misspelt `strategiesNetwrokFirst.js`) and module responsibilities.
- FIFO eviction, the 7-day / 100-entry limits, the `v3` cache version, the three-cache layout, the metadata-key scheme.
- Network-Only still lets failures propagate (your notes call that out as deliberate).
- The `.txt` learning notes (including the duplicated `opsQueue.txt` / `operationQueue.txt`).
- No `skipWaiting()` (deliberate; see ARCHITECTURE §7).
