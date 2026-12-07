// Phase 1 sandbox page script (see dynamic-module/js/main.js for the final version).
const statusElement = document.querySelector("#sw-status");
const networkElement = document.querySelector("#network-status");
const checkButton = document.querySelector("#check-worker");

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    statusElement.textContent = "Service workers are not supported in this browser.";
    return;
  }

  try {
    // `registration` is an object describing this worker registration.
    // A successful register() does NOT mean the worker has finished installing
    // or that it controls the current page yet.
    const registration = await navigator.serviceWorker.register("./sw.js");
    // `scope` = which URLs the worker may control (derived from sw.js location).
    statusElement.textContent = `Registered. Scope: ${registration.scope}`;
    console.log("Registration", registration);
  } catch (error) {
    // Causes: missing file, invalid JavaScript, unsuitable scope, insecure context.
    statusElement.textContent = "Registration failed. Check the console.";
    console.error("Service worker registration failed:", error);
  }
}

function updateNetworkStatus() {
  // navigator.onLine (capital L). The old code used `navigator.online`, which is
  // undefined, so the page always said "Offline".
  networkElement.textContent = navigator.onLine
    ? "Browser reports: Online"
    : "Browser reports: Offline";
}

checkButton.addEventListener("click", async () => {
  const registration = await navigator.serviceWorker.getRegistration();
  console.log("Current registration:", registration);
  // `controller` = the worker controlling this page, or null on the first load.
  console.log("Controlling worker:", navigator.serviceWorker.controller);

  statusElement.textContent = registration
    ? "A service worker registration exists."
    : "No registration found for this page.";
});

window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

updateNetworkStatus();
registerServiceWorker(); // registered ONCE (it used to register twice: "./sw.js" and "/sw.js")
