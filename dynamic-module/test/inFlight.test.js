import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchDeduplicated, inflightCount } from "../sw/utilityInFlightReq.js";
import { req, sleep } from "./helpers/env.js";

test("10 concurrent identical GETs share ONE network call, each with its own body", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    await sleep(20);
    return new Response("hello");
  };

  const responses = await Promise.all(
    Array.from({ length: 10 }, () => fetchDeduplicated(req("/a.png"), fetcher))
  );

  assert.equal(calls, 1);
  // Every caller can read its body independently (clones, not a shared stream).
  const bodies = await Promise.all(responses.map((r) => r.text()));
  assert.deepEqual(bodies, Array(10).fill("hello"));
});

test("the in-flight entry is removed once the request settles", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return new Response("x");
  };

  await fetchDeduplicated(req("/b.png"), fetcher);
  assert.equal(inflightCount(), 0);

  await fetchDeduplicated(req("/b.png"), fetcher); // sequential => new flight
  assert.equal(calls, 2);
});

test("a failure is shared by joined callers and the key is cleaned up", async () => {
  let calls = 0;
  const failing = async () => {
    calls++;
    await sleep(10);
    throw new TypeError("network down");
  };

  const settled = await Promise.allSettled([
    fetchDeduplicated(req("/c.png"), failing),
    fetchDeduplicated(req("/c.png"), failing),
    fetchDeduplicated(req("/c.png"), failing),
  ]);

  assert.equal(calls, 1);
  assert.ok(settled.every((s) => s.status === "rejected"));
  assert.equal(inflightCount(), 0);

  // A later request may try again.
  const ok = await fetchDeduplicated(req("/c.png"), async () => new Response("ok"));
  assert.equal(await ok.text(), "ok");
});

test("non-GET requests are never merged", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return new Response("ok");
  };
  await Promise.all([
    fetchDeduplicated(req("/save", { method: "POST", body: "1" }), fetcher),
    fetchDeduplicated(req("/save", { method: "POST", body: "1" }), fetcher),
  ]);
  assert.equal(calls, 2);
});

test("different URLs are not merged", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    await sleep(5);
    return new Response("ok");
  };
  await Promise.all([
    fetchDeduplicated(req("/one.png"), fetcher),
    fetchDeduplicated(req("/two.png"), fetcher),
  ]);
  assert.equal(calls, 2);
});
