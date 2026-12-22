/**
 * What the user's own view of helm's browser carries: frames of the tab out,
 * their mouse and keys back. The page in helm shows the one and sends the
 * other (`src/client/browser-view.ts`), so that the user can watch an agent
 * there, and sign in to a site, from wherever they have helm open.
 */

/** One picture of the tab. */
export interface BrowserFrame {
  /** A JPEG, base64. */
  data: string;
  /** The tab's size in CSS pixels, which is what input is measured in. */
  width: number;
  height: number;
}

export type BrowserInput =
  | {
    kind: "mouse";
    type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel";
    x: number;
    y: number;
    button: "none" | "left" | "middle" | "right";
    buttons: number;
    clickCount: number;
    deltaX: number;
    deltaY: number;
    modifiers: number;
  }
  | {
    kind: "key";
    type: "keyDown" | "keyUp";
    key: string;
    code: string;
    keyCode: number;
    modifiers: number;
  }
  /** Text put in whole: a paste, or what a phone's keyboard composed. */
  | { kind: "text"; text: string }
  /**
   * What one input event of the secret field carried, while the view enters
   * a secret: one character the user typed goes in as that key, more (a
   * password manager's fill) as one committed text. Dropped unless the view
   * is entering a secret. Never logged.
   */
  | { kind: "secret"; text: string }
  | { kind: "navigate"; url: string }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" };

/** What a view asks of the hold. */
export type ViewControl =
  | { kind: "take-over" }
  | { kind: "resume"; secret: string }
  /**
   * Gives the browser back. A hold a secret was entered in is given back
   * only with the user's yes that the page is clean (`clean`), or cleared
   * first (`clear`).
   */
  | { kind: "hand-back"; clean?: true; clear?: true }
  /** Starts entering a secret into the window shown, or stops. */
  | { kind: "secret-mode"; on: boolean }
  /** Answers dialog `id`, open in the window shown, as its OK or Cancel. */
  | { kind: "dialog"; id: number; accept: boolean; text?: string }
  /** Shows another of the windows open, and sends input there. */
  | { kind: "window"; id: string };

/** Who has the browser in their hands, as a view is told it. */
export interface ViewHold {
  /** The authorized user who took it over. */
  by: string;
  since: number;
  /** When it ends by itself: the time limit, or sooner with no input. */
  endsAt: number;
  idleEndsAt: number;
  /** How long it may go with no input, in ms: a view counts its own down. */
  idleMs: number;
  /** This view holds it. */
  yours: boolean;
  /** No view holds it now: the one that did went away, and may come back. */
  away: boolean;
  /**
   * The holder's view is entering a secret: what it types goes to the page
   * of this origin (scheme and host; `null`, a page with no web address),
   * read as the mode began. Told only to that view.
   */
  secret: { origin: string | null } | null;
  /**
   * A secret was entered during this hold: handing it back needs the user's
   * yes, and its end by itself clears the page. Told only to that view.
   */
  tainted: boolean;
  /**
   * What has focus in the page after the user's last tap, if it looks like a
   * place for a secret: only a hint to offer secret mode, never its gate.
   * Told only to that view.
   */
  focus: "password" | "one-time-code" | null;
  /**
   * Why secret mode ended without the view asking (the page went to another
   * site, another window was shown), until it is started again.
   */
  secretEnded: string | null;
  /**
   * The scheme and host the shown window last went to, so the user sees
   * where they are: while they hold it, no site fence keeps the tab. Told
   * only to that view.
   */
  site: string | null;
}

/** A dialog a page opened (`alert`, `confirm`, `prompt`, or leaving it). */
export interface ViewDialog {
  /** Names it: an answer says which dialog it is for. */
  id: number;
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  /** What the page said, cut to `DIALOG_TEXT_MAX`. */
  message: string;
  /** What a prompt's field starts with. */
  defaultPrompt: string;
  /** The scheme and host of the page that opened it, or null. */
  site: string | null;
  /** This view may answer it: it holds the browser. */
  answerable: boolean;
}

/** One of the windows open while the user holds the browser. */
export interface ViewWindow {
  id: string;
  /** The tab helm keeps, rather than a window a page opened. */
  tab: boolean;
  /** Its title, else its site. */
  label: string;
  /** The view shows this one, and its input goes there. */
  shown: boolean;
}

/** What a view is told besides frames. */
export interface ViewState {
  hold: ViewHold | null;
  /**
   * The dialog open in the window shown. A view that does not hold the
   * browser is told it only while nobody holds it.
   */
  dialog: ViewDialog | null;
  /** The windows open, told only to the view that holds the browser. */
  windows: ViewWindow[];
}

export const DIALOG_TEXT_MAX = 2000;

export interface ViewerEvents {
  frame(frame: BrowserFrame): void;
  state(state: ViewState): void;
}

/**
 * One open view of the browser. It watches; its input reaches the tab only
 * while it holds a take-over (`docs/design/browser-remote.md`, layer 2).
 */
export interface Viewer {
  /** Dropped unless this view holds the browser. */
  input(input: BrowserInput): void;
  /**
   * Takes the browser over from any session, and from another view. Resolves
   * with the secret that lets this user's view resume the hold after its
   * socket drops; nothing else is given it.
   */
  takeOver(): Promise<string>;
  /**
   * Picks up a hold whose view went away, with the secret it was given, if
   * the same user asks. Resolves with a new secret (the old one is dead), or
   * `null`.
   */
  resume(secret: string): Promise<string | null>;
  /**
   * Gives the browser back, if this view holds it. A hold a secret was
   * entered in is given back only with `clean` (the user's yes that the page
   * may be handed back as it is) or `clear` (the page is cleared first).
   */
  handBack(answer?: { clean?: boolean; clear?: boolean }): Promise<void>;
  /** Starts entering a secret into the window shown, or stops. */
  secretMode(on: boolean): void;
  /**
   * Answers dialog `id`, if it is the one open in the window this view
   * shows and this view holds the browser; dropped otherwise. `text` is a
   * prompt's answer.
   */
  answerDialog(id: number, accept: boolean, text?: string): void;
  /** Shows another window open during the hold, if this view holds it. */
  showWindow(id: string): void;
  /** The view is gone. A hold it had waits a while for it to come back. */
  close(): void;
}

/** The user's view of the browser, as the web half is given it. */
export interface BrowserView {
  /**
   * Opens a view for `user` (as `authorize()` named them). Starts Chrome if
   * it is not running; frames and state go to `events` until it is closed.
   */
  open(user: string, events: ViewerEvents): Viewer;
}

const MOUSE = new Set([
  "mousePressed",
  "mouseReleased",
  "mouseMoved",
  "mouseWheel",
]);
const BUTTONS = new Set(["none", "left", "middle", "right"]);
const TEXT_MAX = 100_000;
/** The longest one secret input: a password or a passphrase, not a file. */
const SECRET_MAX = 4096;

function number(value: unknown, most: number): number | null {
  return typeof value === "number" && Number.isFinite(value) &&
      Math.abs(value) <= most
    ? value
    : null;
}

/** What a page sent, if it is input; anything else is `null`. */
export function parseBrowserInput(raw: unknown): BrowserInput | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  switch (given.kind) {
    case "mouse": {
      const x = number(given.x, 1e5);
      const y = number(given.y, 1e5);
      const buttons = number(given.buttons ?? 0, 31);
      const clickCount = number(given.clickCount ?? 0, 3);
      const deltaX = number(given.deltaX ?? 0, 1e5);
      const deltaY = number(given.deltaY ?? 0, 1e5);
      const modifiers = number(given.modifiers ?? 0, 15);
      if (
        typeof given.type !== "string" || !MOUSE.has(given.type) ||
        typeof given.button !== "string" || !BUTTONS.has(given.button) ||
        x === null || y === null || buttons === null ||
        clickCount === null || deltaX === null || deltaY === null ||
        modifiers === null
      ) return null;
      return {
        kind: "mouse",
        type: given.type as "mousePressed",
        x,
        y,
        button: given.button as "left",
        buttons,
        clickCount,
        deltaX,
        deltaY,
        modifiers,
      };
    }
    case "key": {
      const keyCode = number(given.keyCode ?? 0, 255);
      const modifiers = number(given.modifiers ?? 0, 15);
      if (
        (given.type !== "keyDown" && given.type !== "keyUp") ||
        typeof given.key !== "string" || given.key.length > 40 ||
        typeof given.code !== "string" || given.code.length > 40 ||
        keyCode === null || modifiers === null
      ) return null;
      return {
        kind: "key",
        type: given.type,
        key: given.key,
        code: given.code,
        keyCode,
        modifiers,
      };
    }
    case "text":
      return typeof given.text === "string" && given.text.length <= TEXT_MAX
        ? { kind: "text", text: given.text }
        : null;
    case "secret":
      return typeof given.text === "string" && given.text.length > 0 &&
          given.text.length <= SECRET_MAX
        ? { kind: "secret", text: given.text }
        : null;
    case "navigate": {
      if (typeof given.url !== "string" || given.url.length > 4000) return null;
      try {
        const url = new URL(given.url);
        return url.protocol === "https:" || url.protocol === "http:"
          ? { kind: "navigate", url: url.href }
          : null;
      } catch {
        return null;
      }
    }
    case "back":
    case "forward":
    case "reload":
      return { kind: given.kind };
  }
  return null;
}

/** What a page sent, if it asks something of the hold; else `null`. */
export function parseViewControl(raw: unknown): ViewControl | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  switch (given.kind) {
    case "take-over":
      return { kind: given.kind };
    case "hand-back":
      return {
        kind: "hand-back",
        ...(given.clean === true ? { clean: true as const } : {}),
        ...(given.clear === true ? { clear: true as const } : {}),
      };
    case "secret-mode":
      return typeof given.on === "boolean"
        ? { kind: "secret-mode", on: given.on }
        : null;
    case "resume":
      return typeof given.secret === "string" &&
          /^[0-9a-f]{64}$/.test(given.secret)
        ? { kind: "resume", secret: given.secret }
        : null;
    case "dialog": {
      const id = number(given.id, Number.MAX_SAFE_INTEGER);
      if (typeof given.accept !== "boolean" || id === null) return null;
      if (given.text === undefined) {
        return { kind: "dialog", id, accept: given.accept };
      }
      return typeof given.text === "string" && given.text.length <= TEXT_MAX
        ? { kind: "dialog", id, accept: given.accept, text: given.text }
        : null;
    }
    case "window":
      return typeof given.id === "string" && /^[\w-]{1,64}$/.test(given.id)
        ? { kind: "window", id: given.id }
        : null;
  }
  return null;
}

/** CDP's bits for Control and Meta: with one held, a key types nothing. */
const COMMANDING = 0b0110;

/** The CDP command that carries out one input, and its parameters. */
export function inputCommand(
  input: Exclude<BrowserInput, { kind: "back" | "forward" | "secret" }>,
): [string, Record<string, unknown>] {
  switch (input.kind) {
    case "text":
      return ["Input.insertText", { text: input.text }];
    case "navigate":
      return ["Page.navigate", { url: input.url }];
    case "reload":
      return ["Page.reload", {}];
    case "mouse": {
      const { kind: _kind, ...event } = input;
      return ["Input.dispatchMouseEvent", event];
    }
    case "key": {
      // A key that types carries its text; without it Chrome moves no caret
      // and submits no form.
      const text = input.key === "Enter"
        ? "\r"
        : input.key.length === 1 && !(input.modifiers & COMMANDING)
        ? input.key
        : undefined;
      return ["Input.dispatchKeyEvent", {
        type: input.type === "keyUp"
          ? "keyUp"
          : text === undefined
          ? "rawKeyDown"
          : "keyDown",
        key: input.key,
        code: input.code,
        windowsVirtualKeyCode: input.keyCode,
        nativeVirtualKeyCode: input.keyCode,
        modifiers: input.modifiers,
        ...(text !== undefined && input.type === "keyDown" ? { text } : {}),
      }];
    }
  }
}

/**
 * The CDP commands that put one input event of the secret field in the page.
 * One character the user typed goes in as that key, pressed and let go, as
 * they type it: the page sees real keystrokes at their real times. More than
 * one (a password manager's fill) goes in as one committed text, as an IME or
 * Chrome's own autofill commits it, never split into made-up keystrokes.
 */
export function secretCommands(
  text: string,
): [string, Record<string, unknown>][] {
  const characters = [...text];
  if (characters.length !== 1) return [["Input.insertText", { text }]];
  const upper = text.toUpperCase();
  const keyCode = /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0;
  const code = /^[A-Z]$/.test(upper)
    ? `Key${upper}`
    : /^[0-9]$/.test(text)
    ? `Digit${text}`
    : "";
  const key = {
    key: text,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  };
  return [
    ["Input.dispatchKeyEvent", { type: "keyDown", ...key, text }],
    ["Input.dispatchKeyEvent", { type: "keyUp", ...key }],
  ];
}

/** What a tap of a finger at a point is to the tab: a click there. */
export function tapInputs(x: number, y: number): BrowserInput[] {
  const at = {
    kind: "mouse" as const,
    x,
    y,
    deltaX: 0,
    deltaY: 0,
    modifiers: 0,
  };
  return [
    { ...at, type: "mouseMoved", button: "none", buttons: 0, clickCount: 0 },
    { ...at, type: "mousePressed", button: "left", buttons: 1, clickCount: 1 },
    { ...at, type: "mouseReleased", button: "left", buttons: 0, clickCount: 1 },
  ];
}

/**
 * What a finger dragged by (`dx`, `dy`) is to the tab: the page scrolled the
 * way a touch screen scrolls, the content following the finger.
 */
export function dragInput(
  x: number,
  y: number,
  dx: number,
  dy: number,
): BrowserInput {
  return {
    kind: "mouse",
    type: "mouseWheel",
    x,
    y,
    button: "none",
    buttons: 0,
    clickCount: 0,
    deltaX: -dx,
    deltaY: -dy,
    modifiers: 0,
  };
}

/** A key pressed and let go, for a button that stands for it. */
export function keyInputs(
  key: string,
  code: string,
  keyCode: number,
): BrowserInput[] {
  const pressed = { kind: "key" as const, key, code, keyCode, modifiers: 0 };
  return [{ ...pressed, type: "keyDown" }, { ...pressed, type: "keyUp" }];
}
