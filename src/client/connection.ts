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

const RETRY_MS = [250, 500, 1000, 2000, 5000];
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

export class Connection {
  connected = false;
  /** helm wants a local key this page does not hold. */
  locked = false;
  #key = localKey();
  #socket: WebSocket | null = null;
  #attempt = 0;
  /**
   * Commands sent and not yet answered. They outlive the socket: after a
   * reconnect each is sent again under the same id, which helm answers with
   * what became of the first sending instead of running it twice.
   */
  #pending = new Map<
    string,
    { command: ClientCommand; settle: (receipt: Receipt) => void }
  >();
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
    // A phone that slept has a dead socket it has not noticed yet.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !this.connected) {
        this.#connect();
      }
    });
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

  #connect(): void {
    if (this.locked) return;
    if (
      this.#socket && this.#socket.readyState <= WebSocket.OPEN
    ) return;
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${scheme}//${location.host}/ws`, [
      SOCKET_PROTOCOL,
      ...(this.#key ? [`${KEY_PROTOCOL_PREFIX}${this.#key}`] : []),
    ]);
    this.#socket = socket;
    socket.onopen = () => {
      this.#attempt = 0;
      this.connected = true;
      for (const { command } of this.#pending.values()) {
        socket.send(JSON.stringify({ type: "command", command }));
      }
      this.#onStatus(true);
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data) as ServerMessage;
      if (message.type === "receipt") {
        this.#pending.get(message.receipt.commandId)?.settle(message.receipt);
        this.#pending.delete(message.receipt.commandId);
      }
      this.#onMessage(message);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.connected = false;
      this.#onStatus(false);
      const wait = RETRY_MS[Math.min(this.#attempt++, RETRY_MS.length - 1)];
      setTimeout(() => this.#connect(), wait);
    };
  }

  /** Whether a command sent from this page is still unanswered. */
  get waiting(): boolean {
    return this.#pending.size > 0;
  }

  send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  /**
   * Sends a command and resolves with what became of it. A command sent
   * again under its first id, as from a page reloaded before the answer
   * came, is answered with what became of the first sending.
   */
  command(
    command: NewCommand,
    id: string = crypto.randomUUID(),
  ): Promise<Receipt> {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      return Promise.resolve({
        commandId: id,
        sessionId: null,
        status: "failed",
        error: { code: "disconnected", message: "Not connected to helm." },
        updatedAt: new Date().toISOString(),
      });
    }
    const sent = { ...command, id } as ClientCommand;
    return new Promise((resolve) => {
      this.#pending.set(id, { command: sent, settle: resolve });
      this.send({ type: "command", command: sent });
    });
  }
}
