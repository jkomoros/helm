/** The page's entry point: defining the elements is all it takes. */
import "./app.ts";

// So that a reload while helm is restarting shows "restarting" and comes
// back by itself, not a blank page (src/web/service-worker.ts). A WebView
// without service workers has the Mac app's own wait instead.
navigator.serviceWorker?.register("/sw.js").catch(() => {});

// The page fills the part of the screen that shows: on iOS the keyboard
// covers the page rather than shortening it, and pans the page up to show
// the field being typed in. So the page follows the visual viewport: its top
// and height, into --app-top and --app-height, which styles.css reads.
// Pinch-zoomed, it is left alone.
const viewport = globalThis.visualViewport;
if (viewport) {
  const root = document.documentElement.style;
  const follow = () => {
    if (Math.abs(viewport.scale - 1) > 0.01) {
      root.removeProperty("--app-top");
      root.removeProperty("--app-height");
      return;
    }
    root.setProperty("--app-top", `${viewport.offsetTop}px`);
    root.setProperty("--app-height", `${viewport.height}px`);
  };
  viewport.addEventListener("resize", follow);
  viewport.addEventListener("scroll", follow);
  follow();
}
