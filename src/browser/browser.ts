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
 *
 * The user can take it over from any session, from a view of theirs
 * (`docs/design/browser-remote.md`). While they hold it, every session's
 * tools are refused and no other view is sent a frame; the session they set
 * aside keeps its hold, and gets the tab back, on the page they left, when
 * they hand it back or the take-over ends by itself.
 *
 * Whole operations take turns: a tool's act from start to result, a piece of
 * the user's input, a release, a take-over and its end. So a take-over waits
 * for the tool already at work, and work queued under one owner is refused
 * if the owner changed before its turn came.
 */

import { launch, type Launched, type LaunchOptions } from "./cdp.ts";
import { type Connection, Page, type SecretField } from "./page.ts";
import { signInWindowAllows, siteAllows } from "./sites.ts";
import {
  type BrowserFrame,
  type BrowserInput,
  type BrowserView,
  DIALOG_TEXT_MAX,
  inputCommand,
  secretCommands,
  type ViewDialog,
  type Viewer,
  type ViewerEvents,
  type ViewState,
  type ViewWindow,
} from "./view.ts";
import { keyMatches } from "../shared/keys.ts";

export interface BrowserOptions extends LaunchOptions {
  /** Starts Chrome; a test gives a stand-in. */
  launch?: (options: LaunchOptions) => Launched;
  /** How long a newly started Chrome is given to settle, in ms. */
  settleMs?: number;
  /** How a take-over ends by itself; a test gives shorter times. */
  takeOver?: Partial<TakeOverLimits>;
  now?: () => number;
  /** The longest one operation holds the others up, in ms. */
  turnMaxMs?: number;
  /**
   * How long a hand-back waits to see the windows it closed gone, in ms,
   * before it clears the tab instead.
   */
  closeWaitMs?: number;
}

export interface TakeOverLimits {
  /** With no input from the user for this long, in ms. */
  idleMs: number;
  /** After this long in all. */
  totalMs: number;
  /** After its view has been gone this long without coming back. */
  graceMs: number;
}

export const TAKE_OVER_LIMITS: TakeOverLimits = {
  idleMs: 5 * 60_000,
  totalMs: 30 * 60_000,
  graceMs: 120_000,
};

/** Why a take-over ended. */
export type HoldEnd = "handed-back" | "idle" | "time" | "away" | "chrome";

/** A take-over began or ended, for the host to record and show. */
export type HoldChange =
  | { type: "start"; by: string; session: string | null }
  | {
    type: "end";
    by: string;
    session: string | null;
    reason: HoldEnd;
    /** The scheme and host the tab was left on, or null. */
    origin: string | null;
    /** The page was cleared as it ended: a secret was entered in it. */
    cleared: boolean;
  };

/** The user has the browser in their hands. */
export class BrowserTakenOver extends Error {
  constructor(readonly since: number) {
    super("The user has taken over the browser");
  }
}

/**
 * The tab is on a site the session may not use, as a sign-in can leave it:
 * only a way back to one of its sites is let through.
 */
export class BrowserOffSites extends Error {
  constructor(readonly where: string) {
    super(`The tab is on ${where}`);
  }
}

/**
 * A dialog the page opened waits for an answer, which only the user gives:
 * an agent is told so, rather than its tool waiting on it.
 */
export class BrowserDialogOpen extends Error {
  constructor(
    readonly type: string,
    readonly site: string | null,
    note: string | null = null,
  ) {
    super(
      (note ? `${note}\n\n` : "") +
        `The page${site ? ` on ${site}` : ""} opened ${
          type === "beforeunload"
            ? "a dialog asking whether to leave it"
            : `a JavaScript ${type} dialog`
        }, which waits for an answer. Agents may not answer one: the user ` +
        "can, in the Browser view of helm's page. Tell them it is waiting, " +
        "and go on without the browser or end your turn.",
    );
  }
}

/**
 * The user entered a secret in the tab, and its page could not be cleared
 * when their take-over ended without them: only a way off it is let through.
 */
export class BrowserUnclean extends Error {
  constructor() {
    super(
      "The user entered a secret in the browser, and the page could not be " +
        "cleared when their take-over ended. Go to a page with " +
        "browser_navigate before anything else.",
    );
  }
}

/** Another session holds the browser. */
export class BrowserBusy extends Error {
  constructor(readonly holder: string) {
    super("The browser is in use by another session");
  }
}

const SETTLE_MS = 1000;

/**
 * The most windows a page may keep open while a session holds the browser:
 * a sign-in needs one, and one it opens itself.
 */
export const KEPT_WINDOWS_MAX = 2;

interface Target {
  targetId: string;
  type: string;
  url: string;
  title?: string;
  subtype?: string;
}

/**
 * A window a page opened: while the user held the browser, or while a
 * session did, kept for the user (a sign-in often happens in one).
 */
interface Popup {
  targetId: string;
  /**
   * The session it was kept for, while that session held the browser;
   * `null`, opened while the user held it.
   */
  owner: string | null;
  /**
   * The window's own frame, once a window kept for a session is kept to
   * where a sign-in goes (`signInWindowAllows`) until the user takes over.
   */
  top: string | null;
  /** Attached, once it is. */
  page: Page | null;
  title: string;
  url: string;
}

/** A dialog a page opened, until it is answered. */
interface OpenDialog {
  /** Names it, so an answer meant for another is not given to it. */
  id: number;
  type: ViewDialog["type"];
  message: string;
  defaultPrompt: string;
  url: string;
}

const DIALOG_TYPES = new Set(["alert", "confirm", "prompt", "beforeunload"]);

/** One of the user's views, as the browser keeps it. */
interface OpenView {
  user: string;
  events: ViewerEvents;
}

/** The user's take-over. */
interface Hold {
  /** The view whose input is carried out; `null` while it is away. */
  view: OpenView | null;
  user: string;
  /** What lets this user's next view pick the hold up; rotated as it does. */
  secret: string;
  since: number;
  lastInput: number;
  /** When its view went away, or null. */
  awaySince: number | null;
  /** The session it set aside, if one held the browser. */
  session: string | null;
  /**
   * The holder's view is entering a secret into `page`, which was on
   * `origin` as it began: what it types goes there and nowhere else.
   */
  secretMode: { origin: string | null; page: Page } | null;
  /** A secret was entered during the hold (`docs/browser.md`, "Secrets"). */
  tainted: boolean;
  /** What had focus after the user's last tap, if a place for a secret. */
  focus: SecretField | null;
  /** Why secret mode ended without the view asking, until it starts again. */
  secretEnded: string | null;
}

function newSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A URL without its fragment: a jump within a page is the same page. */
function withoutFragment(url: string): string {
  const at = url.indexOf("#");
  return at === -1 ? url : url.slice(0, at);
}

/** A URL's scheme and host, which is all that is told of where it was. */
export function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
}

/**
 * The longest one operation holds the others up. Longer than any act takes
 * when Chrome answers: a navigation waits 15 s for its load, a screenshot 20 s.
 */
const TURN_MAX_MS = 30_000;

/** How often Chrome is asked again to start the screencast, and how many times. */
const CAST_RETRY_MS = 250;
const CAST_TRIES = 20;

/** How long a hand-back waits to see the windows it closed gone, and how often it looks. */
const CLOSE_WAIT_MS = 2000;
const CLOSE_LOOK_MS = 100;
/** The longest each further step of a hand-back waits on Chrome. */
const SETTLE_STEP_MS = 3000;

/** `work`, or `fallback` if it has not settled within `ms`. */
function within<T>(ms: number, work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(resolve, ms, fallback);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export class Browser implements BrowserView {
  #options: BrowserOptions;
  #limits: TakeOverLimits;
  #now: () => number;
  /** The user's own views of the tab. */
  #views = new Set<OpenView>();
  #hold: Hold | null = null;
  /**
   * Bumped whenever who acts in the tab changes, so work queued under one
   * owner is refused once its turn comes under another.
   */
  #generation = 0;
  #holdTimer: ReturnType<typeof setTimeout> | undefined;
  #holdListeners = new Set<(change: HoldChange) => void>();
  /** Per session, what it is told once of a take-over that ended. */
  #returned = new Map<string, string>();
  /** Chrome being started, so a view and a tool start it once. */
  #starting: Promise<Page> | null = null;
  /**
   * A take-over is ending: frames of the cast it ran under go to nobody,
   * until that cast is stopped and a fresh one started.
   */
  #retiring = false;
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
  #moved = new Set<() => void>();
  /** Where each window's own frame last went, by its CDP session. */
  #seen = new Map<string, string | null>();
  /** The tab whose navigations Chrome is holding for helm to judge. */
  #guarded: Page | null = null;
  /** The tab's own frame: only where it goes is judged, not what it embeds. */
  #topFrame: string | null = null;
  /** What was last kept from the holder, until a tool reports it. */
  #stopped: string | null = null;
  /** A window was kept for the user that the holder has not been told of. */
  #keptTold = false;
  /** The tab's own target: the one window a hand-back leaves open. */
  #tabTarget: string | null = null;
  /**
   * Windows a page opened, by target: while the user held the browser, or
   * kept for them while a session did.
   */
  #popups = new Map<string, Popup>();
  /** The window the holder's view shows and acts in; `null` is the tab. */
  #shown: string | null = null;
  /** Dialogs open, by the CDP session of the window that opened them. */
  #dialogs = new Map<string, OpenDialog>();
  /** Dialogs opened so far, which names each. */
  #dialogCount = 0;
  /**
   * A take-over is ending: its windows are being closed, or the tab
   * cleared. No session takes the tab meanwhile, however long Chrome takes.
   */
  #settling = false;
  /** Told the session of each dialog that opens. */
  #dialogListeners = new Set<(session: string) => void>();
  /**
   * A secret was entered in the tab and its page could not be cleared: no
   * session reads or acts there until it has gone to another page. The
   * page's address, without its fragment, so a jump within it does not count.
   */
  #unclean: string | null = null;
  /**
   * Fields of the tab the user entered a secret in, by backend id: a
   * snapshot never shows their value, even once the page shows it as text.
   */
  #secretRefs = new Set<number>();

  constructor(options: BrowserOptions) {
    this.#options = options;
    this.#limits = { ...TAKE_OVER_LIMITS, ...options.takeOver };
    this.#now = options.now ?? Date.now;
  }

  /** The session that holds the browser, if one does. */
  /**
   * For a session's wait on the page (`park_until`'s `browser`): whether
   * the tab it holds has an element matching `selector`, and the tab's
   * address. Asked of helm itself, not through a session's act, so it is
   * asked while the user holds the browser too (the hold set aside is still
   * the session's): it says only whether such an element is there. Null if
   * the session does not hold the tab, or it is being handed back. Rejects
   * on a selector Chrome refuses.
   */
  async probe(
    sessionId: string,
    selector: string,
  ): Promise<{ found: boolean; url: string } | null> {
    const page = this.#page;
    if (this.#holder !== sessionId || !page || this.#settling) return null;
    const url = await page.url();
    return { found: await page.has(selector), url };
  }

  /**
   * Called when the tab goes to another page, or one finishes loading: a
   * wait on the page looks again then rather than at its next tick.
   */
  onMoved(listener: () => void): () => void {
    this.#moved.add(listener);
    return () => this.#moved.delete(listener);
  }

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
    this.#changed();
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Tells `listener` each time a take-over starts or ends. */
  onHold(listener: (change: HoldChange) => void): () => void {
    this.#holdListeners.add(listener);
    return () => this.#holdListeners.delete(listener);
  }

  /** The user's take-over, if there is one. */
  hold(): { by: string; since: number; session: string | null } | null {
    const hold = this.#hold;
    return hold
      ? { by: hold.user, since: hold.since, session: hold.session }
      : null;
  }

  /**
   * Runs `work` when every operation before it has finished, or has had
   * `TURN_MAX_MS`: a Chrome that never answers holds up one caller, not
   * the user's take-over and every tool after it.
   */
  #turn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#queue.then(work);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ceiling = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#options.turnMaxMs ?? TURN_MAX_MS);
    });
    const done = turn.then(() => {}, () => {});
    done.then(() => clearTimeout(timer));
    this.#queue = Promise.race([done, ceiling]);
    return turn;
  }

  /** The tab, starting Chrome once however many ask at once. */
  #ensurePage(): Promise<Page> {
    if (this.#page) return Promise.resolve(this.#page);
    if (!this.#starting) {
      const starting = this.#start();
      this.#starting = starting;
      starting.finally(() => {
        if (this.#starting === starting) this.#starting = null;
      }).catch(() => {});
    }
    return this.#starting;
  }

  /**
   * The tab, for the session that holds the browser or, if none does, for
   * this one, which then holds it. Starts Chrome if it is not running.
   */
  page(
    sessionId: string,
    sites: readonly string[] | null = null,
  ): Promise<Page> {
    return this.#turn(() => this.#take(sessionId, sites));
  }

  async #take(
    sessionId: string,
    sites: readonly string[] | null,
  ): Promise<Page> {
    if (this.#hold) throw new BrowserTakenOver(this.#hold.since);
    if (this.#settling) {
      throw new Error(
        "The user is handing the browser back; try again in a moment.",
      );
    }
    if (this.#holder !== null && this.#holder !== sessionId) {
      throw new BrowserBusy(this.#holder);
    }
    const page = await this.#ensurePage();
    await this.#keepTo(page, sites);
    this.#setHolder(sessionId);
    return page;
  }

  /**
   * Runs a session's act on the tab, whole, in its turn: nothing else acts
   * in the tab until it is done. A session kept to sites whose tab is on
   * another (a sign-in the user did can end there) may only navigate back
   * to one of its own; whether the place can be told at all is checked, and
   * a tab that cannot say where it is is refused.
   */
  act<T>(
    sessionId: string,
    sitesNow: () => readonly string[] | null,
    kind: "navigate" | "use",
    work: (page: Page) => Promise<T>,
  ): Promise<T> {
    return this.#act(sessionId, sitesNow, kind, work).catch((error) => {
      // A note kept from the holder goes with the dialog's, not instead of
      // it: the tool tells one or the other.
      const note = this.#stopped;
      if (!(error instanceof BrowserDialogOpen) || note === null) throw error;
      this.#stopped = null;
      throw new BrowserDialogOpen(error.type, error.site, note);
    });
  }

  #act<T>(
    sessionId: string,
    sitesNow: () => readonly string[] | null,
    kind: "navigate" | "use",
    work: (page: Page) => Promise<T>,
  ): Promise<T> {
    // Asked while the user holds the browser: refused now, not run once
    // they hand it back.
    if (this.#hold) {
      return Promise.reject(new BrowserTakenOver(this.#hold.since));
    }
    return this.#turn(async () => {
      // The grant as it is when the act's turn comes, not when it was asked.
      const sites = sitesNow();
      const page = await this.#take(sessionId, sites);
      const dialog = this.#dialogs.get(page.session);
      if (dialog) {
        throw new BrowserDialogOpen(dialog.type, originOf(dialog.url));
      }
      if (this.#unclean !== null && kind === "use") throw new BrowserUnclean();
      // The tab leaves the page that opened them: windows kept for the
      // user go with it.
      if (kind === "navigate" && !await this.#closeKept()) {
        throw new Error(
          "A window the page opened would not close, so the browser did " +
            "not go on: try again in a moment.",
        );
      }
      if (sites !== null && kind === "use") {
        const url = await page.url();
        if (url !== "about:blank" && !siteAllows(sites, url)) {
          throw new BrowserOffSites(originOf(url) ?? "a page it cannot name");
        }
      }
      // A dialog that opens mid-act ends the act's turn (what it sent waits
      // on the dialog); whatever of the act was still to come is refused,
      // so it cannot act later, when someone else has the tab. Stopping a
      // screencast it started is let through.
      let over = false;
      const gated: Connection = {
        send: (method, params, session) =>
          over && method !== "Page.stopScreencast"
            ? Promise.reject(new Error("The act was cut short"))
            : page.cdp.send(method, params, session),
        on: (method, listener) => page.cdp.on(method, listener),
      };
      try {
        const result = await this.#unlessDialog(
          page.session,
          work(new Page(gated, page.session, page.options)),
        );
        // Gone to another page: what the user left there is gone with it.
        if (kind === "navigate") await this.#leftUnclean(page);
        return result;
      } finally {
        over = true;
      }
    });
  }

  /**
   * `work`, or as soon as a dialog opens in the window of CDP session
   * `session` (`null`: in any window), a `BrowserDialogOpen`: Chrome answers
   * nothing sent to a page whose dialog waits, nor, often, to a window of
   * the same site.
   */
  #unlessDialog<T>(session: string | null, work: Promise<T>): Promise<T> {
    work.catch(() => {});
    let stop = () => {};
    const opened = new Promise<never>((_resolve, reject) => {
      const listener = (from: string) => {
        if (session !== null && from !== session) return;
        const dialog = this.#dialogs.get(from);
        reject(
          new BrowserDialogOpen(
            dialog?.type ?? "alert",
            originOf(dialog?.url ?? ""),
          ),
        );
      };
      this.#dialogListeners.add(listener);
      stop = () => this.#dialogListeners.delete(listener);
    });
    opened.catch(() => {});
    return Promise.race([work, opened]).finally(stop);
  }

  /**
   * What a session is told once of a take-over that ended while it held the
   * browser, or null.
   */
  takeReturned(sessionId: string): string | null {
    const note = this.#returned.get(sessionId) ?? null;
    this.#returned.delete(sessionId);
    return note;
  }

  /**
   * The session lets go of the browser, or is made to. Its page is cleared,
   * so the next holder does not start on what this one was looking at;
   * Chrome and the user's sign-ins stay.
   */
  release(sessionId: string): Promise<void> {
    return this.#turn(async () => {
      this.#returned.delete(sessionId);
      if (this.#hold?.session === sessionId) this.#hold.session = null;
      if (this.#holder !== sessionId) return;
      this.#setHolder(null);
      this.#stopped = null;
      this.#keptTold = false;
      // The user has the tab in their hands: it is theirs, not cleared.
      if (this.#hold) return;
      await this.#closeKept();
      if (this.#page) await this.#keepTo(this.#page, null).catch(() => {});
      await this.#page?.navigate("about:blank").catch(() => {});
      if (this.#page) await this.#leftUnclean(this.#page);
    });
  }

  /** The page left unclean is gone once the tab is at another address. */
  async #leftUnclean(page: Page): Promise<void> {
    const unclean = this.#unclean;
    if (unclean === null) return;
    const url = await page.url().catch(() => null);
    if (url !== null && withoutFragment(url) !== unclean) this.#unclean = null;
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
   * What the holder is told, once, of windows the page opened and helm kept
   * for the user since it was last told: beside what its tool says, never
   * instead of it.
   */
  takeKept(): string | null {
    if (!this.#keptTold) return null;
    this.#keptTold = false;
    const open = [...this.#popups.values()].filter((popup) =>
      popup.owner !== null && popup.owner === this.#holder
    );
    if (open.length === 0) {
      return "The page opened a window, which has closed by itself again " +
        "(a sign-in that needed nobody closes so): look at the page.";
    }
    const where = open.map((popup) => originOf(popup.url)).filter(Boolean);
    return `The page opened a window${
      where.length > 0 ? ` (on ${[...new Set(where)].join(", ")})` : ""
    }, which helm keeps for the user: you cannot see or act in it. If it ` +
      "is a sign-in, hand it to them with browser_hand_over: they see it " +
      "when they take over, and it closes itself when they are done. " +
      "browser_navigate or browser_release closes it.";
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

  open(user: string, events: ViewerEvents): Viewer {
    const view: OpenView = { user, events };
    this.#views.add(view);
    events.state(this.#stateFor(view));
    if (this.#lastFrame && !this.#hold) events.frame(this.#lastFrame);
    this.#ensurePage().then((page) => {
      // While the user holds it, the cast is of the window they look at.
      if (this.#views.has(view)) {
        return this.#cast(this.#hold ? this.#shownPage() ?? page : page);
      }
    }).catch(() => {});
    return {
      input: (input) => this.#input(view, input),
      takeOver: () => this.#takeOver(view),
      resume: (secret) => this.#resume(view, secret),
      handBack: (answer) => this.#handBack(view, answer ?? {}),
      secretMode: (on) => this.#secretMode(view, on),
      answerDialog: (id, accept, text) =>
        this.#answerDialog(view, id, accept, text),
      showWindow: (id) => this.#showWindow(view, id),
      close: () => this.#close(view),
    };
  }

  /** The window the holder's view shows and acts in: a popup, or the tab. */
  #shownPage(): Page | null {
    const popup = this.#shown === null ? null : this.#popups.get(this.#shown);
    return popup?.page ?? this.#page;
  }

  #stateFor(view: OpenView): ViewState {
    const hold = this.#hold;
    if (!hold) {
      return { hold: null, dialog: this.#dialogFor(view), windows: [] };
    }
    const endsAt = hold.since + this.#limits.totalMs;
    const yours = hold.view === view;
    return {
      dialog: this.#dialogFor(view),
      windows: this.#windowsFor(view),
      hold: {
        by: hold.user,
        since: hold.since,
        endsAt,
        idleEndsAt: Math.min(endsAt, hold.lastInput + this.#limits.idleMs),
        idleMs: this.#limits.idleMs,
        yours,
        away: hold.view === null,
        // Of a secret, only the view entering it is told anything.
        secret: yours && hold.secretMode
          ? { origin: hold.secretMode.origin }
          : null,
        tainted: yours && hold.tainted,
        focus: yours ? hold.focus : null,
        secretEnded: yours ? hold.secretEnded : null,
        site: yours ? this.#seenOn(this.#shownPage()) : null,
      },
    };
  }

  /**
   * The dialog open in the window `view` shows. Told to the holder's view,
   * which answers it; to other views only while nobody holds the browser,
   * since what they see then is what any watcher sees.
   */
  #dialogFor(view: OpenView): ViewDialog | null {
    const hold = this.#hold;
    const yours = hold?.view === view;
    if (hold && !yours) return null;
    const page = yours ? this.#shownPage() : this.#page;
    const dialog = page ? this.#dialogs.get(page.session) : undefined;
    if (!dialog) return null;
    return {
      id: dialog.id,
      type: dialog.type,
      message: dialog.message,
      defaultPrompt: dialog.defaultPrompt,
      site: originOf(dialog.url),
      answerable: yours,
    };
  }

  /** The windows open, for the holder's view, if a page opened any. */
  #windowsFor(view: OpenView): ViewWindow[] {
    const popups = [...this.#popups.values()].filter((popup) => popup.page);
    if (this.#hold?.view !== view || popups.length === 0) return [];
    return [
      {
        id: this.#tabTarget ?? "tab",
        tab: true,
        label: "Tab",
        shown: this.#shown === null,
      },
      ...popups.map((popup) => ({
        id: popup.targetId,
        tab: false,
        label: popup.title.trim().slice(0, 80) || originOf(popup.url) ||
          "A window",
        shown: this.#shown === popup.targetId,
      })),
    ];
  }

  #tellMoved(): void {
    for (const listener of this.#moved) {
      try {
        listener();
      } catch { /* one listener's failure is its own */ }
    }
  }

  #seenOn(page: Page | null): string | null {
    return page ? this.#seen.get(page.session) ?? null : null;
  }

  #tellViews(): void {
    for (const view of this.#views) view.events.state(this.#stateFor(view));
  }

  #close(view: OpenView): void {
    if (!this.#views.delete(view)) return;
    if (this.#hold?.view === view) {
      // A view that comes back starts secret mode again, and is shown
      // where it goes again.
      this.#hold.focus = null;
      this.#endSecretMode(
        this.#hold,
        "Your view went away, so secret mode ended: start it again.",
      );
      this.#hold.view = null;
      this.#hold.awaySince = this.#now();
      this.#generation++;
      this.#schedule();
      this.#tellViews();
    }
    if (this.#views.size > 0) return;
    // Nobody is looking: Chrome need not encode what nobody sees.
    const casting = this.#castOn;
    this.#castOn = null;
    casting?.cdp.send("Page.stopScreencast", {}, casting.session)
      .catch(() => {});
  }

  /**
   * The user takes the browser in their hands. It waits for the work in the
   * tab to finish; then no session acts there and no other view is sent a
   * frame, until they hand it back or it ends by itself.
   */
  #takeOver(view: OpenView): Promise<string> {
    return this.#turn(async () => {
      if (!this.#views.has(view)) throw new Error("This view is closed");
      const page = await this.#ensurePage();
      const had = this.#hold;
      const now = this.#now();
      const hold: Hold = had ?? {
        view,
        user: view.user,
        secret: "",
        since: now,
        lastInput: now,
        awaySince: null,
        session: this.#holder,
        secretMode: null,
        tainted: false,
        focus: null,
        secretEnded: null,
      };
      // Another view's secret entry is not this one's.
      if (had && had.view !== view) {
        had.secretMode = null;
        had.focus = null;
      }
      hold.view = view;
      hold.user = view.user;
      hold.secret = newSecret();
      hold.lastInput = now;
      hold.awaySince = null;
      this.#hold = hold;
      this.#generation++;
      // A frame another view was sent before is the last it gets.
      this.#lastFrame = null;
      // The user goes where they like; a session's sites are put back
      // before it acts again. Should Chrome refuse to stop holding the
      // tab's navigations, each is still let through: with no sites kept,
      // the handler continues every one.
      await this.#keepTo(page, null).catch(() => {});
      this.#schedule();
      this.#tellViews();
      // A window the page opened and helm kept for the user (a sign-in) is
      // what they took over for: shown first, as Chrome would have it.
      if (!had) {
        const kept = [...this.#popups.values()].filter((popup) => popup.page);
        const shown = kept.find((popup) =>
          this.#dialogs.has(popup.page!.session)
        ) ?? kept.at(-1);
        if (shown) await this.#showOn(shown.targetId);
      }
      if (!had) {
        this.#changed();
        this.#emit({ type: "start", by: hold.user, session: hold.session });
      }
      return hold.secret;
    });
  }

  #resume(view: OpenView, secret: string): Promise<string | null> {
    return this.#turn(async () => {
      const hold = this.#hold;
      if (
        !hold || !this.#views.has(view) || hold.user !== view.user ||
        !keyMatches(secret, hold.secret)
      ) return null;
      // Past its time, or its grace: it ends rather than coming back.
      const overdue = this.#overdue();
      if (overdue) {
        await this.#endHold(overdue);
        return null;
      }
      hold.view = view;
      hold.secret = newSecret();
      hold.awaySince = null;
      hold.lastInput = this.#now();
      this.#generation++;
      this.#schedule();
      this.#tellViews();
      return hold.secret;
    });
  }

  /**
   * The user hands the browser back. After a secret, only with their yes
   * that the page may be handed back as it is, or with it cleared first.
   */
  #handBack(
    view: OpenView,
    answer: { clean?: boolean; clear?: boolean },
  ): Promise<void> {
    return this.#turn(async () => {
      const hold = this.#hold;
      if (hold?.view !== view) return;
      if (hold.tainted && !answer.clean && !answer.clear) return;
      await this.#endHold("handed-back", answer.clear === true);
    });
  }

  /**
   * The holder's view starts entering a secret into the window it shows, or
   * stops. The site it goes to is read now, told to the view, and held to:
   * a secret is sent only while the page is still on that site.
   */
  #secretMode(view: OpenView, on: boolean): void {
    const hold = this.#hold;
    if (!hold || hold.view !== view) return;
    hold.lastInput = this.#now();
    const generation = this.#generation;
    this.#turn(async () => {
      if (this.#hold !== hold || hold.view !== view) return;
      if (this.#generation !== generation) return;
      if (!on) {
        hold.secretMode = null;
        this.#tellViews();
        return;
      }
      const page = this.#shownPage();
      if (!page) return;
      // Asked to begin: the hold is held to the taint rule from now on,
      // whatever is typed, and even if the page cannot say where it is.
      hold.tainted = true;
      hold.secretEnded = null;
      const url = await within(
        SETTLE_STEP_MS,
        page.url().catch(() => null),
        null,
      );
      if (this.#hold !== hold || hold.view !== view) return;
      if (url === null) {
        hold.secretMode = null;
        hold.secretEnded = "helm could not tell which site the page is on, " +
          "so nothing typed as a secret is sent.";
      } else hold.secretMode = { origin: originOf(url), page };
      this.#tellViews();
      // The field the user is about to fill, kept from snapshots for good.
      if (hold.secretMode) await this.#lookAtFocus(page);
    }).catch(() => {});
  }

  /** Secret mode ends without the view asking, and the view is told why. */
  #endSecretMode(hold: Hold, why: string): void {
    if (!hold.secretMode) return;
    hold.secretMode = null;
    hold.secretEnded = why;
    this.#tellViews();
  }

  /** The user's own mouse and keys, carried out only while their view holds. */
  #input(view: OpenView, input: BrowserInput): void {
    const hold = this.#hold;
    if (!hold || hold.view !== view) return;
    hold.lastInput = this.#now();
    const generation = this.#generation;
    this.#turn(async () => {
      // Taken from this view, or handed back, since it was sent.
      if (this.#hold?.view !== view || this.#generation !== generation) return;
      const page = this.#shownPage();
      if (!page) return;
      // A dialog is modal, as in Chrome: until it is answered, input to the
      // page would only wait on it. One in any window ends the turn: a
      // window of the same site shares the page's process, and waits too.
      if (this.#dialogs.size > 0) return;
      await this.#unlessDialog(null, this.#carryOut(page, input))
        .catch(() => {});
    }).catch(() => {});
  }

  async #carryOut(page: Page, input: BrowserInput): Promise<void> {
    const send = (method: string, params: Record<string, unknown> = {}) =>
      page.cdp.send(method, params, page.session);
    if (input.kind === "secret") {
      await this.#putSecret(page, input.text);
      return;
    }
    if (input.kind === "back" || input.kind === "forward") {
      const generation = this.#generation;
      const step = input.kind === "back" ? -1 : 1;
      const history = await send("Page.getNavigationHistory") as {
        currentIndex: number;
        entries: { id: number }[];
      };
      const entry = history.entries[history.currentIndex + step];
      if (
        entry && this.#generation === generation && this.#dialogs.size === 0
      ) {
        await send("Page.navigateToHistoryEntry", { entryId: entry.id });
      }
      return;
    }
    await send(...inputCommand(input));
    // Focus moves on a click, and on a key (Tab) while entering a secret.
    if (
      (input.kind === "mouse" && input.type === "mouseReleased") ||
      (input.kind === "key" && input.type === "keyUp" &&
        this.#hold?.secretMode)
    ) {
      await this.#lookAtFocus(page);
    }
  }

  /**
   * One input event of the secret field, put in the page as it came, if
   * the view is entering a secret into this page and the page is still on
   * the site it was on as that began; dropped otherwise, and nothing kept.
   * What goes wrong is not said: a CDP error is dropped whole, since its
   * message is not helm's to vouch for.
   */
  async #putSecret(page: Page, text: string): Promise<void> {
    const hold = this.#hold;
    const mode = hold?.secretMode;
    if (!hold || !mode || mode.page !== page) return;
    hold.tainted = true;
    let url: string | null;
    try {
      url = await page.url();
    } catch {
      url = null;
    }
    if (url === null || originOf(url) !== mode.origin) {
      this.#endSecretMode(
        hold,
        url === null
          ? "helm could not tell which site the page is on, so secret mode " +
            "ended: nothing more was sent."
          : `The page went to ${
            originOf(url) ?? "a page with no web address"
          }, so secret mode ended: nothing more was sent.`,
      );
      return;
    }
    try {
      for (const [method, params] of secretCommands(text)) {
        await page.cdp.send(method, params, page.session);
      }
    } catch {
      throw new Error("A secret's input did not reach the page");
    }
  }

  /**
   * After the user's tap, what has focus in the page: a password or code
   * field there is a hint for the view to offer secret mode. Never a gate.
   */
  async #lookAtFocus(page: Page): Promise<void> {
    const hold = this.#hold;
    if (!hold) return;
    const found = await page.focusedField().catch(() => null);
    if (this.#hold !== hold) return;
    // What has focus while a secret is entered is where it goes.
    if (
      hold.secretMode?.page === page && page === this.#page && found?.ref
    ) this.#secretRefs.add(found.ref);
    const focus = found?.field ?? null;
    if (hold.focus === focus) return;
    hold.focus = focus;
    this.#tellViews();
  }

  /**
   * The user's answer to the dialog in the window their view shows: theirs
   * alone, in its turn, as a click on Chrome's own dialog would be.
   */
  #answerDialog(
    view: OpenView,
    id: number,
    accept: boolean,
    text?: string,
  ): void {
    const hold = this.#hold;
    if (!hold || hold.view !== view) return;
    hold.lastInput = this.#now();
    const generation = this.#generation;
    this.#turn(async () => {
      if (this.#hold?.view !== view || this.#generation !== generation) return;
      const page = this.#shownPage();
      const dialog = page ? this.#dialogs.get(page.session) : undefined;
      // Only the dialog the user read: another may have taken its place.
      if (!page || !dialog || dialog.id !== id) return;
      await page.cdp.send("Page.handleJavaScriptDialog", {
        accept,
        ...(dialog.type === "prompt" && accept && text !== undefined
          ? { promptText: text }
          : {}),
      }, page.session);
      if (this.#dialogs.get(page.session) === dialog) {
        this.#dialogs.delete(page.session);
        this.#tellViews();
      }
    }).catch(() => {});
  }

  /** The holder's view shows another window open, and acts there. */
  #showWindow(view: OpenView, id: string): void {
    const hold = this.#hold;
    if (!hold || hold.view !== view) return;
    const generation = this.#generation;
    this.#turn(async () => {
      if (this.#hold?.view !== view || this.#generation !== generation) return;
      const target = id === this.#tabTarget ? null : id;
      if (target !== null && !this.#popups.get(target)?.page) return;
      await this.#showOn(target);
    }).catch(() => {});
  }

  /** Shows the holder `target` (`null`, the tab); run in its turn. */
  async #showOn(target: string | null): Promise<void> {
    const hold = this.#hold;
    if (!hold) return;
    if (target !== this.#shown) {
      hold.focus = null;
      this.#endSecretMode(
        hold,
        "Another window is shown, so secret mode ended: start it again there.",
      );
    }
    this.#shown = target;
    this.#tellViews();
    const page = this.#shownPage();
    if (page && this.#views.size > 0) await this.#cast(page).catch(() => {});
  }

  /**
   * A window a page opened while the user holds the browser: kept, since a
   * sign-in often happens in one, attached, and shown to them. Run in its
   * turn. Nothing is sent to it that a page could tell from Chrome's own.
   */
  async #adopt(launched: Launched, popup: Popup): Promise<void> {
    if (
      this.#launched !== launched ||
      this.#popups.get(popup.targetId) !== popup
    ) return;
    if (!this.#hold) {
      // The hold ended before its turn came: its windows go with it.
      this.#popups.delete(popup.targetId);
      await launched.cdp.send("Target.closeTarget", {
        targetId: popup.targetId,
      }).catch(() => {});
      return;
    }
    const info = popup;
    try {
      const { sessionId } = await launched.cdp.send("Target.attachToTarget", {
        targetId: info.targetId,
        flatten: true,
      });
      const page = new Page(launched.cdp, String(sessionId));
      await launched.cdp.send("Page.enable", {}, page.session);
      if (this.#popups.get(info.targetId) !== popup) return;
      popup.page = page;
    } catch {
      // Not shown, but still closed at the hand-back.
      return;
    }
    await this.#showOn(info.targetId);
  }

  /**
   * A window a page opened while a session holds the browser, kept for the
   * user: attached at once, not in a turn (an act may be holding the turn),
   * and kept to where a sign-in goes (`signInWindowAllows`) on Chrome's own
   * network traffic, as the tab is kept to sites, until the user takes it
   * over. One already somewhere else is closed. Shown to nobody unless the
   * user took over meanwhile.
   */
  async #keepForUser(launched: Launched, popup: Popup): Promise<void> {
    const mine = () =>
      this.#launched === launched &&
      this.#popups.get(popup.targetId) === popup;
    try {
      const { sessionId } = await launched.cdp.send("Target.attachToTarget", {
        targetId: popup.targetId,
        flatten: true,
      });
      const page = new Page(launched.cdp, String(sessionId));
      if (!mine()) return;
      // Known by its session before Chrome holds anything for helm to judge.
      popup.page = page;
      const { frameTree } = await launched.cdp.send(
        "Page.getFrameTree",
        {},
        page.session,
      ) as { frameTree?: { frame?: { id?: string; url?: string } } };
      popup.top = frameTree?.frame?.id ?? null;
      await launched.cdp.send("Fetch.enable", {
        patterns: [{ urlPattern: "*", resourceType: "Document" }],
      }, page.session);
      await launched.cdp.send("Page.enable", {}, page.session);
      if (!mine()) return;
      // Somewhere already before the fence was up: judged as it would be.
      const url = frameTree?.frame?.url ?? "";
      if (
        !this.#hold && originOf(url) && !signInWindowAllows(this.#sites, url)
      ) {
        this.#keptOff(launched, popup, url);
        return;
      }
    } catch {
      // Not attached, so not kept to anywhere: closed.
      if (mine() && !this.#hold) {
        this.#popups.delete(popup.targetId);
        launched.cdp.send("Target.closeTarget", { targetId: popup.targetId })
          .catch(() => {});
      }
      return;
    }
    if (this.#hold) {
      this.#turn(async () => {
        if (this.#hold && mine()) await this.#showOn(popup.targetId);
      }).catch(() => {});
    }
  }

  /**
   * A window kept for the user went where a sign-in does not: closed, and
   * the holder told the host, which it may ask for.
   */
  #keptOff(launched: Launched, popup: Popup, url: string): void {
    let host = url.slice(0, 80);
    try {
      host = new URL(url).host || host;
    } catch { /* said as it is */ }
    this.#keptTold = false;
    this.#stopped = `The window the page opened went to ${host}, which is ` +
      "not one of the sites the user lets this session use, nor a sign-in " +
      "provider's, so it was closed. If that is where the site signs in, " +
      `ask for ${host} with browser_request and try again.`;
    launched.cdp.send("Target.closeTarget", { targetId: popup.targetId })
      .catch(() => {});
  }

  /**
   * Closes windows kept for the user while a session held the browser, and
   * sees them gone, if there are any and the user does not hold it: false
   * if one would not close.
   */
  async #closeKept(): Promise<boolean> {
    if (this.#hold || this.#popups.size === 0) return true;
    const closeWaitMs = this.#options.closeWaitMs ?? CLOSE_WAIT_MS;
    return await within(
      closeWaitMs + SETTLE_STEP_MS,
      this.#closeWindows(),
      false,
    );
  }

  /** A window closed, by itself or by helm. */
  #gone(targetId: string): void {
    const popup = this.#popups.get(targetId);
    if (!popup) return;
    this.#popups.delete(targetId);
    if (popup.page) this.#dialogs.delete(popup.page.session);
    const wasCast = popup.page !== null && this.#castOn === popup.page;
    if (wasCast) this.#castOn = null;
    // The view goes back to the tab, as Chrome does when a popup closes.
    if (this.#shown === targetId) this.#shown = null;
    const hold = this.#hold;
    if (hold && popup.page && hold.secretMode?.page === popup.page) {
      hold.focus = null;
      this.#endSecretMode(hold, "The window closed, so secret mode ended.");
    }
    this.#tellViews();
    if (wasCast && this.#views.size > 0) {
      this.#turn(async () => {
        const page = this.#hold ? this.#shownPage() : this.#page;
        if (page && this.#views.size > 0) await this.#cast(page);
      }).catch(() => {});
    }
  }

  /**
   * Where a window kept for the user would go, held by Chrome until helm
   * says: anywhere while the user holds the browser; else, for its own
   * frame, only where a sign-in goes. A frame inside it is its own page's.
   */
  #judgeKept(
    launched: Launched,
    params: Record<string, unknown>,
    from: string,
  ): void {
    const popup = [...this.#popups.values()].find((each) =>
      each.page?.session === from
    );
    const url = String((params.request as { url?: unknown })?.url ?? "");
    const allowed = popup !== undefined &&
      (this.#hold !== null ||
        (popup.top !== null && params.frameId !== popup.top) ||
        signInWindowAllows(this.#sites, url));
    launched.cdp.send(
      allowed ? "Fetch.continueRequest" : "Fetch.failRequest",
      {
        requestId: params.requestId,
        ...(allowed ? {} : { errorReason: "BlockedByClient" }),
      },
      from,
    ).catch(() => {});
    if (!allowed && popup) this.#keptOff(launched, popup, url);
  }

  /**
   * Closes every window but the tab, and sees them gone: true once Chrome
   * lists none, false if it still does after `closeWaitMs` or cannot say.
   */
  async #closeWindows(): Promise<boolean> {
    const launched = this.#launched;
    const tab = this.#tabTarget;
    if (!launched) return true;
    if (tab === null) return false;
    const others = async () => {
      const { targetInfos } = await launched.cdp.send("Target.getTargets") as {
        targetInfos: Target[];
      };
      return targetInfos.filter((target) =>
        target.type === "page" && !target.subtype && target.targetId !== tab
      ).map((target) => target.targetId);
    };
    // Nothing kept for the user is left to tell the holder of.
    this.#keptTold = false;
    // What the last look still saw open: kept track of, since it is there.
    let still: Set<string> | null = null;
    try {
      // Each look lists every window anew: one opened meanwhile is closed,
      // and seen gone, too.
      const asked = new Set<string>();
      const until = this.#now() + (this.#options.closeWaitMs ?? CLOSE_WAIT_MS);
      for (;;) {
        const open = await others();
        still = new Set(open);
        if (open.length === 0) return true;
        if (this.#now() >= until) return false;
        for (const targetId of open) {
          if (asked.has(targetId)) continue;
          asked.add(targetId);
          launched.cdp.send("Target.closeTarget", { targetId }).catch(() => {});
        }
        await new Promise((resolve) => setTimeout(resolve, CLOSE_LOOK_MS));
      }
    } catch {
      return false;
    } finally {
      for (const [targetId, popup] of this.#popups) {
        if (still?.has(targetId)) continue;
        if (popup.page) this.#dialogs.delete(popup.page.session);
        this.#popups.delete(targetId);
      }
      this.#shown = null;
    }
  }

  /** Arranges for the take-over to be looked at when it next could end. */
  #schedule(): void {
    clearTimeout(this.#holdTimer);
    const hold = this.#hold;
    if (!hold) return;
    const due = Math.min(
      hold.since + this.#limits.totalMs,
      hold.lastInput + this.#limits.idleMs,
      hold.awaySince === null
        ? Infinity
        : hold.awaySince + this.#limits.graceMs,
    );
    this.#holdTimer = setTimeout(() => {
      // Judged in its turn: a resume or input queued before it counts.
      this.#turn(async () => {
        const reason = this.#overdue();
        if (reason) await this.#endHold(reason);
        else this.#schedule();
      }).catch(() => {});
    }, Math.max(0, due - this.#now()));
  }

  /** Why the take-over is over now, if it is. */
  #overdue(): HoldEnd | null {
    const hold = this.#hold;
    if (!hold) return null;
    const now = this.#now();
    return now >= hold.since + this.#limits.totalMs
      ? "time"
      : hold.awaySince !== null &&
          now >= hold.awaySince + this.#limits.graceMs
      ? "away"
      : now >= hold.lastInput + this.#limits.idleMs
      ? "idle"
      : null;
  }

  /**
   * The take-over ends; run in its turn. The session it set aside holds the
   * tab again, on the page the user left, and is told only the site it is
   * on. Its sites are put back at its next act, which also refuses a tab left
   * on another site but a way back to its own.
   *
   * A hold a secret was entered in that ends without the user (idle, its
   * time, its view gone) cannot ask whether the page is clean: the tab is
   * cleared before any session can act again, as it is when the user asks
   * (`clear`). A clearing that cannot be seen to work leaves the tab
   * refusing every session but a way off it.
   */
  async #endHold(reason: HoldEnd, clearAsked = false): Promise<void> {
    const hold = this.#hold;
    if (!hold) return;
    const clear = reason !== "chrome" &&
      (clearAsked || (hold.tainted && reason !== "handed-back"));
    this.#retiring = true;
    this.#hold = null;
    this.#generation++;
    clearTimeout(this.#holdTimer);
    this.#lastFrame = null;
    const page = this.#page;
    const generation = this.#generation;
    // Every window but the tab is closed, and seen gone, before the session
    // it set aside can act again: it knows one tab, kept to its sites. If
    // one will not close, the tab is cleared instead. Each step has a
    // deadline well inside one turn's, and no session takes the tab until
    // they are done.
    this.#settling = true;
    let closed = true;
    let url = "";
    try {
      const closeWaitMs = this.#options.closeWaitMs ?? CLOSE_WAIT_MS;
      closed = reason === "chrome" || !page ||
        await within(closeWaitMs + SETTLE_STEP_MS, this.#closeWindows(), false);
      if ((clear || !closed) && page) {
        await within(
          SETTLE_STEP_MS,
          page.cdp.send("Page.navigate", { url: "about:blank" }, page.session)
            .catch(() => {}),
          undefined,
        );
      }
      url = reason === "chrome" || !page
        ? ""
        : await within(SETTLE_STEP_MS, page.url().catch(() => ""), "");
      // Before any session can take the tab: one the clearing did not
      // reach is left to be gone from first.
      if (clear && page && url !== "about:blank") {
        this.#unclean = withoutFragment(url);
      } else if (clear) this.#unclean = null;
    } finally {
      this.#settling = false;
    }
    const origin = originOf(url);
    const cleared = clear && url === "about:blank";
    const where = clear
      ? cleared
        ? reason === "handed-back"
          ? `They cleared the page first: the tab is blank.${
            closed ? "" : " A window opened during it would not close."
          }`
          : "A secret was entered during it, so the page was cleared: the " +
            `tab is blank.${
              closed ? "" : " A window opened during it would not close."
            }`
        : "A secret was entered during it, and the page could not be " +
          "cleared: go to a page with browser_navigate before anything else."
      : closed
      ? `The tab is on ${origin ?? "a page with no web address"}.`
      : "A window opened during it would not close, so the tab was cleared.";
    if (hold.session !== null && this.#holder === hold.session) {
      this.#returned.set(
        hold.session,
        reason === "handed-back"
          ? `The user handed the browser back. ${where}`
          : `The user's take-over of the browser ended (${
            reason === "idle"
              ? "no input for a while"
              : reason === "time"
              ? "its time was up"
              : reason === "away"
              ? "their view went away"
              : "Chrome stopped"
          }). ${where}`,
      );
    }
    this.#tellViews();
    // The other views were sent nothing while the user held it: a cast
    // started afresh sends them the page as it is now.
    // Not if another take-over began meanwhile: its cast is its own.
    if (this.#generation === generation) {
      const casting = this.#castOn;
      this.#castOn = null;
      if (casting) {
        await casting.cdp.send("Page.stopScreencast", {}, casting.session)
          .catch(() => {});
      }
      this.#retiring = false;
      if (page && this.#views.size > 0) await this.#cast(page).catch(() => {});
    }
    this.#changed();
    this.#emit({
      type: "end",
      by: hold.user,
      session: hold.session,
      reason,
      origin,
      cleared,
    });
  }

  #emit(change: HoldChange): void {
    for (const listener of this.#holdListeners) listener(change);
  }

  /**
   * Has Chrome send frames of the tab. A navigation that changes process
   * leaves the tab "not active" for a moment, and Chrome refuses then: it is
   * asked until it takes.
   */
  async #cast(page: Page): Promise<void> {
    if (this.#castOn === page) return;
    // One window is cast at a time: the one the user looks at.
    const before = this.#castOn;
    if (before) {
      this.#castOn = null;
      await before.cdp.send("Page.stopScreencast", {}, before.session)
        .catch(() => {});
    }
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
        if (attempt >= CAST_TRIES || !this.#alive(page)) throw error;
        await new Promise((resolve) => setTimeout(resolve, CAST_RETRY_MS));
      }
    }
  }

  /** `page` is the tab, or a window still open. */
  #alive(page: Page): boolean {
    return page === this.#page ||
      [...this.#popups.values()].some((popup) => popup.page === page);
  }

  /** Quits Chrome. The profile, and so the sign-ins, are kept. */
  async close(): Promise<void> {
    const launched = this.#launched;
    this.#launched = null;
    this.#page = null;
    if (this.#hold) await this.#endHold("chrome");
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
      // Nothing of the tab that was is shown again.
      this.#castOn = null;
      this.#lastFrame = null;
      this.#tabTarget = null;
      this.#popups.clear();
      this.#shown = null;
      this.#dialogs.clear();
      // The page that was is gone with Chrome.
      this.#unclean = null;
      this.#secretRefs.clear();
      if (this.#hold) {
        this.#turn(() => this.#endHold("chrome")).catch(() => {});
      }
    });
    try {
      const tab = await this.#attach(launched);
      const page: Page = new Page(launched.cdp, tab.sessionId, {
        casting: () => this.#castOn === page,
        secretRefs: () => this.#secretRefs,
      });
      // Dialogs are told only with the Page domain on; it is what a view's
      // cast and a navigation turn on anyway.
      await launched.cdp.send("Page.enable", {}, page.session);
      this.#tabTarget = tab.targetId;
      this.#page = page;
      this.#lastFrame = null;
      launched.cdp.on("Page.screencastFrame", (params, from) => {
        // Frames of no view's cast are a screenshot's (`Page.screenshot`),
        // which acknowledges them itself.
        const on = this.#castOn;
        if (!on || from !== on.session) return;
        // Chrome sends the next frame only once this one is acknowledged.
        launched.cdp.send(
          "Page.screencastFrameAck",
          { sessionId: params.sessionId },
          on.session,
        ).catch(() => {});
        const metadata = params.metadata as Record<string, number>;
        const frame = {
          data: String(params.data),
          width: metadata.deviceWidth,
          height: metadata.deviceHeight,
        };
        const hold = this.#hold;
        if (hold) {
          // While the user holds the browser, only their own view sees it,
          // and no frame is kept for a view that opens later.
          hold.view?.events.frame(frame);
          return;
        }
        // A window of a hold's is cast to nobody once it ends.
        if (this.#retiring || on !== page) return;
        this.#lastFrame = frame;
        for (const view of this.#views) view.events.frame(frame);
      });
      launched.cdp.on("Page.frameNavigated", (params, from) => {
        const frame = params.frame as { parentId?: string; url?: unknown };
        if (!from || frame?.parentId) return;
        this.#seen.set(from, originOf(String(frame.url ?? "")));
        if (this.#hold) this.#tellViews();
        if (from === page.session) this.#tellMoved();
      });
      for (
        const event of ["Page.loadEventFired", "Page.navigatedWithinDocument"]
      ) {
        launched.cdp.on(event, (_params, from) => {
          if (from === page.session) this.#tellMoved();
        });
      }
      launched.cdp.on("Fetch.requestPaused", (params, from) => {
        if (from !== page.session) {
          if (from) this.#judgeKept(launched, params, from);
          return;
        }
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
      launched.cdp.on("Page.javascriptDialogOpening", (params, from) => {
        const popup = [...this.#popups.values()].find((each) =>
          each.page?.session === from
        );
        if (!from || (from !== page.session && !popup)) return;
        const type = String(params.type);
        this.#dialogs.set(from, {
          id: ++this.#dialogCount,
          type: (DIALOG_TYPES.has(type) ? type : "alert") as OpenDialog["type"],
          message: String(params.message ?? "").slice(0, DIALOG_TEXT_MAX),
          defaultPrompt: String(params.defaultPrompt ?? "").slice(
            0,
            DIALOG_TEXT_MAX,
          ),
          url: String(params.url ?? ""),
        });
        for (const listener of this.#dialogListeners) listener(from);
        if (!this.#hold && popup?.owner) {
          this.#stopped = "A window helm keeps for the user asks something " +
            "(a dialog): hand it to them with browser_hand_over.";
        }
        // The holder is shown the window that asks, as Chrome would.
        if (this.#hold && from !== this.#shownPage()?.session) {
          const target = popup ? popup.targetId : null;
          this.#turn(() => this.#showOn(target)).catch(() => {});
        }
        this.#tellViews();
      });
      launched.cdp.on("Page.javascriptDialogClosed", (_params, from) => {
        if (from && this.#dialogs.delete(from)) this.#tellViews();
      });
      // The browser has one tab that agents act in. While the user holds
      // it, a window a page opens is theirs: kept, and shown to them. While
      // a session holds it, a window the page opened (one with an opener:
      // a sign-in popup that reports back to it) is kept for the user,
      // where the session can neither see nor act, until they take it over;
      // any other is closed (`docs/browser.md`, "A window a page opens").
      await launched.cdp.send("Target.setDiscoverTargets", { discover: true });
      launched.cdp.on("Target.targetCreated", (params) => {
        const info = params.targetInfo as Target & {
          openerId?: string;
          canAccessOpener?: boolean;
        };
        if (
          info.type !== "page" || info.subtype ||
          info.targetId === this.#tabTarget ||
          this.#popups.has(info.targetId)
        ) return;
        const popup = (owner: string | null): Popup => ({
          targetId: info.targetId,
          owner,
          top: null,
          page: null,
          title: info.title ?? "",
          url: info.url ?? "",
        });
        if (this.#hold) {
          const kept = popup(null);
          this.#popups.set(info.targetId, kept);
          this.#turn(() => this.#adopt(launched, kept)).catch(() => {});
          return;
        }
        if (!info.openerId || this.#holder === null) return;
        // A sign-in popup reports back to the page that opened it, so it
        // can reach its opener; a link's new window (`target="_blank"`)
        // cannot, and is closed.
        const fromPage = info.canAccessOpener !== false &&
          (info.openerId === this.#tabTarget ||
            this.#popups.has(info.openerId));
        if (
          fromPage && !this.#settling &&
          this.#popups.size < KEPT_WINDOWS_MAX
        ) {
          const kept = popup(this.#holder);
          this.#popups.set(info.targetId, kept);
          this.#keptTold = true;
          this.#keepForUser(launched, kept).catch(() => {});
          return;
        }
        this.#stopped = "The page opened a new window, which was closed: " +
          "helm's browser has one tab" +
          (fromPage
            ? `, and keeps at most ${KEPT_WINDOWS_MAX} windows a page opens for the user.`
            : ".");
        launched.cdp.send("Target.closeTarget", { targetId: info.targetId })
          .catch(() => {});
      });
      launched.cdp.on("Target.targetInfoChanged", (params) => {
        const info = params.targetInfo as Target;
        const popup = this.#popups.get(info.targetId);
        if (!popup) return;
        popup.title = info.title ?? popup.title;
        popup.url = info.url ?? popup.url;
        this.#tellViews();
      });
      launched.cdp.on("Target.targetDestroyed", (params) => {
        this.#gone(String(params.targetId));
      });
      launched.cdp.on("Target.detachedFromTarget", (params) => {
        if (typeof params.targetId === "string") this.#gone(params.targetId);
      });
      // A view left open across a restart of Chrome goes on showing it.
      if (this.#views.size > 0) await this.#cast(page).catch(() => {});
      return page;
    } catch (error) {
      this.#launched = null;
      await launched.close().catch(() => {});
      throw error;
    }
  }

  /** Attaches to the window's own first tab: the one in front is painted. */
  async #attach(
    launched: Launched,
  ): Promise<{ targetId: string; sessionId: string }> {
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
    return { targetId, sessionId: String(sessionId) };
  }
}
