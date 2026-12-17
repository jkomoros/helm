/**
 * The two system notifications a demo's end gets (docs/quiet.md), so a user
 * not looking at helm does not miss quiet ending and everything it held
 * going on at once. They are the one exception to quiet's silence.
 *
 * In the Mac app the page hands the moments to the app, which schedules
 * them with the system's notification centre, with Snooze and End actions
 * (apps/macos). Anywhere else the page posts them itself with the browser's
 * Notification, if the user allowed it; a click brings helm forward, where
 * the banner has the same buttons.
 */

import type { QuietStatus } from "../host/types.ts";
import { inMacApp, postToMacApp } from "./app-window.ts";
import { quietAlerts } from "./quiet-view.ts";

/** What the Mac app's notification actions ask of the page. */
export type QuietAction =
  | { action: "snooze"; minutes: number }
  | { action: "end" };

export class QuietAlerts {
  #timers: ReturnType<typeof setTimeout>[] = [];
  /** The demo last scheduled for, so a repeat of it changes nothing. */
  #key: string | null = null;

  /** Schedules for quiet as it now is; with no demo, cancels. */
  set(quiet: QuietStatus): void {
    const demo = quiet.demo;
    const key = demo ? `${demo.until}/${demo.endsAt}` : "";
    if (key === this.#key) return;
    this.#key = key;
    const alerts = demo ? quietAlerts(demo) : [];
    if (inMacApp()) {
      postToMacApp({ type: "quiet-alerts", alerts });
      return;
    }
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    const now = Date.now();
    for (const alert of alerts) {
      // A moment already past is not told late.
      if (alert.at <= now) continue;
      this.#timers.push(setTimeout(() => {
        if (typeof Notification === "undefined") return;
        if (Notification.permission !== "granted") return;
        // One tag: several open pages show it once.
        const shown = new Notification(alert.title, {
          body: alert.body,
          tag: "helm-quiet",
          requireInteraction: true,
        });
        shown.onclick = () => {
          globalThis.focus();
          shown.close();
        };
      }, alert.at - now));
    }
  }

  /**
   * Asks the browser's leave to notify, from the user's own press (starting
   * or moving quiet). Not in the Mac app, which asks the system itself.
   */
  static ask(): void {
    if (inMacApp() || typeof Notification === "undefined") return;
    if (Notification.permission === "default") {
      void Notification.requestPermission().catch(() => {});
    }
  }
}
