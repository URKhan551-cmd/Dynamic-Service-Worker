import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cacheFirst } from "../sw/strategiesCacheFirst.js";
import { networkFirst } from "../sw/strategiesNetworkFirst.js";
import { networkOnly } from "../sw/strategiesNetworkOnly.js";
import { cacheOnly } from "../sw/strategiesCacheOnly.js";
import { putRuntimeResponse, getRuntimeResponse } from "../sw/cacheManager.js";
import { staticCache, runTimeCache } from "../sw/config.js";
import { installEnv, setFetch, restoreFetch, req, sleep } from "./helpers/env.js";

beforeEach(() => installEnv());
afterEach(() => restoreFetch());

const seedStatic = async (path, body) =>
  (await caches.open(staticCache)).put(req(path), new Response(body));
const offline = () => {
  throw new TypeError("Failed to fetch");
};

// ----------------------------------------------------------------- Cache-First
test("cache-first: static cache hit never touches the network", async () => {
  const calls = setFetch(() => new Response("net"));
  await seedStatic("/styles.css", "static-css");

  const res = await cacheFirst(req("/styles.css"));
  assert.equal(await res.text(), "static-css");
  assert.equal(calls.length, 0);
});

test("cache-first: runtime cache hit never touches the network", async () => {
  const calls = setFetch(() => new Response("net"));
  await putRuntimeResponse(req("/logo.png"), new Response("runtime-logo"));

  const res = await cacheFirst(req("/logo.png"));
  assert.equal(await res.text(), "runtime-logo");
  assert.equal(calls.length, 0);
});

test("cache-first: miss -> network -> stored; second call is served from cache", async () => {
  const calls = setFetch(() => new Response("from-network"));

  const first = await cacheFirst(req("/logo.png"));
  assert.equal(await first.text(), "from-network");
  assert.equal(calls.length, 1);

  const second = await cacheFirst(req("/logo.png"));
  assert.equal(await second.text(), "from-network");
  assert.equal(calls.length, 1, "no second network call");
});

test("cache-first: a 404 is returned to the page but NOT cached", async () => {
  setFetch(() => new Response("missing", { status: 404 }));

  const res = await cacheFirst(req("/missing.png"));
  assert.equal(res.status, 404);
  assert.equal(await getRuntimeResponse(req("/missing.png")), undefined);
});

test("cache-first: concurrent misses for the same URL cause ONE network call", async () => {
  const calls = setFetch(async () => {
    await sleep(20);
    return new Response("shared");
  });

  const results = await Promise.all(Array.from({ length: 5 }, () => cacheFirst(req("/big.png"))));
  assert.equal(calls.length, 1);
  assert.deepEqual(await Promise.all(results.map((r) => r.text())), Array(5).fill("shared"));
});

test("cache-first: a cache WRITE failure still returns the network response", async () => {
  setFetch(() => new Response("good"));
  const runtime = await caches.open(runTimeCache);
  runtime.put = async () => {
    throw new Error("QuotaExceededError");
  };

  const res = await cacheFirst(req("/a.png"));
  assert.equal(await res.text(), "good");
});

test("cache-first: non-GET goes straight to the network", async () => {
  const calls = setFetch(() => new Response("posted"));
  const res = await cacheFirst(req("/x", { method: "POST", body: "1" }));
  assert.equal(await res.text(), "posted");
  assert.equal(calls.length, 1);
});

// --------------------------------------------------------------- Network-First
test("network-first: success returns the network response and refreshes the cache", async () => {
  setFetch(() => new Response("fresh"));
  const res = await networkFirst(req("/page"));
  assert.equal(await res.text(), "fresh");

  const cached = await getRuntimeResponse(req("/page"));
  assert.equal(await cached.text(), "fresh");
});

test("network-first: offline -> falls back to the runtime cache", async () => {
  await putRuntimeResponse(req("/page"), new Response("last-good"));
  setFetch(offline);
  const res = await networkFirst(req("/page"));
  assert.equal(await res.text(), "last-good");
});

test("network-first: offline and no runtime entry -> falls back to the static cache", async () => {
  await seedStatic("/index.html", "shell");
  setFetch(offline);
  const res = await networkFirst(req("/index.html"));
  assert.equal(await res.text(), "shell");
});

test("network-first: runtime copy is preferred over the (older) precached copy", async () => {
  await seedStatic("/index.html", "precached-old");
  await putRuntimeResponse(req("/index.html"), new Response("runtime-new"));
  setFetch(offline);
  const res = await networkFirst(req("/index.html"));
  assert.equal(await res.text(), "runtime-new");
});

test("network-first: offline with nothing cached rethrows the network error", async () => {
  setFetch(offline);
  await assert.rejects(networkFirst(req("/never-seen")), /Failed to fetch/);
});

test("network-first: HTTP 500 is returned as-is and does NOT overwrite a good cached copy", async () => {
  await putRuntimeResponse(req("/page"), new Response("good-copy"));
  setFetch(() => new Response("server error", { status: 500 }));

  const res = await networkFirst(req("/page"));
  assert.equal(res.status, 500);

  const cached = await getRuntimeResponse(req("/page"));
  assert.equal(await cached.text(), "good-copy");
});

test("network-first: a hanging request is aborted after the timeout and the cache is used", async () => {
  await putRuntimeResponse(req("/page"), new Response("cached-copy"));
  // Simulates a connection that never answers; only the abort signal ends it.
  setFetch(
    (request) =>
      new Promise((_, reject) =>
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError"))
        )
      )
  );

  const started = Date.now();
  const res = await networkFirst(req("/page"), { timeoutMs: 50 });
  assert.equal(await res.text(), "cached-copy");
  assert.ok(Date.now() - started < 1000, "did not wait for the hanging request");
});

test("network-first: non-GET goes straight to the network", async () => {
  const calls = setFetch(() => new Response("ok"));
  await networkFirst(req("/x", { method: "POST", body: "1" }));
  assert.equal(calls.length, 1);
});

// ----------------------------------------------------------------- Network-Only
test("network-only: passes the network response through and never writes the cache", async () => {
  setFetch(() => new Response('{"balance":1200}'));
  const res = await networkOnly(req("/api/balance"));
  assert.equal(await res.text(), '{"balance":1200}');
  assert.equal((await caches.keys()).length, 0);
});

test("network-only: a network failure propagates (no cache substitution)", async () => {
  setFetch(offline);
  await assert.rejects(networkOnly(req("/api/balance")), /Failed to fetch/);
});

// ------------------------------------------------------------------- Cache-Only
test("cache-only: hit returns the precached response", async () => {
  await seedStatic("/offline.html", "offline-page");
  const res = await cacheOnly(req("/offline.html"));
  assert.equal(await res.text(), "offline-page");
});

test("cache-only: miss returns an explicit 504, never undefined", async () => {
  const res = await cacheOnly(req("/offline.html"));
  assert.equal(res.status, 504);
});

test("cache-only: non-GET is rejected with 405", async () => {
  const res = await cacheOnly(req("/offline.html", { method: "POST", body: "1" }));
  assert.equal(res.status, 405);
});

// ------------------------------------------------- single-flight WRITES (regression)
test("cache-first: 5 concurrent misses => 1 network call AND 1 cache write", async () => {
  setFetch(async () => {
    await sleep(20);
    return new Response("shared");
  });
  const runtime = await caches.open(runTimeCache);
  let writes = 0;
  const realPut = runtime.put.bind(runtime);
  runtime.put = (...args) => {
    writes++;
    return realPut(...args);
  };

  await Promise.all(Array.from({ length: 5 }, () => cacheFirst(req("/big.png"))));
  assert.equal(writes, 1);
});

test("network-first: 5 concurrent requests => 1 network call AND 1 cache write", async () => {
  const calls = setFetch(async () => {
    await sleep(20);
    return new Response("page");
  });
  const runtime = await caches.open(runTimeCache);
  let writes = 0;
  const realPut = runtime.put.bind(runtime);
  runtime.put = (...args) => {
    writes++;
    return realPut(...args);
  };

  const results = await Promise.all(Array.from({ length: 5 }, () => networkFirst(req("/page"))));
  assert.equal(calls.length, 1);
  assert.equal(writes, 1);
  assert.deepEqual(await Promise.all(results.map((r) => r.text())), Array(5).fill("page"));
});

test("network-first: a cache WRITE failure does not trigger the offline fallback", async () => {
  setFetch(() => new Response("live"));
  await seedStatic("/page", "stale-static");
  const runtime = await caches.open(runTimeCache);
  runtime.put = async () => {
    throw new Error("QuotaExceededError");
  };

  const res = await networkFirst(req("/page"));
  assert.equal(await res.text(), "live"); // network answer, not the stale static copy
});
