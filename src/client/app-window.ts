/**
 * Whether the page runs in a window of its own, with no address bar: in the
 * Mac app (`apps/macos`), or added to a phone's home screen or a Mac's Dock
 * from the browser. There the page itself offers the address, and a way out
 * to the browser.
 */

interface MacApp {
  postMessage(
    message:
      | { type: "open-in-browser"; url: string }
      | { type: "badge"; label: string; color: string },
  ): void;
}

/** The Mac app's bridge, which it puts on every page it shows. */
function macApp(): MacApp | null {
  const handlers = (globalThis as {
    webkit?: { messageHandlers?: { helm?: MacApp } };
  }).webkit?.messageHandlers;
  return handlers?.helm ?? null;
}

/** Whether the page runs in the Mac app, which keeps helm to one window. */
export function inMacApp(): boolean {
  return macApp() !== null;
}

export function inAppWindow(): boolean {
  if (macApp()) return true;
  if ((navigator as { standalone?: boolean }).standalone) return true;
  return matchMedia("(display-mode: standalone)").matches;
}

/** Opens an address in the system's browser rather than in this window. */
export function openInBrowser(url: string): void {
  const app = macApp();
  if (app) app.postMessage({ type: "open-in-browser", url });
  else open(url, "_blank", "noopener");
}

/**
 * Shows the Mac app's Dock icon with a pill saying `label`, in `color`, or
 * with none when `label` is empty. Nothing outside the Mac app.
 */
export function showDockBadge(label: string, color: string): void {
  macApp()?.postMessage({ type: "badge", label, color });
}
