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
 * The picture zooms and pans in the page only (`browser-zoom.ts`): two
 * fingers pinch and pan it, a double tap zooms in and back, and a trackpad's
 * pinch (a wheel with Control) zooms it too. Chrome's window never changes.
 * A JavaScript dialog the page opens is shown as a sheet, answered from the
 * view that holds the browser; a window a page opens while it is held is
 * shown, with a strip to switch between the windows open.
 *
 * **Enter a secret** turns the typing field into the phone's secure form
 * before it takes focus (`type="password"`, and `autocomplete` for a password
 * or a one-time code), so the phone neither learns nor shows what is typed,
 * and its password manager or a code from Messages can fill it. Each input
 * event goes to the server as it comes, and the field is cleared: nothing is
 * kept here. Above it, the site it goes to, as the server read it. A hold a
 * secret was entered in is handed back only after the user says the page may
 * go back as it is, or has it cleared.
 *
 * What does not come through: a passkey or Touch ID prompt, a file picker, a
 * permission prompt and Chrome's own bubbles, and Chrome's own autofill (it
 * cannot fill a picture). Those are done at the Mac helm runs on.
 */

import { html, LitElement, nothing } from "lit";
import { icon } from "./icons.ts";
import {
  dragInput,
  keyInputs,
  tapInputs,
  type ViewDialog,
  type ViewHold,
  type ViewWindow,
} from "../browser/view.ts";
import { socketProtocols } from "./connection.ts";
import {
  type Box,
  clampZoom,
  doubleTap,
  FIT,
  panBy,
  pinch,
  toTab,
  type Zoom,
  zoomAt,
  zoomTransform,
} from "./browser-zoom.ts";
import { takeOverWished } from "./browser-take.ts";

const BUTTONS = ["left", "middle", "right"] as const;
const RETRY_MS = 2000;
/** How far a finger moves, in screen pixels, before it is a drag, not a tap. */
const TAP_SLOP = 8;
/** Two taps this close in time (ms) and place (px) are a double tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 30;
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
  /** How the picture is zoomed, in the page only. */
  #zoom: Zoom = FIT;
  /** Two fingers on the picture: the zoom and where they were as they began. */
  #pinch: { zoom: Zoom; distance: number; x: number; y: number } | null = null;
  /** The last tap, which a second one soon after makes a double tap. */
  #lastTap: { at: number; x: number; y: number } | null = null;
  /** A dialog the page opened, as the server last said. */
  #dialog: ViewDialog | null = null;
  /** The windows open while this view holds the browser. */
  #windows: ViewWindow[] = [];
  /** Who has the browser in their hands, as the server last said. */
  #hold: ViewHold | null = null;
  /** Asked for, and not yet answered. */
  #asking = false;
  /** A resume is on its way: the secret it carries is not to be dropped. */
  #resuming = false;
  /** When this view last sent input, which pushes the idle end back. */
  #lastSent = 0;
  /** The typing field is in its secure form: the user is entering a secret. */
  #secret = false;
  /** The server has said where this secret goes since it was started. */
  #secretSeen = false;
  /** What the secure field asks the phone for. */
  #secretKind: "password" | "one-time-code" = "password";
  /** Characters sent in secret mode, shown as dots; the text is not kept. */
  #secretSent = 0;
  /** Hand back was asked after a secret: the user is asked about the page. */
  #confirming = false;
  #tick: ReturnType<typeof setInterval> | undefined;
  /** Opened from a hand-over's Take over: take over once the state comes. */
  #takeOnOpen = false;

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#takeOnOpen = takeOverWished();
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
        this.#dialog = (message.dialog ?? null) as ViewDialog | null;
        const shown = this.#windows.find((each) => each.shown)?.id;
        this.#windows = Array.isArray(message.windows)
          ? message.windows as ViewWindow[]
          : [];
        // Another window is a picture of its own: it starts as it fits.
        if (this.#windows.find((each) => each.shown)?.id !== shown) {
          this.#setZoom(FIT);
        }
        // Secret mode ends with the hold, or when the server ended it (the
        // page went to another site), once it had said where it went.
        if (!hold?.yours) {
          this.#leaveSecret();
          this.#confirming = false;
        } else if (hold.secret) this.#secretSeen = true;
        else if (this.#secretSeen) this.#leaveSecret();
        // Another view has it now, or it ended: this tab's secret is dead.
        // Not while a resume is on its way: the state can still name this
        // tab's old socket as the holder.
        if (!this.#resuming && (!hold || (!hold.yours && !hold.away))) {
          keepSecret(null);
        }
        clearInterval(this.#tick);
        if (hold) this.#tick = setInterval(() => this.requestUpdate(), 1000);
        // Opened from a hand-over's Take over, the user's tap: taken now,
        // unless this tab is picking up a hold of its own.
        // A resume under way answers first: "not-held" takes over then.
        if (this.#takeOnOpen && !this.#resuming) {
          this.#takeOnOpen = false;
          if (!hold?.yours) this.#takeOver();
        }
        this.requestUpdate();
        return;
      }
      case "held":
        // Picked up a hold of this tab's own: nothing more to take.
        this.#takeOnOpen = false;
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
        // The tab's old hold was gone: the user's tap still takes over.
        if (this.#takeOnOpen) {
          this.#takeOnOpen = false;
          this.#takeOver();
        }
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

  /**
   * Hands the browser back. After a secret, the user is first asked whether
   * the page, as they see it one last time, may go back as it is.
   */
  #handBack(answer: "clean" | "clear" | null = null): void {
    if (this.#hold?.tainted && answer === null) {
      this.#confirming = true;
      this.requestUpdate();
      return;
    }
    this.#confirming = false;
    this.#leaveSecret();
    this.#socket?.send(JSON.stringify({
      kind: "hand-back",
      ...(answer === "clean" ? { clean: true } : {}),
      ...(answer === "clear" ? { clear: true } : {}),
    }));
    this.requestUpdate();
  }

  /**
   * Starts entering a secret. The field is made secure, then focused, in
   * the tap itself: a phone raises its keyboard only for a focus a tap
   * makes, and the field must be secure before then, so that no character
   * of the secret is ever typed into it in its ordinary form.
   */
  #enterSecret(): void {
    if (!this.#holding()) return;
    const field = this.querySelector<HTMLInputElement>(".browser-typed");
    if (!field) return;
    // A field focused in its ordinary form keeps that keyboard: it is let go
    // of first, and focused again once secure.
    field.blur();
    field.value = "";
    field.type = "password";
    field.autocomplete = this.#secretAutocomplete();
    this.#secret = true;
    this.#secretSeen = false;
    this.#secretSent = 0;
    field.focus();
    this.#control({ kind: "secret-mode", on: true });
    this.requestUpdate();
    // A desktop shows the field only in secret mode: it is focused once
    // shown, with no keyboard to raise.
    this.updateComplete.then(() => {
      if (this.#secret && document.activeElement !== field) field.focus();
    });
  }

  #secretAutocomplete(): AutoFill {
    return this.#secretKind === "one-time-code"
      ? "one-time-code"
      : "current-password";
  }

  /** Stops entering a secret; the field goes back to its ordinary form. */
  #leaveSecret(tell = false): void {
    if (!this.#secret) return;
    const field = this.querySelector<HTMLInputElement>(".browser-typed");
    if (field) {
      field.blur();
      field.value = "";
    }
    this.#secret = false;
    this.#secretSeen = false;
    this.#secretSent = 0;
    if (tell) this.#control({ kind: "secret-mode", on: false });
    this.requestUpdate();
  }

  /** A password, or a one-time code: what the phone is asked to fill. */
  #setSecretKind(kind: "password" | "one-time-code"): void {
    this.#secretKind = kind;
    const field = this.querySelector<HTMLInputElement>(".browser-typed");
    if (field && this.#secret) field.autocomplete = this.#secretAutocomplete();
    this.requestUpdate();
    field?.focus();
  }

  /**
   * One input event of the secure field, sent as it comes: one character
   * typed, or a password manager's whole fill. The field is cleared at once,
   * so nothing of the secret stays in the page.
   */
  #secretInput(event: Event): void {
    if (!this.#secret) return;
    const field = event.currentTarget as HTMLInputElement;
    const text = field.value;
    field.value = "";
    // Nothing goes before the user is shown where it goes: it is dropped,
    // not kept for later.
    if (!text || !this.#hold?.secret) return;
    this.#secretSent += [...text].length;
    this.#send({ kind: "secret", text });
    this.requestUpdate();
  }

  /** Keys in the secure field that type nothing go to the page as keys. */
  #secretKey(event: KeyboardEvent): void {
    // helm's own shortcuts never see a key typed here.
    event.stopPropagation();
    if (!this.#secret) return;
    const named: Record<string, [string, number]> = {
      Enter: ["Enter", 13],
      Tab: ["Tab", 9],
      Backspace: ["Backspace", 8],
    };
    const key = named[event.key];
    if (!key) return;
    // The field is always empty: a deletion is the page's.
    event.preventDefault();
    this.#press(event.key, key[0], key[1]);
  }

  /** Asks something of the hold: a dialog's answer, a window to show. */
  #control(control: object): void {
    if (!this.#holding()) return;
    this.#lastSent = Date.now();
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(control));
    }
  }

  #answer(accept: boolean): void {
    const field = this.querySelector<HTMLInputElement>(".browser-dialog-text");
    const dialog = this.#dialog;
    if (!dialog) return;
    this.#control({
      kind: "dialog",
      id: dialog.id,
      accept,
      ...(field && accept ? { text: field.value } : {}),
    });
  }

  /** The canvas's box as laid out, before its zoom. */
  #base(canvas: HTMLCanvasElement): Box {
    const frame = canvas.parentElement!;
    const box = frame.getBoundingClientRect();
    return {
      left: box.left + frame.clientLeft,
      top: box.top + frame.clientTop,
      width: canvas.offsetWidth,
      height: canvas.offsetHeight,
    };
  }

  /** Zooms the picture: a transform on the canvas, and nothing more. */
  #setZoom(zoom: Zoom): void {
    const canvas = this.querySelector("canvas");
    if (!canvas) {
      this.#zoom = FIT;
      return;
    }
    this.#zoom = clampZoom(zoom, canvas.offsetWidth, canvas.offsetHeight);
    canvas.style.transform = zoomTransform(this.#zoom);
    canvas.parentElement?.classList.toggle("zoomed", this.#zoom.scale > 1);
  }

  /** A ring where a tap landed, so it feels taken before the frame shows it. */
  #ring(clientX: number, clientY: number): void {
    const frame = this.querySelector<HTMLElement>(".browser-frame");
    if (!frame) return;
    const box = frame.getBoundingClientRect();
    const ring = document.createElement("span");
    ring.className = "browser-tap";
    ring.style.left = `${clientX - box.left - frame.clientLeft}px`;
    ring.style.top = `${clientY - box.top - frame.clientTop}px`;
    frame.append(ring);
    const remove = () => ring.remove();
    ring.addEventListener("animationend", remove);
    setTimeout(remove, 1000);
  }

  async #draw(jpeg: Blob): Promise<void> {
    const canvas = this.querySelector("canvas");
    if (!canvas) return;
    const picture = await createImageBitmap(jpeg);
    if (canvas.width !== picture.width || canvas.height !== picture.height) {
      canvas.width = picture.width;
      canvas.height = picture.height;
      // A picture of another shape: the zoom is kept to its edges.
      this.#setZoom(this.#zoom);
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
    // The box as drawn, zoom and all: the one formula, zoomed or not.
    const [x, y] = toTab(
      event.clientX,
      event.clientY,
      canvas.getBoundingClientRect(),
      this.#size,
    );
    const moving = type === "mouseMoved" || type === "mouseWheel";
    this.#send({
      kind: "mouse",
      type,
      x,
      y,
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
   * Fingers on the picture. One finger, while this view holds the browser:
   * a tap is a click and a drag scrolls the page. A touch screen has no
   * mouse to send, and the events a browser makes up for one come late and
   * without the drag. Watching, one finger pans a zoomed picture, or scrolls
   * helm's page. Two fingers pinch and pan the picture, and a double tap
   * zooms it in or back to fit, whether holding or not: all in the page.
   */
  #touch(type: "start" | "move" | "end", event: TouchEvent): void {
    // The canvas takes every touch (`touch-action: none`), so the browser
    // neither zooms helm's page nor makes up a mouse for it.
    event.preventDefault();
    const canvas = event.currentTarget as HTMLCanvasElement;
    const holding = this.#holding();
    const touches = event.touches;
    if (type === "start") {
      if (touches.length >= 2) {
        // A second finger makes it a pinch: the first is no tap or drag.
        this.#finger = null;
        const base = this.#base(canvas);
        this.#pinch = {
          zoom: this.#zoom,
          distance: Math.hypot(
            touches[0].clientX - touches[1].clientX,
            touches[0].clientY - touches[1].clientY,
          ),
          x: (touches[0].clientX + touches[1].clientX) / 2 - base.left,
          y: (touches[0].clientY + touches[1].clientY) / 2 - base.top,
        };
        return;
      }
      if (this.#pinch) return;
      const touch = event.changedTouches[0];
      this.#finger = { x: touch.clientX, y: touch.clientY, moved: 0 };
      return;
    }
    if (type === "move") {
      const started = this.#pinch;
      if (started) {
        if (touches.length < 2) return;
        const base = this.#base(canvas);
        this.#setZoom(pinch(
          started.zoom,
          started.distance,
          started.x,
          started.y,
          Math.hypot(
            touches[0].clientX - touches[1].clientX,
            touches[0].clientY - touches[1].clientY,
          ),
          (touches[0].clientX + touches[1].clientX) / 2 - base.left,
          (touches[0].clientY + touches[1].clientY) / 2 - base.top,
          base.width,
          base.height,
        ));
        return;
      }
      const finger = this.#finger;
      if (!finger) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - finger.x;
      const dy = touch.clientY - finger.y;
      finger.moved += Math.abs(dx) + Math.abs(dy);
      if (finger.moved <= TAP_SLOP) return;
      finger.x = touch.clientX;
      finger.y = touch.clientY;
      if (holding) {
        const box = canvas.getBoundingClientRect();
        const scale = this.#size.width / box.width;
        this.#send(dragInput(
          ...toTab(touch.clientX, touch.clientY, box, this.#size),
          dx * scale,
          dy * scale,
        ));
      } else if (this.#zoom.scale > 1) {
        this.#setZoom(panBy(this.#zoom, dx, dy));
      } else {
        this.querySelector(".browser-stage")?.scrollBy(-dx, -dy);
      }
      return;
    }
    // A pinch lasts until its last finger is lifted.
    if (this.#pinch) {
      if (touches.length === 0) this.#pinch = null;
      this.#finger = null;
      return;
    }
    const finger = this.#finger;
    this.#finger = null;
    if (!finger || finger.moved > TAP_SLOP) return;
    const now = Date.now();
    const last = this.#lastTap;
    if (
      last && now - last.at < DOUBLE_TAP_MS &&
      Math.hypot(finger.x - last.x, finger.y - last.y) < DOUBLE_TAP_SLOP
    ) {
      // The second tap is the zoom's, not a second click.
      this.#lastTap = null;
      const base = this.#base(canvas);
      this.#setZoom(doubleTap(
        this.#zoom,
        finger.x - base.left,
        finger.y - base.top,
        base.width,
        base.height,
      ));
      return;
    }
    this.#lastTap = { at: now, x: finger.x, y: finger.y };
    if (!holding) return;
    this.#ring(finger.x, finger.y);
    const box = canvas.getBoundingClientRect();
    for (
      const input of tapInputs(...toTab(finger.x, finger.y, box, this.#size))
    ) {
      this.#send(input);
    }
  }

  /** A wheel with Control is a trackpad's pinch: it zooms the picture. */
  #wheel(event: WheelEvent): void {
    event.preventDefault();
    const canvas = event.currentTarget as HTMLCanvasElement;
    if (event.ctrlKey) {
      const base = this.#base(canvas);
      this.#setZoom(zoomAt(
        this.#zoom,
        Math.exp(-event.deltaY / 100),
        event.clientX - base.left,
        event.clientY - base.top,
      ));
      return;
    }
    this.#mouse("mouseWheel", event, {
      deltaX: event.deltaX,
      deltaY: event.deltaY,
    });
  }

  /** The dialog a page opened, as a sheet over the picture. */
  #dialogSheet() {
    const dialog = this.#dialog;
    if (!dialog) return nothing;
    const leaving = dialog.type === "beforeunload";
    return html`
      <div class="browser-dialog" role="alertdialog" aria-modal="true">
        <div class="browser-dialog-card">
          <p class="muted">${dialog.site ?? "The page"} ${leaving
            ? "asks"
            : "says"}</p>
          <p class="browser-dialog-message">${leaving
            ? "Leave this page? Changes you made may not be saved."
            : dialog.message}</p>
          ${dialog.type === "prompt" && dialog.answerable
            ? html`
              <input
                class="browser-dialog-text"
                type="text"
                autocapitalize="off"
                autocomplete="off"
                autocorrect="off"
                spellcheck="false"
                .value="${dialog.defaultPrompt}"
                @keydown="${(event: KeyboardEvent) => {
                  if (event.key === "Enter") this.#answer(true);
                }}"
              >
            `
            : nothing}
          ${dialog.answerable
            ? html`
              <div class="browser-dialog-actions">
                ${dialog.type === "alert" ? nothing : html`
                  <button @click="${() => this.#answer(false)}">
                    ${leaving ? "Stay" : "Cancel"}
                  </button>
                `}
                <button class="primary" @click="${() => this.#answer(true)}">
                  ${leaving ? "Leave" : "OK"}
                </button>
              </div>
            `
            : html`
              <p class="muted">Take the browser over to answer it. Sessions
                are told it waits for you.</p>
            `}
        </div>
      </div>
    `;
  }

  /** The windows open while this view holds the browser, to switch between. */
  #windowStrip() {
    if (this.#windows.length < 2) return nothing;
    return html`
      <nav class="browser-windows" aria-label="Windows open">
        ${this.#windows.map((each) =>
          html`
            <button
              class="${each.shown ? "primary" : ""}"
              aria-pressed="${each.shown}"
              title="${each.tab
                ? "The tab sessions use"
                : "A window the page opened: closed when you hand back"}"
              @click="${() => this.#control({ kind: "window", id: each.id })}"
            >
              ${each.label}
            </button>
          `
        )}
      </nav>
    `;
  }

  /** What was typed in the field under the bar goes to the tab, whole. */
  #type(event: Event): void {
    event.preventDefault();
    // A secret goes key by key as typed, never as a submitted whole.
    if (this.#secret) return;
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

  /**
   * Enter a secret, and while one is entered, where it goes. The button is
   * highlighted when the page's focus looks like a password or code field;
   * that is a hint only, and the button is always there.
   */
  #secretBar(hold: ViewHold) {
    const suggested = hold.focus !== null && !this.#secret;
    const where = hold.secret
      ? html`Goes to <strong class="browser-secret-origin">${
        hold.secret
          .origin ?? "a page with no web address"
      }</strong>`
      : hold.secretEnded
      ? html`<span class="browser-secret-ended">${hold.secretEnded}</span>`
      : "Reading which site it goes to…";
    return html`
      <div class="browser-secret ${this.#secret ? "on" : ""}" role="group">
        ${this.#secret
          ? html`
            <span class="browser-secret-where">${where}</span>
            <span class="browser-secret-kind" role="radiogroup">
              ${(["password", "one-time-code"] as const).map((kind) =>
                html`
                  <button
                    type="button"
                    role="radio"
                    aria-checked="${this.#secretKind === kind}"
                    class="${this.#secretKind === kind ? "primary" : ""}"
                    @click="${() => this.#setSecretKind(kind)}"
                  >
                    ${kind === "password" ? "Password" : "Code"}
                  </button>
                `
              )}
            </span>
            <span class="muted">${this.#secretSent > 0
              ? `${"•".repeat(Math.min(this.#secretSent, 24))} sent`
              : "Type it, or fill it from your password manager, below."}</span>
            <button type="button" @click="${() => this.#leaveSecret(true)}">
              Done
            </button>
          `
          : html`
            <button
              type="button"
              class="${suggested ? "primary suggested" : ""}"
              title="${suggested
                ? hold.focus === "one-time-code"
                  ? "The page seems to ask for a code"
                  : "The page seems to ask for a password"
                : "Type or fill a password or code, unseen and unkept"}"
              @click="${() => {
                if (hold.focus === "one-time-code") {
                  this.#secretKind = "one-time-code";
                } else if (hold.focus === "password") {
                  this.#secretKind = "password";
                }
                this.#enterSecret();
              }}"
            >
              ${icon("lock")} Enter a secret
            </button>
          `}
        <span class="muted browser-secret-limit">Kept from agents using helm's
          tools, from other views and from helm's logs; not from an agent set
          on attacking helm, which could read helm's local key and act as
          you.</span>
      </div>
    `;
  }

  /** Who has the browser, and the button that changes it. */
  #holdBar() {
    const hold = this.#hold;
    if (hold?.yours && this.#confirming) {
      return html`
        <div class="browser-hold mine confirming" role="alertdialog">
          <span><strong>A secret was entered here. Hand back this page?</strong>
            The session gets the page as you see it below, and can read
            anything the page can show, a password it reveals too. If in doubt,
            clear it.</span>
          <span class="browser-hold-actions">
            <button @click="${() => this.#handBack("clear")}">
              Clear it, then hand back
            </button>
            <button class="primary" @click="${() => this.#handBack("clean")}">
              Hand back this page
            </button>
            <button @click="${() => {
              this.#confirming = false;
              this.requestUpdate();
            }}">Keep it</button>
          </span>
        </div>
      `;
    }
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
        ${this.#secretBar(hold)}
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

  /** The host the tab is on, for the user who holds it. */
  #siteHere(): string | null {
    const site = this.#holding() ? this.#hold?.site : null;
    if (!site) return null;
    try {
      return new URL(site).host;
    } catch {
      return null;
    }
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
            placeholder="${this.#siteHere() ?? "Go to an address"}"
          >
        </form>
        <form
          class="browser-bar browser-type ${this.#secret ? "secret-on" : ""}"
          @submit="${(event: Event) => this.#type(event)}"
        >
          <input
            class="browser-typed ${this.#secret ? "secret" : ""}"
            type="${this.#secret ? "password" : "text"}"
            autocapitalize="off"
            autocomplete="${this.#secret ? this.#secretAutocomplete() : "off"}"
            autocorrect="off"
            spellcheck="false"
            placeholder="${this.#secret
              ? this.#secretKind === "one-time-code"
                ? "The code: sent as you type"
                : "The password: sent as you type"
              : "Type into the page"}"
            @input="${(event: Event) => this.#secretInput(event)}"
            @keydown="${(event: KeyboardEvent) => this.#secretKey(event)}"
          >
          ${this.#secret ? nothing : html`
            <button type="submit" title="Put the text in the page">Type</button>
          `}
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
          the field above; pinch or double-tap to zoom the picture. A passkey, Touch ID or a file picker needs the Mac helm runs
          on.
        </p>
        ${this.#windowStrip()}
        <div class="browser-stage ${this.#hold && !holding ? "hidden" : ""}">
          <div class="browser-frame">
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
            @wheel="${(event: WheelEvent) => this.#wheel(event)}"
            @touchstart="${(event: TouchEvent) => this.#touch("start", event)}"
            @touchmove="${(event: TouchEvent) => this.#touch("move", event)}"
            @touchend="${(event: TouchEvent) => this.#touch("end", event)}"
            @touchcancel="${() => {
              this.#finger = null;
              this.#pinch = null;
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
          ${this.#dialogSheet()}
          </div>
        </div>
      </main>
    `;
  }
}

customElements.define("helm-browser-view", BrowserViewElement);
