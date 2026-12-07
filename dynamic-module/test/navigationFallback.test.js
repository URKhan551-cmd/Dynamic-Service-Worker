import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { handleNavigation } from "../sw/navigationFallback.js";
import { putRuntimeResponse } from "../sw/cacheManager.js";
import { staticCache } from "../sw/config.js";
import { installEnv, setFetch, restoreFetch, req } from "./helpers/env.js";

beforeEach(() => installEnv());
afterEach(() => restoreFetch());

const offline = () => {
  throw new TypeError("Failed to fetch");
};
const seedOfflinePage = async () =>
  (await caches.open(staticCache)).put(req("/offline.html"), new Response("OFFLINE PAGE"));

test("online: returns the page from the network", async () => {
  setFetch(() => new Response("live page"));
  const res = await handleNavigation(req("/dashboard.html"));
  assert.equal(await res.text(), "live page");
});

test("offline, never-visited page: returns offline.html", async () => {
  await seedOfflinePage();
  setFetch(offline);
  const res = await handleNavigation(req("/dashboard.html"));
  assert.equal(await res.text(), "OFFLINE PAGE");
});

test("offline, previously-visited page: returns THAT page, not the offline page", async () => {
  await seedOfflinePage();
  await putRuntimeResponse(req("/about.html"), new Response("about (cached)"));
  setFetch(offline);
  const res = await handleNavigation(req("/about.html"));
  assert.equal(await res.text(), "about (cached)");
});

test("offline and even offline.html missing: plain-text 503", async () => {
  setFetch(offline);
  const res = await handleNavigation(req("/dashboard.html"));
  assert.equal(res.status, 503);
  assert.match(await res.text(), /offline/i);
});
