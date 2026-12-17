/**
 * helm's browser: one Chrome, on a profile directory of helm's own, that the
 * user signs in to and a session they allow then drives.
 *
 * helm starts Chrome and speaks to it; it never opens a file in the profile
 * directory. What Chrome keeps there (cookies, sign-ins) is Chrome's.
 *
 * One session holds the browser at a time. A second is refused until the
 * first lets go, so two agents never act in one tab, and the user can always
 * say which session is acting as them.
 */

import { launch, type Launched, type LaunchOptions } from "./cdp.ts";
import { Page } from "./page.ts";

export interface BrowserOptions extends LaunchOptions {
  /** Starts Chrome; a test gives a stand-in. */
  launch?: (options: LaunchOptions) => Launched;
  /** How long a newly started Chrome is given to settle, in ms. */
  settleMs?: number;
}

/** Another session holds the browser. */
export class BrowserBusy extends Error {
  constructor(readonly holder: string) {
    super("The browser is in use by another session");
  }
}

const TAB_WAIT_MS = 10_000;
const SETTLE_MS = 1000;

interface Target {
  targetId: string;
  type: string;
  url: string;
}

export class Browser {
  #options: BrowserOptions;
  #launched: Launched | null = null;
  #page: Page | null = null;
  #holder: string | null = null;
  /** Calls wait their turn: Chrome is started once, and one tab attached. */
  #queue: Promise<unknown> = Promise.resolve();
  #listeners = new Set<() => void>();

  constructor(options: BrowserOptions) {
    this.#options = options;
  }

  /** The session that holds the browser, if one does. */
  holder(): string | null {
    return this.#holder;
  }

  /** Tells `listener` whenever the holder changes. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #setHolder(holder: string | null): void {
    if (this.#holder === holder) return;
    this.#holder = holder;
    for (const listener of this.#listeners) listener();
  }

  /**
   * The tab, for the session that holds the browser or, if none does, for
   * this one, which then holds it. Starts Chrome if it is not running.
   */
  page(sessionId: string): Promise<Page> {
    const turn = this.#queue.then(async () => {
      if (this.#holder !== null && this.#holder !== sessionId) {
        throw new BrowserBusy(this.#holder);
      }
      const page = this.#page ?? await this.#start();
      this.#setHolder(sessionId);
      return page;
    });
    this.#queue = turn.catch(() => {});
    return turn;
  }

  /**
   * The session lets go of the browser, or is made to. Its page is cleared,
   * so the next holder does not start on what this one was looking at;
   * Chrome and the user's sign-ins stay.
   */
  release(sessionId: string): Promise<void> {
    const turn = this.#queue.then(async () => {
      if (this.#holder !== sessionId) return;
      this.#setHolder(null);
      await this.#page?.navigate("about:blank").catch(() => {});
    });
    this.#queue = turn.catch(() => {});
    return turn;
  }

  /** Quits Chrome. The profile, and so the sign-ins, are kept. */
  async close(): Promise<void> {
    const launched = this.#launched;
    this.#launched = null;
    this.#page = null;
    this.#setHolder(null);
    await launched?.close();
  }

  async #start(): Promise<Page> {
    await Deno.mkdir(this.#options.profileDir, {
      recursive: true,
      mode: 0o700,
    });
    const launched = (this.#options.launch ?? launch)(this.#options);
    this.#launched = launched;
    // Closed by the user, or crashed: the next call starts it again.
    launched.exited.then(() => {
      if (this.#launched !== launched) return;
      this.#launched = null;
      this.#page = null;
    });
    try {
      const page = new Page(launched.cdp, await this.#attach(launched));
      this.#page = page;
      return page;
    } catch (error) {
      this.#launched = null;
      await launched.close().catch(() => {});
      throw error;
    }
  }

  /** Attaches to the window's own first tab: the one in front is painted. */
  async #attach(launched: Launched): Promise<string> {
    // Chrome swaps its first tab around as it starts; one attached to too
    // early is not the one that stays.
    await new Promise((resolve) =>
      setTimeout(resolve, this.#options.settleMs ?? SETTLE_MS)
    );
    const deadline = Date.now() + TAB_WAIT_MS;
    for (;;) {
      const { targetInfos } = await launched.cdp.send("Target.getTargets") as {
        targetInfos: Target[];
      };
      const tab = targetInfos.find((target) =>
        target.type === "page" && !target.url.startsWith("chrome-extension:")
      );
      if (tab) {
        const { sessionId } = await launched.cdp.send(
          "Target.attachToTarget",
          { targetId: tab.targetId, flatten: true },
        );
        return String(sessionId);
      }
      if (Date.now() > deadline) throw new Error("Chrome opened no tab");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
