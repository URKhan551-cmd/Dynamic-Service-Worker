// ============================================================================
// main.js - page-side code (runs in the window, NOT in the worker).
//
// Responsibilities: register the service worker, show its status, and show the
// browser's online/offline state. All caching logic lives in /sw.js and /sw/*.
// ============================================================================

const registerButton = document.querySelector("#register-worker");
const statusElement = document.querySelector("#sw-status");
const networkElement = document.querySelector("#network-status");

function updateControllerStatus() {
  // `controller` = the worker controlling THIS page, or null.
  // A freshly registered worker does not control the page that registered it
  // until it activates and calls clients.claim() (or the page is reloaded).
  if (navigator.serviceWorker.controller) {
    statusElement.textContent = "This page is controlled by an active service worker.";
  } else {
    statusElement.textContent =
      "No service worker currently controls this page. Reload after activation.";
  }
}

function updateNetworkStatus() {
  // Note: the property is navigator.onLine (capital L). `onLine === true` only
  // means "connected to a network", not "the internet/server is reachable".
  networkElement.textContent = navigator.onLine
    ? "Browser reports: Online"
    : "Browser reports: Offline";
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    statusElement.textContent = "Service Workers are not supported in this browser.";
    return;
  }

  registerButton.disabled = true;

  try {
    // type: "module" lets sw.js use import/export.
    const registration = await navigator.serviceWorker.register("./sw.js", { type: "module" });
    console.log("[Application] Registration:", registration);
    statusElement.textContent = `Registered successfully. Scope: ${registration.scope}`;

    // Resolves once a worker is ACTIVE for this registration.
    const readyRegistration = await navigator.serviceWorker.ready;
    console.log("[Application] Active worker:", readyRegistration.active);

    updateControllerStatus();
  } catch (error) {
    console.error("[Application] Registration failed:", error);
    statusElement.textContent = `Registration failed: ${error.message}`;
  } finally {
    registerButton.disabled = false;
  }
}

registerButton.addEventListener("click", registerServiceWorker);

window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

if ("serviceWorker" in navigator) {
  // Fires when clients.claim() hands this page to a (new) worker.
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    console.log("[Application] Controller changed:", navigator.serviceWorker.controller);
    updateControllerStatus();
  });

  // If a worker is already registered from an earlier visit, show that state
  // right away instead of "waiting for registration...".
  navigator.serviceWorker.getRegistration().then((registration) => {
    if (registration) {
      statusElement.textContent = `Already registered. Scope: ${registration.scope}`;
      updateControllerStatus();
    }
  });
}

updateNetworkStatus();
