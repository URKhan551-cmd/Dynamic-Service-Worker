// ============================================================================
// operationQueue.js - a tiny promise-based mutex ("async serialisation").
//
// Problem: the runtime cache is TWO Cache objects (response + metadata) that
// must stay consistent, and Cache Storage has no cross-cache transaction.
// JavaScript is single-threaded, but every `await` lets another handler run, so
// two async cache operations can interleave and corrupt that invariant.
//
// Solution: chain every critical section onto one promise so they run one at a
// time, in submission order.
//
// Limitation: this only coordinates code that goes through THIS module instance
// (one worker context). It is not a browser-wide lock.
// ============================================================================

// Starts fulfilled: nothing to wait for, the first operation runs immediately.
let queue = Promise.resolve();

export function runExclusive(operation) {
  // Run `operation` only after everything queued before it has settled.
  const result = queue.then(() => operation());

  // Two promises on purpose:
  //   result -> reports THIS operation's outcome (value or error) to its caller
  //   queue  -> the scheduling chain; errors are swallowed so one failed
  //             operation can never block every later one.
  queue = result.then(
    () => undefined,
    () => undefined
  );

  return result;
}

// NOTE: never call runExclusive() from inside a function that is itself running
// inside runExclusive() - it would wait for itself (deadlock). That is why
// cacheManager.js has "...Unsafe" internals and public queued wrappers.
