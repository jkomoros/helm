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
import { socketProtocols } from "./connection.ts";

const BUTTONS = ["left", "middle", "right"] as const;
const RETRY_MS = 2000;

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

  #send(input: Record<string, unknown>): void {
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
            ←
          </button>
          <button
            type="button"
            title="Forward"
            @click="${() => this.#send({ kind: "forward" })}"
          >
            →
          </button>
          <button
            type="button"
            title="Reload"
            @click="${() => this.#send({ kind: "reload" })}"
          >
            ↻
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
        <p class="muted browser-note">
          This is helm's own Chrome. What you sign in to here, a session you let
          use the browser can use as you. Click the page to type in it; paste
          works. A passkey, Touch ID or a file picker needs the Mac helm runs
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
