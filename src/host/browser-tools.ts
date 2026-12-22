/**
 * The tools an agent uses helm's browser with. Whether a session may is the
 * human's to say, per session, as with another machine; and one session
 * holds the browser at a time. See `docs/browser.md`.
 */

import {
  type Browser,
  BrowserBusy,
  BrowserOffSites,
  BrowserTakenOver,
  originOf,
} from "../browser/browser.ts";
import { type Key, KEYS, type Page } from "../browser/page.ts";
import { siteAllows, SITES_MAX, sitesOf } from "../browser/sites.ts";
import type { SessionTool, ToolOutcome } from "./driver.ts";

export interface BrowserToolsOptions {
  browser: Browser;
  sessionId: string;
  /**
   * Why this session may not use the browser at this moment, for the agent;
   * `null` if it may. Asked at each call: the human can change it while the
   * agent works.
   */
  refusal(): string | null;
  /**
   * The sites the human keeps this session to; `null` is every site. Asked
   * at each call.
   */
  sites(): string[] | null;
  /**
   * Asks the human, with a card, to let this session use the browser on
   * `sites`, and resolves with what the agent is told of their answer.
   */
  request(
    sites: string[],
    why: string,
    signal?: AbortSignal,
  ): Promise<ToolOutcome>;
  /** What to call another session, in a refusal. */
  titleOf(sessionId: string): string;
  /**
   * Lists, under Needs you, a step in the browser this session hands to the
   * user, with Take over, and returns the line it shows. Left out, the tool
   * is refused.
   */
  handOver?(origin: string | null, why: string): string;
  /**
   * Called as the agent drives the browser: it marks GUI work (keep awake
   * holds the display on for it), and resolves with a note for the agent
   * when the Mac's screen is locked, or null.
   */
  guiWork?(): Promise<string | null>;
}

/** What an agent is told when it does GUI work on a locked Mac. */
export const LOCKED_NOTE =
  "The Mac's screen is locked: GUI apps, screen capture and computer use " +
  "won't work until the user unlocks it.";

/** What the agent is told of the browser, with its tools. */
export const BROWSER_INSTRUCTIONS =
  "The browser_* tools drive a Chrome of helm's own that the user may be " +
  "signed in to, so what you do there you do as them. Use it for a site " +
  "that needs their sign-in or real interaction; for a public page your " +
  "own fetch and search are quicker. The user says which sites you may " +
  "use: ask with browser_request, naming the sites and why. Never type a " +
  "password or a one-time code: when a step is the user's (a sign-in, a " +
  "code, a captcha), call browser_hand_over with why, then park_until on " +
  'the helm condition "browser-returned" and end your turn; helm wakes you ' +
  "when they hand it back, with the site the tab is on. One session holds " +
  "the browser at a time; call browser_release when you are done with it. " +
  "The user can take the browser over from you at any time; your tools are " +
  "refused until they hand it back.";

function refused(text: string): ToolOutcome {
  return { text, isError: true };
}

/** A time of day, as the agent is told when something began. */
function clock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${
    String(date.getMinutes()).padStart(2, "0")
  }`;
}

const URL_MAX = 4000;

export function browserTools(options: BrowserToolsOptions): SessionTool[] {
  const { browser, sessionId, refusal, sites, titleOf } = options;

  /** Runs `act` on the tab, or says why this session cannot. */
  async function onPage(
    act: (page: Page) => Promise<ToolOutcome>,
    kind: "navigate" | "use" = "use",
  ): Promise<ToolOutcome> {
    const reason = refusal();
    if (reason !== null) return refused(reason);
    const note = await options.guiWork?.().catch(() => null) ?? null;
    const outcome = await drive(act, kind);
    return note ? { ...outcome, text: `${outcome.text}\n\n${note}` } : outcome;
  }

  async function drive(
    act: (page: Page) => Promise<ToolOutcome>,
    kind: "navigate" | "use",
  ): Promise<ToolOutcome> {
    // A take-over that ended since this session last acted is told first.
    const returned = browser.takeReturned(sessionId);
    const told = (outcome: ToolOutcome): ToolOutcome => {
      // A window the page opened and helm kept for the user goes beside
      // what the tool says, whatever that is.
      const kept = browser.takeKept();
      const text = [returned, outcome.text, kept].filter(Boolean).join(
        "\n\n",
      );
      return { ...outcome, text };
    };
    let outcome: ToolOutcome;
    try {
      outcome = await browser.act(sessionId, sites, kind, act);
    } catch (error) {
      if (error instanceof BrowserTakenOver) {
        return told(refused(
          `The user has taken over the browser (since ${
            clock(error.since)
          }). Your hold on it is kept, and the tab will be where they leave ` +
            "it. To wait for them, park_until on the helm condition " +
            '"browser-returned" and end your turn; or go on without it.',
        ));
      }
      if (error instanceof BrowserBusy) {
        return told(refused(
          `The browser is in use by another session (${
            titleOf(error.holder)
          }). One session holds it at a time. Go on without it, or tell ` +
            "the user you are waiting for it.",
        ));
      }
      if (error instanceof BrowserOffSites) {
        return told(refused(
          `The tab is on ${error.where}, which is not one of the sites the ` +
            `user lets this session use (${(sites() ?? []).join(", ")}). ` +
            "Go back to one of them with browser_navigate.",
        ));
      }
      const stopped = browser.takeStopped();
      return told(refused(
        stopped ?? (error instanceof Error ? error.message : String(error)),
      ));
    }
    // A click or a key may have sent the tab somewhere it may not go.
    const stopped = browser.takeStopped();
    return told(
      stopped ? { ...outcome, text: `${outcome.text}\n\n${stopped}` } : outcome,
    );
  }

  /** What an act that may have changed the page reports. */
  async function after(page: Page, did: string): Promise<ToolOutcome> {
    const url = await page.url().catch(() => "");
    return { text: url ? `${did} The page is now ${url}` : did };
  }

  return [
    {
      name: "browser_request",
      description:
        "Asks the user to let this session use helm's browser, which they " +
        "may be signed in to, on the sites you name. They see a card with " +
        "the sites and your reason, and answer it; this call returns when " +
        "they do. Ask only when the task needs a site that wants their " +
        "sign-in or real interaction, name only the sites it needs, and " +
        "ask again later for one you did not foresee.",
      parameters: {
        sites: {
          type: "string",
          description:
            "The sites' host names, with commas between: github.com, " +
            "linear.app. A name covers the hosts under it. Naming an " +
            "identity provider's sign-in host (accounts.google.com, " +
            "login.microsoftonline.com, appleid.apple.com) also covers " +
            "the other hosts its sign-in passes through",
        },
        why: {
          type: "string",
          description: "One sentence for the user: what you will do there",
        },
      },
      run(args, signal) {
        const asked = sitesOf(String(args.sites ?? ""));
        if (asked.bad.length > 0) {
          return Promise.resolve(refused(
            `Not a site's host name: ${asked.bad.join(", ")}. Give names ` +
              "such as github.com.",
          ));
        }
        if (asked.sites.length === 0 || asked.sites.length > SITES_MAX) {
          return Promise.resolve(
            refused(`Name between 1 and ${SITES_MAX} sites.`),
          );
        }
        const why = String(args.why ?? "").trim().slice(0, 500);
        if (!why) {
          return Promise.resolve(refused("Say why, for the user, in `why`."));
        }
        return options.request(asked.sites, why, signal);
      },
    },
    {
      name: "browser_navigate",
      asksPermission: true,
      description:
        "Opens a URL in helm's browser, which the user may be signed in " +
        "to, and waits for it to load. Read the page with browser_snapshot.",
      parameters: {
        url: { type: "string", description: "An http or https URL" },
      },
      run(args) {
        const url = String(args.url);
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return Promise.resolve(refused(`${url} is not a URL.`));
        }
        if (
          url.length > URL_MAX ||
          (parsed.protocol !== "https:" && parsed.protocol !== "http:")
        ) {
          return Promise.resolve(
            refused("Only an http or https URL can be opened."),
          );
        }
        const allowed = sites();
        if (refusal() === null && !siteAllows(allowed, parsed.href)) {
          return Promise.resolve(refused(
            `${parsed.host} is not one of the sites the user lets this ` +
              `session use (${(allowed ?? []).join(", ")}). Ask for it ` +
              "with browser_request if the task needs it.",
          ));
        }
        return onPage(async (page) => {
          await page.navigate(parsed.href);
          return after(page, "Opened.");
        }, "navigate");
      },
    },
    {
      name: "browser_snapshot",
      description:
        "Reads the page in helm's browser as an indented outline of its " +
        "headings, text and controls. A control ends in [ref=N]: give N to " +
        "browser_click or browser_type. Refs last until the page changes.",
      parameters: {},
      run() {
        return onPage(async (page) => ({
          text: `${await page.url()}\n\n${await page.snapshot()}`,
        }));
      },
    },
    {
      name: "browser_click",
      asksPermission: true,
      description:
        "Clicks a control on the page, by its ref from browser_snapshot.",
      parameters: {
        ref: { type: "number", description: "The control's ref" },
      },
      run(args) {
        return onPage(async (page) => {
          await page.click(Number(args.ref));
          return after(page, "Clicked.");
        });
      },
    },
    {
      name: "browser_type",
      asksPermission: true,
      description:
        "Clicks a field, by its ref from browser_snapshot, and types text " +
        "into it. It does not press Enter: use browser_key. A password " +
        "field is refused: hand the sign-in to the user with " +
        "browser_hand_over.",
      parameters: {
        ref: { type: "number", description: "The field's ref" },
        text: { type: "string", description: "What to type" },
      },
      run(args) {
        return onPage(async (page) => {
          const ref = Number(args.ref);
          if (await page.isPassword(ref)) {
            return refused(
              "That is a password field, and helm does not type passwords. " +
                "Hand the step to the user with browser_hand_over, then " +
                'park_until on the helm condition "browser-returned".',
            );
          }
          await page.click(ref);
          await page.type(String(args.text));
          return { text: "Typed." };
        });
      },
    },
    {
      name: "browser_key",
      asksPermission: true,
      description: `Presses one key in the page: ${
        Object.keys(KEYS).join(", ")
      }.`,
      parameters: {
        key: { type: "string", description: "The key's name" },
      },
      run(args) {
        const key = String(args.key);
        if (!(key in KEYS)) {
          return Promise.resolve(
            refused(`${key} is not a key browser_key presses.`),
          );
        }
        return onPage(async (page) => {
          await page.key(key as Key);
          return after(page, "Pressed.");
        });
      },
    },
    {
      name: "browser_scroll",
      description:
        "Scrolls the page: a positive number of pixels down, a negative up.",
      parameters: {
        pixels: { type: "number", description: "How far, in pixels" },
      },
      run(args) {
        return onPage(async (page) => {
          await page.scroll(Number(args.pixels));
          return { text: "Scrolled." };
        });
      },
    },
    {
      name: "browser_screenshot",
      description:
        "A picture of the page as the user would see it. Use it when the " +
        "outline is not enough: a chart, a layout, a canvas.",
      parameters: {},
      run() {
        return onPage(async (page) => ({
          text: await page.url(),
          images: [await page.screenshot()],
        }));
      },
    },
    {
      name: "browser_click_at",
      asksPermission: true,
      description:
        "Clicks a point on the page, in pixels from the top left of a " +
        "browser_screenshot. Prefer browser_click with a ref where the " +
        "outline has the control.",
      parameters: {
        x: { type: "number", description: "Pixels from the left" },
        y: { type: "number", description: "Pixels from the top" },
      },
      run(args) {
        return onPage(async (page) => {
          await page.clickAt(Number(args.x), Number(args.y));
          return after(page, "Clicked.");
        });
      },
    },
    {
      name: "browser_hand_over",
      description:
        "Hands helm's browser to the user for a step that is theirs: a " +
        "sign-in, a password, a one-time code, a captcha. For a session " +
        "that holds the browser (open the page with browser_navigate " +
        "first). The user sees it under Needs you, with the site and your " +
        "reason, and taps Take over to do it in the Browser view; your hold " +
        "and the page are kept. It returns at once: then park_until on " +
        '{"kind": "helm", "action": "browser-returned"} and end your turn. ' +
        "helm wakes you when they hand the browser back, with the site the " +
        'tab is on. Or park, beside it, on {"kind": "browser", "selector": ' +
        "...} for a selector that appears once they have signed in, to " +
        "wake as soon as it does.",
      parameters: {
        why: {
          type: "string",
          description:
            "One sentence for the user: the step to do, and what you will " +
            "do after it",
        },
      },
      async run(args) {
        const why = String(args.why ?? "").replace(/\s+/g, " ").trim()
          .slice(0, 300);
        if (!why) return refused("Say why, for the user, in `why`.");
        const reason = refusal();
        if (reason !== null) return refused(reason);
        if (!options.handOver) {
          return refused("This helm cannot hand its browser over.");
        }
        const holder = browser.holder();
        if (holder !== sessionId) {
          return refused(
            holder === null
              ? "You do not hold the browser, so there is no step of yours " +
                "to hand over. Open the page with browser_navigate first, " +
                "then hand it over."
              : `The browser is in use by another session (${
                titleOf(holder)
              }), not this one. Get it first, then hand it over.`,
          );
        }
        const hold = browser.hold();
        if (hold) {
          return refused(
            `The user has the browser already (since ${clock(hold.since)}). ` +
              "To wait for them, park_until on the helm condition " +
              '"browser-returned" and end your turn.',
          );
        }
        // Where the tab is, read in its turn: only its scheme and host are
        // told. Read as a way back is, so a tab a sign-in left on another
        // site can still be handed over.
        let origin: string | null;
        try {
          origin = originOf(
            await browser.act(
              sessionId,
              sites,
              "navigate",
              (page) => page.url(),
            ),
          );
        } catch (error) {
          if (error instanceof BrowserTakenOver) {
            return refused(
              "The user has just taken the browser over. To wait for " +
                'them, park_until on the helm condition "browser-returned" ' +
                "and end your turn.",
            );
          }
          return refused(
            error instanceof Error ? error.message : String(error),
          );
        }
        const line = options.handOver(origin, why);
        return {
          text: `Handed over. Needs you shows the user “${line}”, with ` +
            "Take over. Your hold on the browser and the page are kept. " +
            'Now park_until with {"kind": "helm", "action": ' +
            '"browser-returned"} and end your turn: helm wakes you when ' +
            "they hand it back, with the site the tab is on. Beside it, a " +
            '{"kind": "browser", "selector": ...} condition wakes you as ' +
            "soon as the page shows, say, that they are signed in. Do not " +
            "use the browser meanwhile.",
        };
      },
    },
    {
      name: "browser_release",
      description:
        "Lets go of helm's browser, so that another session can use it. " +
        "Call it when you are done there.",
      parameters: {},
      async run() {
        await browser.release(sessionId);
        return { text: "Released." };
      },
    },
  ];
}
