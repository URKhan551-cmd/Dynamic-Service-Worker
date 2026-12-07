import { test } from "node:test";
import assert from "node:assert/strict";
import { runExclusive } from "../sw/operationQueue.js";
import { sleep } from "./helpers/env.js";

test("runs operations one at a time, in submission order", async () => {
  const log = [];
  const op = (name, ms) => async () => {
    log.push(`${name}:start`);
    await sleep(ms);
    log.push(`${name}:end`);
    return name;
  };

  // Promise.all does NOT serialise anything - the queue does.
  const results = await Promise.all([
    runExclusive(op("A", 30)),
    runExclusive(op("B", 10)),
    runExclusive(op("C", 5)),
  ]);

  assert.deepEqual(results, ["A", "B", "C"]);
  assert.deepEqual(log, ["A:start", "A:end", "B:start", "B:end", "C:start", "C:end"]);
});

test("a failing operation rejects its caller but does not break the queue", async () => {
  await assert.rejects(
    runExclusive(async () => {
      throw new Error("boom");
    }),
    /boom/
  );

  // Queue still usable afterwards.
  assert.equal(await runExclusive(async () => "still works"), "still works");
});

test("a synchronously throwing operation is also contained", async () => {
  await assert.rejects(
    runExclusive(() => {
      throw new Error("sync boom");
    }),
    /sync boom/
  );
  assert.equal(await runExclusive(() => 42), 42);
});
