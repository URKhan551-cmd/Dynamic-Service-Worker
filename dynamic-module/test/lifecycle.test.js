import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { onInstall, onActivate } from "../sw/lifecycle.js";
import {
  staticCache,
  runTimeCache,
  runTimeMetaDataCache,
  appShellFiles,
  cachePrefix,
} from "../sw/config.js";
import { installEnv, setFetch, restoreFetch, ORIGIN } from "./helpers/env.js";

let env;
beforeEach(() => {
  env = installEnv();
});
afterEach(() => restoreFetch());

// Minimal ExtendableEvent: captures the promise handed to waitUntil().
const makeEvent = () => {
  const event = { pending: undefined, waitUntil(p) { event.pending = p; } };
  return event;
};

test("install: precaches every app-shell file under absolute same-origin URLs", async () => {
  const calls = setFetch(() => new Response("ok"));
  const event = makeEvent();
  onInstall(event);
  await event.pending;

  assert.equal(calls.length, appShellFiles.length);
  assert.ok(calls.every((u) => u.startsWith(ORIGIN)));
  assert.ok(calls.includes(`${ORIGIN}/offline.html`));
  assert.ok(calls.includes(`${ORIGIN}/js/main.js`));

  const cache = await caches.open(staticCache);
  assert.equal((await cache.keys()).length, new Set(calls).size);
});

test("install is ALL-OR-NOTHING: one missing file fails the install and stores nothing", async () => {
  setFetch((request) =>
    request.url.endsWith("/offline.html") ? new Response("nf", { status: 404 }) : new Response("ok")
  );
  const event = makeEvent();
  onInstall(event);

  await assert.rejects(event.pending, /offline\.html/);
  const cache = await caches.open(staticCache);
  assert.equal((await cache.keys()).length, 0);
});

test("activate: deletes OUR outdated caches, keeps current ones and foreign ones, then claims clients", async () => {
  for (const name of [
    `${cachePrefix}-static-v1`,
    `${cachePrefix}-runtime-v2`,
    staticCache,
    runTimeCache,
    runTimeMetaDataCache,
    "some-other-app-cache",
  ]) {
    await caches.open(name);
  }

  const event = makeEvent();
  onActivate(event);
  await event.pending;

  const remaining = new Set(await caches.keys());
  assert.deepEqual(
    remaining,
    new Set([staticCache, runTimeCache, runTimeMetaDataCache, "some-other-app-cache"])
  );
  assert.equal(env.claim.calls, 1);
});
