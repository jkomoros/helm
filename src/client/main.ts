/** The page's entry point: defining the elements is all it takes. */
import "./app.ts";

// So that a reload while helm is restarting shows "restarting" and comes
// back by itself, not a blank page (src/web/service-worker.ts). A WebView
// without service workers has the Mac app's own wait instead.
navigator.serviceWorker?.register("/sw.js").catch(() => {});
