/**
 * The page's one WebSocket. It reconnects by itself, and tells the app when
 * it is back so the app can ask for what it missed.
 */

import type { Receipt } from "../host/types.ts";
import {
  KEY_HEADER,
  KEY_PROTOCOL_PREFIX,
  SOCKET_PROTOCOL,
} from "../web/auth.ts";
import type {
  ClientCommand,
  ClientMessage,
  ServerMessage,
} from "../web/protocol.ts";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K>
  : never;
/** A command before the connection gives it an id. */
export type NewCommand = DistributiveOmit<ClientCommand, "id">;

const KEY_STORE = "helm.local-key";

/**
 * This install's local key, which a page on the Mac itself must present.
 * `deno task open` hands it over in the address's fragment, which a browser
 * never sends anywhere; it is kept for next time and taken out of the
 * address.
 */
function localKey(): string | null {
  const handed = /^#key=([0-9a-f]{64})$/.exec(location.hash)?.[1];
  try {
    if (handed) {
      localStorage.setItem(KEY_STORE, handed);
      history.replaceState(null, "", location.pathname);
    }
    return localStorage.getItem(KEY_STORE);
  } catch {
    return handed ?? null;
  }
}

/**
 * The subprotocols a socket to helm offers: helm's own, and the local key if
 * this page holds one, which is how a socket presents it.
 */
export function socketProtocols(): string[] {
  const key = localKey();
  return [SOCKET_PROTOCOL, ...(key ? [`${KEY_PROTOCOL_PREFIX}${key}`] : [])];
}

/** Retries after a dropped socket: quick at first, never long. */
const RETRY_MS = [250, 500, 1000, 2000, 3000];
/** A socket still opening after this long is given up and tried again. */
export const OPEN_MS = 8_000;
/** A command that could not be sent for this long fails, and says so. */
export const UNSENT_MS = 30_000;
/** A command sent and unanswered this long makes the page check the socket. */
export const ANSWER_MS = 5_000;
/** A page tells helm it came to the front at most this often. */
const FRONT_MS = 15_000;
/**
 * A socket that hears nothing this long after a ping is doubted: a second
 * socket is tried beside it, and whichever speaks first is kept.
 */
export const PROBE_MS = 4_000;

interface Pending {
  command: ClientCommand;
  settle: (receipt: Receipt) => void;
  /** Written to a socket at least once. */
  sent: boolean;
  /** Counting down to failing: it waits for a socket to go out on. */
  armed?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Why this is more than a socket that reconnects: on a phone with a flaky
 * connection the socket is down often, and iOS keeps a socket open after a
 * change of network though nothing will ever cross it. So a command made
 * while the socket is down waits here and is sent once it is back (under
 * its own id, which helm answers once however often it is sent), failing
 * only if it could not be sent in `UNSENT_MS`. A socket is checked with a
 * ping whenever the page comes back to the front or the network changes,
 * and whenever a command goes unanswered for `ANSWER_MS`.
 *
 * A ping that goes unanswered does not say which of two things is wrong: a
 * socket that is dead, or a helm too busy to answer for a moment. Dropping
 * the socket is right for the first and wrong for the second: helm, already
 * behind, must then greet a new socket with everything a page needs, and
 * the user is shown as cut off from a helm that would have answered
 * (docs/perf.md, 2026-12-25). So a silent socket is kept while a second one
 * is tried beside it. If helm speaks on the old one first, it was only
 * slow, and the second is closed. If the second opens first, the old one
 * was dead, and the second takes its place. If neither does within
 * `PROBE_MS`, helm is out of reach, and the page says so and retries.
 */
export class Connection {
  connected = false;
  /** helm wants a local key this page does not hold. */
  locked = false;
  #key = localKey();
  #socket: WebSocket | null = null;
  #attempt = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #opening: ReturnType<typeof setTimeout> | undefined;
  /** When the socket last heard anything from helm. */
  #heard = 0;
  /** The ping in flight: when it went, and the timer that gives up on it. */
  #probe: { at: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The socket tried beside one that went silent, and when to give up. */
  #trial:
    | { socket: WebSocket; timer: ReturnType<typeof setTimeout> }
    | null = null;
  /**
   * Commands not yet answered. They outlive the socket: after a reconnect
   * each is sent again under the same id, which helm answers with what
   * became of the first sending instead of running it twice.
   */
  #pending = new Map<string, Pending>();
  /**
   * Presses that are messages rather than commands (`sendSoon`), made while
   * the socket was down: sent once it is back, unless they are too old.
   */
  #held: { message: ClientMessage; at: number }[] = [];
  #onMessage: (message: ServerMessage) => void;
  #onStatus: (connected: boolean) => void;

  constructor(
    onMessage: (message: ServerMessage) => void,
    onStatus: (connected: boolean) => void,
  ) {
    this.#onMessage = onMessage;
    this.#onStatus = onStatus;
    this.#begin();
    // The key handed to a page that is already open.
    addEventListener("hashchange", () => {
      if (location.hash.startsWith("#key=") && localKey()) location.reload();
    });
    // A phone that slept, or changed network, may hold a dead socket it has
    // not noticed: check at once rather than wait for the next retry.
    const wake = () => this.wake();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") wake();
    });
    addEventListener("pageshow", wake);
    addEventListener("focus", wake);
    addEventListener("online", wake);
  }

  /** When the page last told helm it came to the front. */
  #frontAt = -Infinity;

  /**
   * Tells helm the page is at the front, at most every `FRONT_MS`, so it
   * looks at origin's main now and an update that landed elsewhere shows at
   * once rather than at its next look.
   */
  #front(): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (document.visibilityState !== "visible") return;
    const now = Date.now();
    if (now - this.#frontAt < FRONT_MS) return;
    this.#frontAt = now;
    socket.send(JSON.stringify({ type: "front" } satisfies ClientMessage));
  }

  /** Finds out whether helm will take this page before trying a socket. */
  async #begin(): Promise<void> {
    try {
      const response = await fetch("/whoami", {
        headers: this.#key ? { [KEY_HEADER]: this.#key } : {},
      });
      const who = await response.json();
      if (who.keyOk === false) {
        this.locked = true;
        this.#onStatus(false);
        return;
      }
    } catch {
      // The socket's own retries cover a server that is not up yet.
    }
    this.#connect();
  }

  /**
   * The page came back, or the network changed: reconnect now if the socket
   * is down, else make sure the one it holds is alive.
   */
  wake(): void {
    if (this.locked) return;
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#check();
      this.#front();
    } else {
      this.#attempt = 0;
      this.#connect();
    }
  }

  #connect(): void {
    if (this.locked) return;
    if (
      this.#socket && this.#socket.readyState <= WebSocket.OPEN
    ) return;
    clearTimeout(this.#retry);
    const socket = this.#dial();
    this.#socket = socket;
    clearTimeout(this.#opening);
    this.#opening = setTimeout(() => {
      if (socket.readyState === WebSocket.CONNECTING) this.#drop(socket);
    }, OPEN_MS);
    socket.onopen = () => this.#opened(socket);
    this.#listen(socket);
  }

  #dial(): WebSocket {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    return new WebSocket(`${scheme}//${location.host}/ws`, [
      SOCKET_PROTOCOL,
      ...(this.#key ? [`${KEY_PROTOCOL_PREFIX}${this.#key}`] : []),
    ]);
  }

  /** The page's socket is open: what waited on it goes out. */
  #opened(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    clearTimeout(this.#opening);
    this.#attempt = 0;
    this.#heard = Date.now();
    this.connected = true;
    for (const [id, pending] of this.#pending) this.#write(id, pending);
    const fresh = Date.now() - UNSENT_MS;
    for (const { message, at } of this.#held.splice(0)) {
      if (at >= fresh) socket.send(JSON.stringify(message));
    }
    this.#onStatus(true);
    this.#front();
  }

  /** Hears the page's socket, for as long as it is the page's. */
  #listen(socket: WebSocket): void {
    socket.onmessage = (event) => {
      if (this.#socket !== socket) return;
      this.#heard = Date.now();
      // It was only slow: the socket tried beside it is not needed.
      this.#endTrial();
      const message = JSON.parse(event.data) as ServerMessage;
      if (this.#probe) {
        clearTimeout(this.#probe.timer);
        this.#probe = null;
        // The answer to a ping, or from a helm older than pings, its
        // refusal of one: either way the socket is alive.
        if (
          message.type === "error" && message.message === "unknown message type"
        ) return;
      }
      if (message.type === "pong") return;
      if (message.type === "receipt") {
        const pending = this.#pending.get(message.receipt.commandId);
        if (pending) {
          clearTimeout(pending.timer);
          this.#pending.delete(message.receipt.commandId);
          pending.settle(message.receipt);
        }
      }
      this.#onMessage(message);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      this.#drop(socket);
    };
  }

  /**
   * Gives up on a socket, closed or silent, and tries again: at once when
   * it had been open (the network blinked), else after a short wait.
   */
  #drop(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    const wasOpen = this.connected;
    this.#socket = null;
    clearTimeout(this.#opening);
    if (this.#probe) clearTimeout(this.#probe.timer);
    this.#probe = null;
    this.#endTrial();
    socket.onopen = socket.onmessage = socket.onclose = null;
    try {
      socket.close();
    } catch {
      // Closing a socket that never opened can throw; it is dropped anyway.
    }
    this.connected = false;
    // A command that was sent waits for the next socket: give it the same
    // time to get there as one made while the socket was down.
    for (const [id, pending] of this.#pending) this.#arm(id, pending);
    this.#onStatus(false);
    const wait = wasOpen
      ? 0
      : RETRY_MS[Math.min(this.#attempt++, RETRY_MS.length - 1)];
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => this.#connect(), wait);
  }

  /** Closes the socket tried beside the page's own, if one is. */
  #endTrial(): void {
    const trial = this.#trial;
    if (!trial) return;
    this.#trial = null;
    clearTimeout(trial.timer);
    trial.socket.onopen = trial.socket.onclose = null;
    try {
      trial.socket.close();
    } catch {
      // Closing a socket that never opened can throw.
    }
  }

  /**
   * The page's socket went silent: dead, or helm is slow. It is kept, and
   * a second is tried beside it; see the class's note for what follows.
   */
  #doubt(socket: WebSocket): void {
    if (this.#socket !== socket || this.#trial) return;
    const trial = this.#dial();
    this.#trial = {
      socket: trial,
      // Neither spoke: helm is out of reach.
      timer: setTimeout(() => this.#drop(socket), PROBE_MS),
    };
    trial.onopen = () => {
      if (this.#trial?.socket !== trial || this.#socket !== socket) return;
      // helm took a new socket while the old stayed silent: the old is dead.
      clearTimeout(this.#trial.timer);
      this.#trial = null;
      socket.onopen = socket.onmessage = socket.onclose = null;
      try {
        socket.close();
      } catch {
        // It is replaced either way.
      }
      this.connected = false;
      // What waits on an answer from the old socket hears that it is gone.
      this.#onStatus(false);
      this.#socket = trial;
      this.#listen(trial);
      this.#opened(trial);
    };
  }

  /**
   * Pings the open socket. If nothing comes back it is doubted, not
   * dropped: `#doubt`.
   */
  #check(): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.#probe) return;
    const at = Date.now();
    this.#probe = {
      at,
      timer: setTimeout(() => {
        this.#probe = null;
        if (this.#heard < at) this.#doubt(socket);
      }, PROBE_MS),
    };
    socket.send(JSON.stringify({ type: "ping" } satisfies ClientMessage));
  }

  /** Sends a waiting command on the open socket. */
  #write(id: string, pending: Pending): void {
    clearTimeout(pending.timer);
    pending.sent = true;
    pending.armed = false;
    this.#socket!.send(
      JSON.stringify({ type: "command", command: pending.command }),
    );
    // Unanswered for a while: perhaps the socket is dead and does not know.
    pending.timer = setTimeout(() => {
      if (this.#pending.get(id) === pending) this.#check();
    }, ANSWER_MS);
  }

  /** Fails a command that still has no socket to go out on in time. */
  #arm(id: string, pending: Pending): void {
    if (pending.armed) return;
    clearTimeout(pending.timer);
    pending.armed = true;
    pending.timer = setTimeout(() => {
      if (this.#pending.get(id) !== pending || this.connected) return;
      this.#pending.delete(id);
      pending.settle({
        commandId: id,
        sessionId: null,
        status: "failed",
        error: {
          code: "disconnected",
          message: pending.sent
            ? "Lost the connection to helm before it answered. " +
              "It may have gone through: check before trying again."
            : "Could not reach helm, so that was not sent. Try again " +
              "once it reconnects.",
        },
        updatedAt: new Date().toISOString(),
      });
    }, UNSENT_MS);
  }

  /** Whether a command sent from this page is still unanswered. */
  get waiting(): boolean {
    return this.#pending.size > 0;
  }

  /** How many presses wait for the socket to come back. */
  get queued(): number {
    if (this.connected) return 0;
    const fresh = Date.now() - UNSENT_MS;
    return this.#pending.size +
      this.#held.filter(({ at }) => at >= fresh).length;
  }

  /** Sends a request now, or not at all: what it asks for is asked again. */
  send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  /**
   * Sends a press that is a message, not a command (an update's approval):
   * now, or once the socket is back if that is within `UNSENT_MS`. A later
   * press of the same type replaces one still waiting, as it says what the
   * user wants now.
   */
  sendSoon(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
      return;
    }
    this.#held = this.#held.filter((held) =>
      held.message.type !== message.type
    );
    this.#held.push({ message, at: Date.now() });
    this.wake();
  }

  /**
   * Sends a command and resolves with what became of it. While the socket
   * is down it waits to be sent, and fails only after `UNSENT_MS`. A command
   * sent again under its first id, as from a page reloaded before the
   * answer came, is answered with what became of the first sending.
   */
  command(
    command: NewCommand,
    id: string = crypto.randomUUID(),
  ): Promise<Receipt> {
    const sent = { ...command, id } as ClientCommand;
    return new Promise((resolve) => {
      const pending: Pending = { command: sent, settle: resolve, sent: false };
      this.#pending.set(id, pending);
      if (this.#socket?.readyState === WebSocket.OPEN) {
        this.#write(id, pending);
      } else {
        this.#arm(id, pending);
        this.wake();
      }
    });
  }
}
