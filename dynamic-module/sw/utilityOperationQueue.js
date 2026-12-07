// ============================================================================
// NOTES ONLY - this file is intentionally not imported by anything.
//
// It used to hold a second, broken copy of the queue (`const queue` that was
// later re-assigned -> TypeError). The working implementation lives in
// ./operationQueue.js. These notes are kept because they explain WHY the cache
// manager serialises reads as well as writes.
//
// A cache lookup can itself modify shared state. Suppose A.webp is expired:
//   1. Request A reads its response and metadata.
//   2. Request B refreshes A.webp and writes a new timestamp.
//   3. Request A decides the entry is expired from its EARLIER read.
//   4. Request A deletes the freshly refreshed response.
// That is a race between a read-then-delete and a write.
//
// Design rule: every operation that can modify shared cache state - including
// an expiry check that deletes - goes through the same queue (runExclusive).
// Then if a refresh runs first, the expiry check sees the new timestamp; if the
// expiry check runs first it deletes the old entry and the refresh re-creates
// it. Neither can interrupt the other's critical section.
//
// First version also serialises plain lookups (simple, easy to reason about).
// A later optimisation could allow concurrent reads without weakening safety.
// ============================================================================
export {};
