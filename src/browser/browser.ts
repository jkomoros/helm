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
import { siteAllows } from "./sites.ts";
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
  /** The sites the holder is kept to; `null` is every site. */
  #sites: readonly string[] | null = null;
  /** The tab whose navigations Chrome is holding for helm to judge. */
  #guarded: Page | null = null;
  /** The tab's own frame: only where it goes is judged, not what it embeds. */
  #topFrame: string | null = null;
  /** What was last kept from the holder, until a tool reports it. */
  #stopped: string | null = null;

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
  page(
    sessionId: string,
    sites: readonly string[] | null = null,
  ): Promise<Page> {
    const turn = this.#queue.then(async () => {
      if (this.#holder !== null && this.#holder !== sessionId) {
        throw new BrowserBusy(this.#holder);
      }
      const page = this.#page ?? await this.#start();
      await this.#keepTo(page, sites);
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
      this.#stopped = null;
      if (this.#page) await this.#keepTo(this.#page, null).catch(() => {});
      await this.#page?.navigate("about:blank").catch(() => {});
    });
    this.#queue = turn.catch(() => {});
    return turn;
  }

  /**
   * What the holder was last kept from (a site it may not use, a new
   * window), once: the tool that caused it tells the agent.
   */
  takeStopped(): string | null {
    const stopped = this.#stopped;
    this.#stopped = null;
    return stopped;
  }

  /**
   * Keeps the tab to `sites`, or with `null` lets it go anywhere. Kept on
   * the browser's own network traffic: Chrome holds each place the tab would
   * go until helm says, so a redirect, a clicked link or a form cannot step
   * around it as a check of the tool's arguments could.
   */
  async #keepTo(page: Page, sites: readonly string[] | null): Promise<void> {
    this.#sites = sites;
    if (sites === null) {
      if (this.#guarded !== page) return;
      this.#guarded = null;
      await page.cdp.send("Fetch.disable", {}, page.session);
      return;
    }
    if (this.#guarded === page) return;
    const { frameTree } = await page.cdp.send(
      "Page.getFrameTree",
      {},
      page.session,
    ) as { frameTree?: { frame?: { id?: string } } };
    this.#topFrame = frameTree?.frame?.id ?? null;
    await page.cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", resourceType: "Document" }],
    }, page.session);
    this.#guarded = page;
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
      this.#guarded = null;
    });
    try {
      const page: Page = new Page(launched.cdp, await this.#attach(launched), {
        casting: () => this.#castOn === page,
      });
      this.#page = page;
      this.#lastFrame = null;
      launched.cdp.on("Page.screencastFrame", (params, from) => {
        // Frames of no view's cast are a screenshot's (`Page.screenshot`),
        // which acknowledges them itself.
        if (from !== page.session || this.#castOn !== page) return;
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
      launched.cdp.on("Fetch.requestPaused", (params, from) => {
        if (from !== page.session) return;
        const url = String((params.request as { url?: unknown })?.url ?? "");
        // A frame inside the page (a sign-in widget, a captcha) is the
        // page's own business; where the tab itself goes is the holder's.
        const top = this.#topFrame === null ||
          params.frameId === this.#topFrame;
        const allowed = !top || this.#sites === null ||
          siteAllows(this.#sites, url);
        if (!allowed) {
          let host = url;
          try {
            host = new URL(url).host || url.slice(0, 80);
          } catch { /* said as it is */ }
          this.#stopped = `${host} is not one of the sites the user lets ` +
            "this session use, so the browser did not go there.";
        }
        launched.cdp.send(
          allowed ? "Fetch.continueRequest" : "Fetch.failRequest",
          {
            requestId: params.requestId,
            ...(allowed ? {} : { errorReason: "BlockedByClient" }),
          },
          page.session,
        ).catch(() => {});
      });
      // The browser has one tab. A window a page opens while a session
      // holds the browser would be one nobody keeps to its sites, and it
      // would cover the tab, which Chrome then stops drawing.
      await launched.cdp.send("Target.setDiscoverTargets", { discover: true });
      launched.cdp.on("Target.targetCreated", (params) => {
        const info = params.targetInfo as {
          targetId: string;
          type: string;
          openerId?: string;
        };
        if (info.type !== "page" || !info.openerId || this.#holder === null) {
          return;
        }
        this.#stopped = "The page opened a new window, which was closed: " +
          "helm's browser has one tab.";
        launched.cdp.send("Target.closeTarget", { targetId: info.targetId })
          .catch(() => {});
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
    // Chrome is started with no window (`chromeArgs`), so the tab is one
    // helm opens: in the background, which leaves the Mac's front app as it
    // was. A Chrome that did open a tab of its own is given a moment, since
    // it swaps its first tab around as it starts.
    await new Promise((resolve) =>
      setTimeout(resolve, this.#options.settleMs ?? SETTLE_MS)
    );
    const { targetInfos } = await launched.cdp.send("Target.getTargets") as {
      targetInfos: Target[];
    };
    const tab = targetInfos.find((target) =>
      target.type === "page" && !target.url.startsWith("chrome-extension:")
    );
    const targetId = tab?.targetId ?? String(
      (await launched.cdp.send("Target.createTarget", {
        url: "about:blank",
        background: true,
      })).targetId,
    );
    const { sessionId } = await launched.cdp.send(
      "Target.attachToTarget",
      { targetId, flatten: true },
    );
    return String(sessionId);
  }
}
