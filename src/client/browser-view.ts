/**
 * helm's browser, in the page: the tab as Chrome draws it, and the user's
 * mouse and keys sent back to it. For watching what a session does there,
 * and for signing in to a site from wherever helm is open.
 *
 * A view watches. Its mouse and keys reach the tab only once the user takes
 * the browser over (`docs/design/browser-remote.md`): then no session acts
 * there and no other view sees it, until they hand it back or it ends by
 * itself. The secret that lets this tab pick its hold up again, after its
 * socket drops (a phone switching to its password app), is kept in
 * `sessionStorage`, which no other tab sees.
 *
 * What does not come through: a passkey or Touch ID prompt, a file picker, a
 * permission prompt and other dialogs Chrome draws outside the page, and a
 * password manager's autofill (it cannot fill a picture). Those are done at
 * the Mac helm runs on.
 */

import { html, LitElement, nothing } from "lit";
import { icon } from "./icons.ts";
import {
  dragInput,
  keyInputs,
  tapInputs,
  type ViewHold,
} from "../browser/view.ts";
import { socketProtocols } from "./connection.ts";

const BUTTONS = ["left", "middle", "right"] as const;
const RETRY_MS = 2000;
/** How far a finger moves, in screen pixels, before it is a drag, not a tap. */
const TAP_SLOP = 8;
/** Where this tab keeps the secret that resumes its take-over. */
const HOLD_KEY = "helm.browser-hold";

function heldSecret(): string | null {
  try {
    return sessionStorage.getItem(HOLD_KEY);
  } catch {
    return null;
  }
}

function keepSecret(secret: string | null): void {
  try {
    if (secret) sessionStorage.setItem(HOLD_KEY, secret);
    else sessionStorage.removeItem(HOLD_KEY);
  } catch {
    // Storage is off: a dropped socket ends the hold, after its grace.
  }
}

/** Minutes and seconds left, as a countdown shows them. */
export function timeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** CDP's modifier bits. */
function modifiers(event: MouseEvent | KeyboardEvent): number {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) |
    (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

export class BrowserViewElement extends LitElement {
  #socket: WebSocket | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** The tab's size in CSS pixels, from the newest frame. */
  #size = { width: 1, height: 1 };
  #state: "connecting" | "live" | "lost" = "connecting";
  #drawn = false;
  /** The finger on the tab: where it is, and whether it has dragged. */
  #finger: { x: number; y: number; moved: number } | null = null;
  /** Who has the browser in their hands, as the server last said. */
  #hold: ViewHold | null = null;
  /** Asked for, and not yet answered. */
  #asking = false;
  /** A resume is on its way: the secret it carries is not to be dropped. */
  #resuming = false;
  /** When this view last sent input, which pushes the idle end back. */
  #lastSent = 0;
  #tick: ReturnType<typeof setInterval> | undefined;

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#connect();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.#retry);
    clearInterval(this.#tick);
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
  }

  #connect(): void {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(
      `${scheme}//${location.host}/browser`,
      socketProtocols(),
    );
    socket.binaryType = "blob";
    this.#socket = socket;
    socket.onopen = () => {
      this.#state = "live";
      // This tab held the browser when its socket dropped: pick it up.
      const secret = heldSecret();
      if (secret) {
        this.#resuming = true;
        socket.send(JSON.stringify({ kind: "resume", secret }));
      }
      this.requestUpdate();
    };
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        this.#message(JSON.parse(event.data));
        return;
      }
      this.#draw(event.data as Blob);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      // Nothing asked on this socket will be answered.
      this.#asking = false;
      this.#resuming = false;
      this.#state = "lost";
      this.requestUpdate();
      this.#retry = setTimeout(() => this.#connect(), RETRY_MS);
    };
  }

  #message(message: Record<string, unknown>): void {
    switch (message.type) {
      case "size":
        this.#size = {
          width: Number(message.width) || 1,
          height: Number(message.height) || 1,
        };
        return;
      case "state": {
        const hold = (message.hold ?? null) as ViewHold | null;
        this.#hold = hold;
        // Another view has it now, or it ended: this tab's secret is dead.
        // Not while a resume is on its way: the state can still name this
        // tab's old socket as the holder.
        if (!this.#resuming && (!hold || (!hold.yours && !hold.away))) {
          keepSecret(null);
        }
        clearInterval(this.#tick);
        if (hold) this.#tick = setInterval(() => this.requestUpdate(), 1000);
        this.requestUpdate();
        return;
      }
      case "held":
        this.#asking = false;
        this.#resuming = false;
        keepSecret(String(message.secret));
        this.querySelector<HTMLElement>("canvas")?.focus();
        this.requestUpdate();
        return;
      case "not-held":
        this.#asking = false;
        this.#resuming = false;
        keepSecret(null);
        this.requestUpdate();
        return;
    }
  }

  /** Whether this view's input reaches the tab. */
  #holding(): boolean {
    return this.#hold?.yours === true;
  }

  #takeOver(): void {
    const hold = this.#hold;
    if (
      hold && !hold.yours &&
      !confirm(
        hold.away
          ? "Your take-over of the browser is waiting for its view to come back. Take it here?"
          : "Another view of yours has the browser. Take it here?",
      )
    ) return;
    this.#asking = true;
    this.#socket?.send(JSON.stringify({ kind: "take-over" }));
    this.requestUpdate();
  }

  #handBack(): void {
    this.#socket?.send(JSON.stringify({ kind: "hand-back" }));
  }

  async #draw(jpeg: Blob): Promise<void> {
    const canvas = this.querySelector("canvas");
    if (!canvas) return;
    const picture = await createImageBitmap(jpeg);
    if (canvas.width !== picture.width || canvas.height !== picture.height) {
      canvas.width = picture.width;
      canvas.height = picture.height;
    }
    canvas.getContext("2d")?.drawImage(picture, 0, 0);
    picture.close();
    if (!this.#drawn) {
      this.#drawn = true;
      this.requestUpdate();
    }
  }

  #send(input: object): void {
    // The server drops it too; this only spares the link.
    if (!this.#holding()) return;
    this.#lastSent = Date.now();
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(input));
    }
  }

  #mouse(
    type: string,
    event: MouseEvent,
    more: Record<string, unknown> = {},
  ): void {
    const canvas = event.currentTarget as HTMLCanvasElement;
    const box = canvas.getBoundingClientRect();
    const moving = type === "mouseMoved" || type === "mouseWheel";
    this.#send({
      kind: "mouse",
      type,
      x: (event.clientX - box.left) * this.#size.width / box.width,
      y: (event.clientY - box.top) * this.#size.height / box.height,
      button: type === "mouseMoved" && !event.buttons
        ? "none"
        : BUTTONS[event.button] ?? "left",
      buttons: event.buttons,
      clickCount: moving ? 0 : Math.min(event.detail || 1, 3),
      modifiers: modifiers(event),
      ...more,
    });
  }

  /**
   * A finger on the tab: a tap is a click, a drag scrolls. A touch screen
   * has no mouse to send, and the events a browser makes up for one come
   * late and without the drag.
   */
  #touch(type: "start" | "move" | "end", event: TouchEvent): void {
    // Watching, a finger scrolls helm's page as anywhere else.
    if (!this.#holding()) return;
    event.preventDefault();
    const canvas = event.currentTarget as HTMLCanvasElement;
    const box = canvas.getBoundingClientRect();
    const scale = this.#size.width / box.width;
    const touch = event.changedTouches[0];
    const at = (x: number, y: number) =>
      [(x - box.left) * scale, (y - box.top) * scale] as const;
    if (type === "start") {
      this.#finger = event.touches.length === 1
        ? { x: touch.clientX, y: touch.clientY, moved: 0 }
        : null;
      return;
    }
    const finger = this.#finger;
    if (!finger) return;
    if (type === "move") {
      const dx = touch.clientX - finger.x;
      const dy = touch.clientY - finger.y;
      finger.moved += Math.abs(dx) + Math.abs(dy);
      if (finger.moved <= TAP_SLOP) return;
      this.#send(
        dragInput(...at(touch.clientX, touch.clientY), dx * scale, dy * scale),
      );
      finger.x = touch.clientX;
      finger.y = touch.clientY;
      return;
    }
    this.#finger = null;
    if (finger.moved > TAP_SLOP) return;
    for (const input of tapInputs(...at(finger.x, finger.y))) {
      this.#send(input);
    }
  }

  /** What was typed in the field under the bar goes to the tab, whole. */
  #type(event: Event): void {
    event.preventDefault();
    const field = this.querySelector<HTMLInputElement>(".browser-typed")!;
    if (field.value) this.#send({ kind: "text", text: field.value });
    field.value = "";
  }

  #press(key: string, code: string, keyCode: number): void {
    for (const input of keyInputs(key, code, keyCode)) this.#send(input);
  }

  #key(type: "keyDown" | "keyUp", event: KeyboardEvent): void {
    if (!this.#holding()) return;
    // Paste is left to the browser, whose paste event carries the text.
    if ((event.metaKey || event.ctrlKey) && event.key === "v") return;
    this.#send({
      kind: "key",
      type,
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      modifiers: modifiers(event),
    });
    // The key is the browser's: helm's own shortcuts must not also take it.
    event.preventDefault();
    event.stopPropagation();
  }

  #go(event: Event): void {
    event.preventDefault();
    const field = this.querySelector<HTMLInputElement>(".browser-address")!;
    const typed = field.value.trim();
    if (!typed) return;
    this.#send({
      kind: "navigate",
      url: /^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`,
    });
    field.value = "";
    this.querySelector("canvas")?.focus();
  }

  /** Who has the browser, and the button that changes it. */
  #holdBar() {
    const hold = this.#hold;
    if (hold?.yours) {
      // The server says when it would end idle as of its last word; input
      // sent since pushes that back.
      const left = Math.min(
        hold.endsAt,
        Math.max(hold.idleEndsAt, this.#lastSent + hold.idleMs),
      ) - Date.now();
      return html`
        <div class="browser-hold mine" role="status">
          <span><strong>You have the browser.</strong> No session acts in it,
            and no other view sees it, until you hand it back.
            <span class="muted">Ends in ${timeLeft(left)} without input.</span>
          </span>
          <button class="primary" @click="${() => this.#handBack()}">
            Hand back
          </button>
        </div>
      `;
    }
    if (hold) {
      return html`
        <div class="browser-hold elsewhere" role="status">
          <span>${hold.away
            ? "Your take-over is waiting for its view to come back."
            : "Another view of yours has the browser."} Nothing of it is shown
            here meanwhile.</span>
          <button ?disabled="${this.#asking}" @click="${() =>
            this.#takeOver()}">
            Take it here
          </button>
        </div>
      `;
    }
    return html`
      <div class="browser-hold" role="status">
        <span class="muted">Watching. Take the browser over to click and type
          in it: sessions wait until you hand it back.</span>
        <button
          class="primary"
          ?disabled="${this.#asking || this.#state !== "live"}"
          @click="${() => this.#takeOver()}"
        >
          Take over
        </button>
      </div>
    `;
  }

  protected override render() {
    const holding = this.#holding();
    return html`
      <main class="pane browser ${holding ? "holding" : ""}">
        <header class="pane-head">
          <a class="back" href="#">Sessions</a>
          <h1>Browser</h1>
          <span class="muted">${this.#state === "live"
            ? this.#drawn ? nothing : "Starting Chrome…"
            : this.#state === "lost"
            ? "Not connected; trying again…"
            : "Connecting…"}</span>
        </header>
        ${this.#holdBar()}
        <fieldset class="browser-controls" ?disabled="${!holding}">
        <form class="browser-bar" @submit="${(event: Event) =>
          this.#go(event)}">
          <button
            type="button"
            title="Back"
            @click="${() => this.#send({ kind: "back" })}"
          >
            ${icon("back")}
          </button>
          <button
            type="button"
            title="Forward"
            @click="${() => this.#send({ kind: "forward" })}"
          >
            ${icon("forward")}
          </button>
          <button
            type="button"
            title="Reload"
            @click="${() => this.#send({ kind: "reload" })}"
          >
            ${icon("refresh")}
          </button>
          <input
            class="browser-address"
            type="text"
            inputmode="url"
            autocapitalize="off"
            autocomplete="off"
            spellcheck="false"
            placeholder="Go to an address"
          >
        </form>
        <form class="browser-bar browser-type" @submit="${(event: Event) =>
          this.#type(event)}">
          <input
            class="browser-typed"
            type="text"
            autocapitalize="off"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            placeholder="Type into the page"
          >
          <button type="submit" title="Put the text in the page">Type</button>
          <button
            type="button"
            title="Delete"
            @click="${() => this.#press("Backspace", "Backspace", 8)}"
          >
            ⌫
          </button>
          <button
            type="button"
            title="Enter"
            @click="${() => this.#press("Enter", "Enter", 13)}"
          >
            ⏎
          </button>
          <button
            type="button"
            title="Tab"
            @click="${() => this.#press("Tab", "Tab", 9)}"
          >
            ⇥
          </button>
        </form>
        </fieldset>
        <p class="muted browser-note">
          This is helm's own Chrome. What you sign in to here, a session you let
          use the browser can use as you. Take it over to act in it; then click
          the page to type in it, and paste works. On a touch screen, tap to click, drag to scroll, and type in
          the field above. A passkey, Touch ID or a file picker needs the Mac helm runs
          on.
        </p>
        <div class="browser-stage ${this.#hold && !holding ? "hidden" : ""}">
          <canvas
            tabindex="0"
            @mousedown="${(event: MouseEvent) => {
              (event.currentTarget as HTMLElement).focus();
              this.#mouse("mousePressed", event);
              event.preventDefault();
            }}"
            @mouseup="${(event: MouseEvent) =>
              this.#mouse("mouseReleased", event)}"
            @mousemove="${(event: MouseEvent) =>
              this.#mouse("mouseMoved", event)}"
            @wheel="${(event: WheelEvent) => {
              this.#mouse("mouseWheel", event, {
                deltaX: event.deltaX,
                deltaY: event.deltaY,
              });
              event.preventDefault();
            }}"
            @touchstart="${(event: TouchEvent) => this.#touch("start", event)}"
            @touchmove="${(event: TouchEvent) => this.#touch("move", event)}"
            @touchend="${(event: TouchEvent) => this.#touch("end", event)}"
            @touchcancel="${() => this.#finger = null}"
            @contextmenu="${(event: Event) => event.preventDefault()}"
            @keydown="${(event: KeyboardEvent) => this.#key("keyDown", event)}"
            @keyup="${(event: KeyboardEvent) => this.#key("keyUp", event)}"
            @paste="${(event: ClipboardEvent) => {
              const text = event.clipboardData?.getData("text");
              if (text) this.#send({ kind: "text", text });
              event.preventDefault();
            }}"
          ></canvas>
        </div>
      </main>
    `;
  }
}

customElements.define("helm-browser-view", BrowserViewElement);
