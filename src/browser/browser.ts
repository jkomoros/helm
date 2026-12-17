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
import {
  type BrowserFrame,
  type BrowserInput,
  type BrowserView,
  inputCommand,
} from "./view.ts";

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

/** How often Chrome is asked again to start the screencast, and how many times. */
const CAST_RETRY_MS = 250;
const CAST_TRIES = 20;

export class Browser implements BrowserView {
  #options: BrowserOptions;
  /** The user's own views of the tab, each given every frame. */
  #watchers = new Set<(frame: BrowserFrame) => void>();
  /** The newest frame, for a view that opens on a still page. */
  #lastFrame: BrowserFrame | null = null;
  /** The tab Chrome is sending frames of now. */
  #castOn: Page | null = null;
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

  /**
   * The user watches the tab: Chrome is started if it is not running, with
   * no session holding it, and every frame goes to `onFrame`.
   */
  watch(onFrame: (frame: BrowserFrame) => void): () => void {
    this.#watchers.add(onFrame);
    if (this.#lastFrame) onFrame(this.#lastFrame);
    const turn = this.#queue.then(async () => {
      if (!this.#watchers.has(onFrame)) return;
      await this.#cast(this.#page ?? await this.#start());
    });
    this.#queue = turn.catch(() => {});
    return () => {
      if (!this.#watchers.delete(onFrame) || this.#watchers.size > 0) return;
      // Nobody is looking: Chrome need not encode what nobody sees.
      this.#castOn = null;
      this.#page?.cdp.send("Page.stopScreencast", {}, this.#page.session)
        .catch(() => {});
    };
  }

  /** The user's own mouse and keys, sent to the tab. */
  input(input: BrowserInput): void {
    const page = this.#page;
    if (!page) return;
    const send = (method: string, params: Record<string, unknown> = {}) =>
      page.cdp.send(method, params, page.session);
    if (input.kind === "back" || input.kind === "forward") {
      const step = input.kind === "back" ? -1 : 1;
      send("Page.getNavigationHistory").then((history) => {
        const { currentIndex, entries } = history as {
          currentIndex: number;
          entries: { id: number }[];
        };
        const entry = entries[currentIndex + step];
        if (entry) {
          return send("Page.navigateToHistoryEntry", { entryId: entry.id });
        }
      }).catch(() => {});
      return;
    }
    send(...inputCommand(input)).catch(() => {});
  }

  /**
   * Has Chrome send frames of the tab. A navigation that changes process
   * leaves the tab "not active" for a moment, and Chrome refuses then: it is
   * asked until it takes.
   */
  async #cast(page: Page): Promise<void> {
    if (this.#castOn === page) return;
    await page.cdp.send("Page.enable", {}, page.session);
    for (let attempt = 0;; attempt++) {
      try {
        await page.cdp.send("Page.startScreencast", {
          format: "jpeg",
          quality: 70,
          maxWidth: 1600,
          maxHeight: 1600,
        }, page.session);
        this.#castOn = page;
        return;
      } catch (error) {
        if (attempt >= CAST_TRIES || this.#page !== page) throw error;
        await new Promise((resolve) => setTimeout(resolve, CAST_RETRY_MS));
      }
    }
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
      this.#lastFrame = null;
      launched.cdp.on("Page.screencastFrame", (params, from) => {
        if (from !== page.session) return;
        // Chrome sends the next frame only once this one is acknowledged.
        launched.cdp.send(
          "Page.screencastFrameAck",
          { sessionId: params.sessionId },
          page.session,
        ).catch(() => {});
        const metadata = params.metadata as Record<string, number>;
        const frame = {
          data: String(params.data),
          width: metadata.deviceWidth,
          height: metadata.deviceHeight,
        };
        this.#lastFrame = frame;
        for (const watcher of this.#watchers) watcher(frame);
      });
      // A view left open across a restart of Chrome goes on showing it.
      if (this.#watchers.size > 0) await this.#cast(page).catch(() => {});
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
