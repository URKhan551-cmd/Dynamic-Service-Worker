import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { classifyRequest, handleFetch } from "../sw/router.js";
import { staticCache } from "../sw/config.js";
import { installEnv, setFetch, restoreFetch, ORIGIN } from "./helpers/env.js";

beforeEach(() => installEnv());
afterEach(() => restoreFetch());

// Node's Request can't set `destination`, so routing is tested with plain objects.
const r = (path, { method = "GET", mode = "cors", destination = "", origin = ORIGIN } = {}) => ({
  url: `${origin}${path}`,
  method,
  mode,
  destination,
});

const cases = [
  ["offline page -> cache-only", r("/offline.html"), "cache-only"],
  ["API GET -> network-only", r("/api/users"), "network-only"],
  ["page navigation -> network-first", r("/dashboard.html", { mode: "navigate", destination: "document" }), "network-first"],
  ["script -> cache-first", r("/js/main.js", { destination: "script" }), "cache-first"],
  ["stylesheet -> cache-first", r("/styles.css", { destination: "style" }), "cache-first"],
  ["image -> cache-first", r("/logo.png", { destination: "image" }), "cache-first"],
  ["font -> cache-first", r("/f.woff2", { destination: "font" }), "cache-first"],
  ["plain fetch() to a non-API path -> not intercepted", r("/data.json"), null],
  ["cross-origin request -> not intercepted", r("/x.js", { destination: "script", origin: "https://cdn.example.com" }), null],
  ["POST -> not intercepted", r("/api/users", { method: "POST" }), null],
  ["DELETE -> not intercepted", r("/api/users/1", { method: "DELETE" }), null],
  ["POST to offline page -> not intercepted", r("/offline.html", { method: "POST" }), null],
];

for (const [name, request, expected] of cases) {
  test(`classify: ${name}`, () => {
    assert.equal(classifyRequest(request, ORIGIN), expected);
  });
}

test("rule order: /offline.html wins over navigation", () => {
  assert.equal(classifyRequest(r("/offline.html", { mode: "navigate" }), ORIGIN), "cache-only");
});

test("rule order: /api/ wins over a script destination", () => {
  assert.equal(classifyRequest(r("/api/x.js", { destination: "script" }), ORIGIN), "network-only");
});

test("handleFetch: un-routed requests do NOT call respondWith (browser handles them)", () => {
  let called = false;
  handleFetch({ request: r("/data.json"), respondWith: () => (called = true) });
  assert.equal(called, false);
});

test("handleFetch: a routed request gets exactly ONE respondWith", async () => {
  await (await caches.open(staticCache)).put(`${ORIGIN}/offline.html`, new Response("offline"));
  const owners = [];
  handleFetch({ request: r("/offline.html"), respondWith: (p) => owners.push(p) });

  assert.equal(owners.length, 1);
  assert.equal(await (await owners[0]).text(), "offline");
});

test("handleFetch: /api/ goes to the network", async () => {
  const calls = setFetch(() => new Response("{}"));
  const owners = [];
  handleFetch({ request: new Request(`${ORIGIN}/api/time`), respondWith: (p) => owners.push(p) });
  await owners[0];
  assert.deepEqual(calls, [`${ORIGIN}/api/time`]);
});
