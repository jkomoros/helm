/**
 * The machine's end of the link: connects to home, connects again whenever
 * that is lost, and gives home's commands to the executor.
 */

import { hostname } from "node:os";
import { Executor } from "./executor.ts";
import {
  HEARTBEAT_MS,
  MACHINE_HEADER,
  MACHINE_KEY_HEADER,
  type MachineMessage,
  parseHomeMessage,
} from "./protocol.ts";

const RETRY_MS = [500, 1000, 2000, 5000, 10_000, 30_000];

/** What a machine was told when it was linked. */
export interface LinkConfig {
  /** Home's address, as a page opens it. */
  home: string;
  name: string;
  key: string;
}

/**
 * Home's address from what a person typed. Only HTTPS proves that it is home
 * that answers, and home is trusted to run anything here.
 */
export function homeAddress(typed: string): string {
  const url = new URL(typed.includes("://") ? typed : `https://${typed}`);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
    throw new Error("Home's address must be https://");
  }
  return url.origin;
}

function headersFor({ name, key }: LinkConfig): Record<string, string> {
  return { [MACHINE_HEADER]: name, [MACHINE_KEY_HEADER]: key };
}

/** Asks home whether it would take this machine. Null when it would. */
export async function whyRefused(config: LinkConfig): Promise<string | null> {
  try {
    const response = await fetch(`${config.home}/machine`, {
      headers: headersFor(config),
      redirect: "error",
    });
    const text = (await response.text()).slice(0, 300);
    // "Upgrade Required": everything but the WebSocket was in order.
    return response.status === 426 ? null : `${response.status} ${text}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export class MachineLink {
  #config: LinkConfig;
  #log: (line: string) => void;
  #heartbeatMs: number;
  #executor: Executor;
  #socket: WebSocket | null = null;
  #attempt = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(
    config: LinkConfig,
    { log = console.log, heartbeatMs = HEARTBEAT_MS }: {
      log?: (line: string) => void;
      heartbeatMs?: number;
    } = {},
  ) {
    this.#config = config;
    this.#log = log;
    this.#heartbeatMs = heartbeatMs;
    this.#executor = new Executor(({ command, result }) => {
      this.#log(
        `ended ${command.id}: ${result.cutShort ?? `exit ${result.exitCode}`}`,
      );
      this.#send({ type: "done", command, result });
    });
  }

  start(): void {
    this.#connect();
  }

  /** Stops what is running here and closes the link. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#retry);
    await this.#executor.stopAll();
    this.#socket?.close();
  }

  #send(message: MachineMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message));
    }
  }

  #connect(): void {
    const socket = new WebSocket(
      `${this.#config.home.replace(/^http/, "ws")}/machine`,
      // Deno's WebSocket takes request headers; the DOM types do not know it.
      { headers: headersFor(this.#config) } as unknown as string[],
    );
    this.#socket = socket;
    let opened = false;
    let answered = true;
    let beat: ReturnType<typeof setInterval> | undefined;
    const lost = () => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      clearInterval(beat);
      if (this.#stopped) return;
      const wait = RETRY_MS[Math.min(this.#attempt++, RETRY_MS.length - 1)];
      this.#log(
        opened
          ? "lost the link to home; connecting again"
          : `could not reach home; trying again in ${wait / 1000}s`,
      );
      if (!opened) {
        whyRefused(this.#config).then((why) => {
          if (why && !this.#stopped) this.#log(`home says: ${why}`);
        });
      }
      this.#retry = setTimeout(() => this.#connect(), wait);
    };
    socket.onopen = () => {
      opened = true;
      this.#attempt = 0;
      this.#log(`linked to ${this.#config.home} as ${this.#config.name}`);
      const finished = this.#executor.finished();
      this.#send({
        type: "hello",
        host: hostname(),
        running: this.#executor.running(),
        finished: finished.map(({ command }) => command.id),
      });
      for (const { command, result } of finished) {
        this.#send({ type: "done", command, result });
      }
      // A Mac that slept holds a socket whose other end is long gone, and
      // nothing says so until something is asked of it.
      beat = setInterval(() => {
        if (!answered) {
          lost();
          socket.close();
          return;
        }
        answered = false;
        this.#send({ type: "ping" });
      }, this.#heartbeatMs);
    };
    socket.onmessage = (event) => {
      if (this.#socket !== socket) return;
      answered = true;
      let message;
      try {
        message = parseHomeMessage(event.data);
      } catch (error) {
        this.#log(`ignored a message: ${error}`);
        return;
      }
      switch (message.type) {
        case "run": {
          const { id, sessionId, cwd, command } = message.command;
          this.#log(
            `run ${id} for session ${sessionId} in ${cwd ?? "~"}: ${command}`,
          );
          this.#executor.run(message.command);
          return;
        }
        case "stop":
          this.#executor.stop(message.id);
          return;
        case "collected":
          this.#executor.collected(message.id);
          return;
        case "pong":
          return;
      }
    };
    socket.onerror = (event) => event.preventDefault();
    socket.onclose = lost;
  }
}
