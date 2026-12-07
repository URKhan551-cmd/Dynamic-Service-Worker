// waitUntil()  API 
// respondWith()  API 


// waitUntil()  fundamental API event.waitUntil()

// suppose we wanna do some background work 

// event.waitUntil(
//     updateCache() 
// )   
// **  the event has happenned but do not consider this events asynchronous
// work finished yet.

self.addEventListener("fetch", event => {
    const request = event.request;

    event.respondWith(
        handleRequest()
    )

    event.waitUntil(
        updateSomething()
    )
    
})

// distinction 
respondWith()  // controls what response does the browser receive.

waitUntil() // controls what async work should remain associated with this event.



// Notes + example (NOT loaded by anything): respondWith() vs waitUntil().
//
//   event.respondWith(promise)  -> controls WHAT RESPONSE the browser receives
//   event.waitUntil(promise)    -> controls how long the WORKER STAYS ALIVE for
//                                  background work tied to this event
//
// Without waitUntil the browser may stop the worker as soon as the response is
// delivered, killing a cache refresh that is still in flight.
//
// Example: answer from cache immediately, refresh the cache in the background.

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  event.respondWith(handleRequest(request));
  event.waitUntil(updateSomething(request));
});

async function handleRequest(request) {
  return (await caches.match(request)) || fetch(request);
}

async function updateSomething(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open("example-cache");
      await cache.put(request, response);
    }
  } catch {
    // offline: nothing to refresh
  }
}
