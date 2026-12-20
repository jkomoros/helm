/**
 * Coming back from a locked phone. A Home Screen web app on iOS that was on
 * screen when the phone locked could stay black after unlock until it was
 * relaunched or switched away from and back. Three things on that path could
 * leave it so, and this module holds the fix for each:
 *
 * - A reload issued while the page is hidden, or in the moment it shows
 *   again (the socket reconnects on resume, helm answers with a newer
 *   version, and the page used to reload at once), can leave the standalone
 *   window black with no document in it. `whenShown` holds such an act until
 *   the page has shown and settled.
 * - The visual viewport can report a bogus height while the screen is locked
 *   (main.ts follows it into --app-height while the keyboard looks up), and
 *   no resize comes after unlock to correct it. main.ts measures again on
 *   `onResume`, and ignores a hidden page's viewport.
 * - WebKit can come back without repainting the composited page.
 *   `onResume` nudges a fresh layout and paint.
 *
 * The page's first paint after resume never waits on the socket: it is the
 * page as it was, and the "Reconnecting…" strip says the rest.
 */

/** What `whenShown` and `onResume` need of the page; a test gives a fake. */
export interface PageEnv {
  hidden(): boolean;
  on(type: "visibilitychange" | "pageshow", listener: () => void): void;
  off(type: "visibilitychange" | "pageshow", listener: () => void): void;
  frame(fn: () => void): void;
  later(fn: () => void, ms: number): void;
}

/** How long a page that has just shown is left to settle before a reload. */
export const SETTLE_MS = 600;

export function browserEnv(): PageEnv {
  return {
    hidden: () => document.visibilityState === "hidden",
    on: (type, listener) =>
      type === "pageshow"
        ? addEventListener(type, listener)
        : document.addEventListener(type, listener),
    off: (type, listener) =>
      type === "pageshow"
        ? removeEventListener(type, listener)
        : document.removeEventListener(type, listener),
    frame: (fn) => requestAnimationFrame(() => fn()),
    later: (fn, ms) => void setTimeout(fn, ms),
  };
}

/**
 * Runs `act` once the page is visible, has painted a frame, and has stayed
 * visible for `SETTLE_MS`: never while hidden, nor racing a resume. Hidden
 * again before then, it waits for the next showing.
 */
export function whenShown(
  act: () => void,
  env: PageEnv = browserEnv(),
  settle = SETTLE_MS,
): void {
  let done = false;
  let waiting = false;
  const check = () => {
    if (done || waiting) return;
    if (env.hidden()) return;
    waiting = true;
    env.frame(() =>
      env.later(() => {
        waiting = false;
        if (done || env.hidden()) return;
        done = true;
        env.off("visibilitychange", check);
        env.off("pageshow", check);
        act();
      }, settle)
    );
  };
  env.on("visibilitychange", check);
  env.on("pageshow", check);
  check();
}

/**
 * Calls `fn` each time the page shows again: visible after hidden, or
 * restored from the back-forward cache.
 */
export function onResume(fn: () => void, env: PageEnv = browserEnv()): void {
  env.on("visibilitychange", () => {
    if (!env.hidden()) fn();
  });
  env.on("pageshow", fn);
}

/**
 * Makes the browser lay out and paint the page afresh: what WebKit may skip
 * when a standalone web app comes back from a locked screen.
 */
export function repaint(element: HTMLElement | null): void {
  if (!element) return;
  element.style.setProperty("transform", "translateZ(0)");
  void element.offsetHeight;
  requestAnimationFrame(() => element.style.removeProperty("transform"));
}
