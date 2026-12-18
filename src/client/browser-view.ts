/**
 * helm's browser, in the page: the tab as Chrome draws it, and the user's
 * mouse and keys sent back to it. For watching what a session does there,
 * and for signing in to a site from wherever helm is open.
 *
 * What does not come through: a passkey or Touch ID prompt, a file picker, a
 * permission prompt and other dialogs Chrome draws outside the page, and a
 * password manager's autofill (it cannot fill a picture). Those are done at
 * the Mac helm runs on.
 */

import { html, LitElement, nothing } from "lit";
import { icon } from "./icons.ts";
import { dragInput, keyInputs, tapInputs } from "../browser/view.ts";
import { socketProtocols } from "./connection.ts";

const BUTTONS = ["left", "middle", "right"] as const;
const RETRY_MS = 2000;
/** How far a finger moves, in screen pixels, before it is a drag, not a tap. */
const TAP_SLOP = 8;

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
      this.requestUpdate();
    };
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        this.#size = JSON.parse(event.data);
        return;
      }
      this.#draw(event.data as Blob);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      this.#state = "lost";
      this.requestUpdate();
      this.#retry = setTimeout(() => this.#connect(), RETRY_MS);
    };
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

  protected override render() {
    return html`
      <main class="pane browser">
        <header class="pane-head">
          <a class="back" href="#">Sessions</a>
          <h1>Browser</h1>
          <span class="muted">${this.#state === "live"
            ? this.#drawn ? nothing : "Starting Chrome…"
            : this.#state === "lost"
            ? "Not connected; trying again…"
            : "Connecting…"}</span>
        </header>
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
        <p class="muted browser-note">
          This is helm's own Chrome. What you sign in to here, a session you let
          use the browser can use as you. Click the page to type in it; paste
          works. On a touch screen, tap to click, drag to scroll, and type in
          the field above. A passkey, Touch ID or a file picker needs the Mac helm runs
          on.
        </p>
        <div class="browser-stage">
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
