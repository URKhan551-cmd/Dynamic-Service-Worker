// ============================================================================
// Network-Only:  network -> respond   (no cache read, no cache write)
//
// For data that must never be stale, e.g. /api/account/balance - showing
// yesterday's balance would be wrong, not just old.
//
// Deliberately narrow: HTTP 404/500 resolve normally, a network failure rejects.
// Either outcome propagates to the caller; no fallback is substituted.
// ============================================================================

export async function networkOnly(request) {
  console.log("[Network Only]", request.url);
  return fetch(request);
}
