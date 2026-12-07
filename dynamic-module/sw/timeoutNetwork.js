// ============================================================================
// timeoutNetworkReq.js - fetch() with a deadline, built on AbortController.
//
// Why: fetch() has no built-in timeout. On a flaky ("lie-fi") connection it can
// hang for a very long time, and Network-First would never reach its cache
// fallback. We race the request against a timer and abort it when time is up.
//
// AbortController   -> owns the cancellation switch
// controller.signal -> handed to fetch() so it can observe the switch
// controller.abort()-> flips it; the fetch promise then rejects (AbortError)
// ============================================================================

export async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();

  const timeoutId = setTimeout(() => {
    console.warn(`[Timeout] Request timed out after ${timeoutMs}ms:`, request.url);
    controller.abort();
  }, timeoutMs);

  try {
    // Build a NEW Request carrying our signal; the original stays untouched.
    // Safe here because Network-First only handles GET (no body to replay).
    const timedRequest = new Request(request, { signal: controller.signal });
    return await fetch(timedRequest);
  } finally {
    // `finally` runs on success AND failure, so the timer never outlives the
    // request (acquire resource -> use it -> always release it).
    clearTimeout(timeoutId);
  }
}

// Limitation: the timer is cleared once response HEADERS arrive. A server that
// sends headers and then stalls the body is not covered by this timeout.
