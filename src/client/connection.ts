/**
 * The page's one WebSocket. It reconnects by itself, and tells the app when
 * it is back so the app can ask for what it missed.
 */

import type { Receipt } from "../host/types.ts";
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

export class Connection {
  connected = false;
  #socket: WebSocket | null = null;
  #attempt = 0;
  #pending = new Map<string, (receipt: Receipt) => void>();
  #onMessage: (message: ServerMessage) => void;
  #onStatus: (connected: boolean) => void;

  constructor(
    onMessage: (message: ServerMessage) => void,
    onStatus: (connected: boolean) => void,
  ) {
    this.#onMessage = onMessage;
    this.#onStatus = onStatus;
    this.#connect();
    // A phone that slept has a dead socket it has not noticed yet.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !this.connected) {
        this.#connect();
      }
    });
  }

  #connect(): void {
    if (
      this.#socket && this.#socket.readyState <= WebSocket.OPEN
    ) return;
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${scheme}//${location.host}/ws`);
    this.#socket = socket;
    socket.onopen = () => {
      this.#attempt = 0;
      this.connected = true;
      this.#onStatus(true);
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data) as ServerMessage;
      if (message.type === "receipt") {
        this.#pending.get(message.receipt.commandId)?.(message.receipt);
        this.#pending.delete(message.receipt.commandId);
      }
      this.#onMessage(message);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.connected = false;
      this.#onStatus(false);
      // Whatever was in flight may or may not have happened; the receipt
      // is not coming on this socket.
      for (const [commandId, settle] of this.#pending) {
        settle({
          commandId,
          sessionId: null,
          status: "unknown",
          error: {
            code: "disconnected",
            message: "The connection dropped before helm answered.",
          },
          updatedAt: new Date().toISOString(),
        });
      }
      this.#pending.clear();
      const wait = RETRY_MS[Math.min(this.#attempt++, RETRY_MS.length - 1)];
      setTimeout(() => this.#connect(), wait);
    };
  }

  send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  /** Sends a command and resolves with what became of it. */
  command(command: NewCommand): Promise<Receipt> {
    const id = crypto.randomUUID();
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      return Promise.resolve({
        commandId: id,
        sessionId: null,
        status: "failed",
        error: { code: "disconnected", message: "Not connected to helm." },
        updatedAt: new Date().toISOString(),
      });
    }
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.send({
        type: "command",
        command: { ...command, id } as ClientCommand,
      });
    });
  }
}
