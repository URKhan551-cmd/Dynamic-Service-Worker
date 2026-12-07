import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { server } from "../server.js";

let port;
before(async () => {
  await new Promise((resolve) => server.listen(0, resolve)); // port 0 = any free port
  port = server.address().port;
});
after(() => new Promise((resolve) => server.close(resolve)));

// Raw http.request so the path is sent EXACTLY as written (fetch() would normalise "..").
const get = (path, method = "GET") =>
  new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path, method, timeout: 2000 }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    request.on("timeout", () => request.destroy(new Error("request hung")));
    request.on("error", reject);
    request.end();
  });

test("/ serves index.html", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.body, /Dynamic Service Worker Lab/);
});

test("/sw.js is served as JavaScript (required for module workers)", async () => {
  const res = await get("/sw.js");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-type"], /text\/javascript/);
});

test("sends Cache-Control: no-cache so the HTTP cache doesn't hide experiments", async () => {
  const res = await get("/styles.css");
  assert.equal(res.headers["cache-control"], "no-cache");
});

test("missing file -> 404 and the response actually ENDS (regression: `res,end` typo hung)", async () => {
  const res = await get("/nope.html");
  assert.equal(res.status, 404);
});

test("a directory path -> 404, not 500", async () => {
  assert.equal((await get("/sw")).status, 404);
});

test("directory traversal is blocked with 403", async () => {
  assert.equal((await get("/..%2f..%2fpackage.json")).status, 403);
});

test("dotfiles are hidden", async () => {
  assert.equal((await get("/.env")).status, 403);
});

test("malformed percent-encoding -> 400", async () => {
  assert.equal((await get("/%E0%A4%A")).status, 400);
});

test("non-GET/HEAD methods -> 405", async () => {
  assert.equal((await get("/", "POST")).status, 405);
});

test("/api/time returns JSON (demo endpoint for Network-Only)", async () => {
  const res = await get("/api/time");
  assert.equal(res.status, 200);
  assert.ok(Date.parse(JSON.parse(res.body).now) > 0);
});

test("/slow honours ?delay", async () => {
  const started = Date.now();
  const res = await get("/slow?delay=120");
  assert.equal(res.status, 200);
  assert.ok(Date.now() - started >= 100);
});
