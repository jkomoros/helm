/**
 * The tools an agent uses helm's browser with. Whether a session may is the
 * human's to say, per session, as with another machine; and one session
 * holds the browser at a time. See `docs/browser.md`.
 */

import { type Browser, BrowserBusy } from "../browser/browser.ts";
import { type Key, KEYS, type Page } from "../browser/page.ts";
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
  /** What to call another session, in a refusal. */
  titleOf(sessionId: string): string;
}

/** What the agent is told of the browser, with its tools. */
export const BROWSER_INSTRUCTIONS =
  "The browser_* tools drive a Chrome of helm's own that the user may be " +
  "signed in to, so what you do there you do as them. Use it for a site " +
  "that needs their sign-in or real interaction; for a public page your " +
  "own fetch and search are quicker. Never type a password or a one-time " +
  "code: if a site asks the user to sign in, say so and ask them to do it. " +
  "One session holds the browser at a time; call browser_release when you " +
  "are done with it.";

function refused(text: string): ToolOutcome {
  return { text, isError: true };
}

const URL_MAX = 4000;

export function browserTools(options: BrowserToolsOptions): SessionTool[] {
  const { browser, sessionId, refusal, titleOf } = options;

  /** Runs `act` on the tab, or says why this session cannot. */
  async function onPage(
    act: (page: Page) => Promise<ToolOutcome>,
  ): Promise<ToolOutcome> {
    const reason = refusal();
    if (reason !== null) return refused(reason);
    let page: Page;
    try {
      page = await browser.page(sessionId);
    } catch (error) {
      if (error instanceof BrowserBusy) {
        return refused(
          `The browser is in use by another session (${
            titleOf(error.holder)
          }). One session holds it at a time. Go on without it, or tell ` +
            "the user you are waiting for it.",
        );
      }
      return refused(
        `The browser could not be started. ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    try {
      return await act(page);
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error));
    }
  }

  /** What an act that may have changed the page reports. */
  async function after(page: Page, did: string): Promise<ToolOutcome> {
    const url = await page.url().catch(() => "");
    return { text: url ? `${did} The page is now ${url}` : did };
  }

  return [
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
        return onPage(async (page) => {
          await page.navigate(parsed.href);
          return after(page, "Opened.");
        });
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
        "field is refused: the user signs in themselves.",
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
                "Ask the user to sign in themselves, in helm's browser.",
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
