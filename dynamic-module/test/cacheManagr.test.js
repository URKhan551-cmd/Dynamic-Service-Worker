import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import {
  getRuntimeResponse,
  putRuntimeResponse,
  isCacheableResponse,
} from "../sw/cacheManager.js";
import { runTimeCache, runTimeMetaDataCache, runTimeCacheLimits } from "../sw/config.js";
import { installEnv, req } from "./helpers/env.js";

const { maxEntries, maxAgeSeconds } = runTimeCacheLimits;
const T0 = 1_800_000_000_000;
let now;

beforeEach(() => {
  installEnv();
  now = T0;
  mock.method(Date, "now", () => now);
});
afterEach(() => mock.restoreAll());

const sizes = async () => ({
  responses: (await (await caches.open(runTimeCache)).keys()).length,
  metadata: (await (await caches.open(runTimeMetaDataCache)).keys()).length,
});

test("put then get returns the stored response", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("image-bytes"));
  const hit = await getRuntimeResponse(req("/a.png"));
  assert.equal(await hit.text(), "image-bytes");
});

test("get on an unknown URL is a miss (undefined)", async () => {
  assert.equal(await getRuntimeResponse(req("/nope.png")), undefined);
});

test("put leaves the ORIGINAL response body readable (cache gets a clone)", async () => {
  const original = new Response("still-readable");
  await putRuntimeResponse(req("/x"), original);
  assert.equal(await original.text(), "still-readable");
});

test("entry is served until maxAge, then expired and BOTH entries are deleted", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("v1"));

  now = T0 + (maxAgeSeconds - 1) * 1000;
  assert.ok(await getRuntimeResponse(req("/a.png")), "still fresh");

  now = T0 + (maxAgeSeconds + 1) * 1000;
  assert.equal(await getRuntimeResponse(req("/a.png")), undefined);
  assert.deepEqual(await sizes(), { responses: 0, metadata: 0 });
});

test("self-healing: a response WITHOUT metadata is removed and treated as a miss", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("v1"));
  const meta = await caches.open(runTimeMetaDataCache);
  for (const k of await meta.keys()) await meta.delete(k);

  assert.equal(await getRuntimeResponse(req("/a.png")), undefined);
  assert.deepEqual(await sizes(), { responses: 0, metadata: 0 });
});

test("self-healing: metadata with a FUTURE timestamp is invalid", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("v1"));
  const meta = await caches.open(runTimeMetaDataCache);
  const [key] = await meta.keys();
  await meta.put(key, new Response(JSON.stringify({ cachedAt: now + 60_000 })));

  assert.equal(await getRuntimeResponse(req("/a.png")), undefined);
  assert.deepEqual(await sizes(), { responses: 0, metadata: 0 });
});

test("self-healing: corrupt metadata JSON is invalid", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("v1"));
  const meta = await caches.open(runTimeMetaDataCache);
  const [key] = await meta.keys();
  await meta.put(key, new Response("{not json"));

  assert.equal(await getRuntimeResponse(req("/a.png")), undefined);
});

test("FIFO eviction keeps maxEntries and removes the OLDEST (with their metadata)", async () => {
  const total = maxEntries + 5;
  for (let i = 0; i < total; i++) {
    now = T0 + i; // strictly increasing storage time
    await putRuntimeResponse(req(`/img-${i}.png`), new Response(`body-${i}`));
  }

  assert.deepEqual(await sizes(), { responses: maxEntries, metadata: maxEntries });

  // img-0 .. img-4 were the oldest => gone; img-5 and the newest survive.
  now = T0 + total;
  for (let i = 0; i < 5; i++) assert.equal(await getRuntimeResponse(req(`/img-${i}.png`)), undefined);
  assert.ok(await getRuntimeResponse(req("/img-5.png")));
  assert.ok(await getRuntimeResponse(req(`/img-${total - 1}.png`)));
});

test("rollback: if the metadata write fails, the PREVIOUS entry is restored and the error is rethrown", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("old"));

  const meta = await caches.open(runTimeMetaDataCache);
  const realPut = meta.put.bind(meta);
  let failOnce = true;
  meta.put = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("QuotaExceededError");
    }
    return realPut(...args);
  };

  await assert.rejects(putRuntimeResponse(req("/a.png"), new Response("new")), /QuotaExceeded/);

  const hit = await getRuntimeResponse(req("/a.png"));
  assert.equal(await hit.text(), "old");
});

test("race from the notes: expiry-check + refresh submitted together never lose the refreshed entry", async () => {
  await putRuntimeResponse(req("/a.png"), new Response("stale"));
  now = T0 + (maxAgeSeconds + 10) * 1000; // entry is now expired

  // Submitted in the same tick; the queue orders them: get (deletes) -> put (re-creates).
  await Promise.all([
    getRuntimeResponse(req("/a.png")),
    putRuntimeResponse(req("/a.png"), new Response("fresh")),
  ]);

  const hit = await getRuntimeResponse(req("/a.png"));
  assert.equal(await hit.text(), "fresh");
});

test("isCacheableResponse: only OK, non-partial, non 'Vary: *' responses", () => {
  assert.equal(isCacheableResponse(new Response("ok")), true);
  assert.equal(isCacheableResponse(new Response("nf", { status: 404 })), false);
  assert.equal(isCacheableResponse(new Response("err", { status: 500 })), false);
  assert.equal(isCacheableResponse(new Response("part", { status: 206 })), false);
  assert.equal(isCacheableResponse(new Response("v", { headers: { Vary: "*" } })), false);
  assert.equal(isCacheableResponse(undefined), false);
});
