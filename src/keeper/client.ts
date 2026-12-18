/**
 * helm's side of the keeper (`keeper.ts`, docs/keeper.md): starts it when it
 * is not running, lists what it keeps, and gives a driver a kept process as
 * an `RpcProcess`, the same seam a process of helm's own goes through.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isRecord,
  type RpcMessage,
  type RpcProcess,
} from "../host/json-rpc.ts";

/**
 * The keeper's version, in its socket's name: a helm whose keeper differs
 * starts one of its own, and the old one's processes are not taken up.
 * Raise it whenever `keeper.ts` changes.
 */
export const KEEPER_VERSION = 1;

const KEEPER = fileURLToPath(new URL("./keeper.ts", import.meta.url));
const STARTUP_MS = 5_000;

/** A process the keeper keeps, as it lists it. */
export interface KeptInfo {
  id: string;
  /** What helm calls it: the provider and helm's session id. */
  name: string;
  pid: number;
  /** What the driver asked to be kept with it. */
  meta: unknown;
  attached: boolean;
  exited: number | null;
}

export interface KeptSpawn {
  name: string;
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  meta?: unknown;
}

/** An `RpcProcess` the keeper runs, with what a reattaching driver needs. */
export interface KeptProcess extends RpcProcess {
  /** The message has been handled: the keeper need not give it again. */
  handled(message: RpcMessage): void;
  /** Gives it again to the next helm, handled or not, until released. */
  hold(message: RpcMessage): void;
  release(message: RpcMessage): void;
  /** Lets go without ending it: helm is restarting. Its messages end. */
  detach(): void;
  /** Whether a message came from before this attach. */
  replayed(message: RpcMessage): boolean;
}

async function* frames(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<Record<string, unknown>> {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const text = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const frame = JSON.parse(text);
        if (isRecord(frame)) yield frame;
      } catch {
        // Not a frame.
      }
    }
  }
}

const encoder = new TextEncoder();

export class Keeper {
  #dir: string;
  #keyFile: string;
  #portFile: string;
  #starting: Promise<void> | null = null;

  /** `dir` is helm's data directory, where its key, port and log live. */
  constructor(dir: string) {
    this.#dir = dir;
    this.#keyFile = join(dir, `keeper-v${KEEPER_VERSION}.key`);
    this.#portFile = join(dir, `keeper-v${KEEPER_VERSION}.port`);
  }

  /** The key every connection presents, made once per data directory. */
  #key(): string {
    try {
      return Deno.readTextFileSync(this.#keyFile).trim();
    } catch {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const key = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
        .join("");
      Deno.writeTextFileSync(this.#keyFile, key, { mode: 0o600 });
      return key;
    }
  }

  /** Opens one connection, sends its first line. */
  async #open(first: Record<string, unknown>): Promise<Deno.TcpConn> {
    const port = Number(Deno.readTextFileSync(this.#portFile).trim());
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    const writer = conn.writable.getWriter();
    await writer.write(
      encoder.encode(`${JSON.stringify({ ...first, key: this.#key() })}\n`),
    );
    writer.releaseLock();
    return conn;
  }

  /** One request, one answer. */
  async #ask(first: Record<string, unknown>): Promise<Record<string, unknown>> {
    const conn = await this.#open(first);
    try {
      for await (const frame of frames(conn.readable)) return frame;
      throw new Error("The keeper closed without answering.");
    } finally {
      try {
        conn.close();
      } catch {
        // Closed already.
      }
    }
  }

  /** Starts the keeper if none answers, in a process group of its own. */
  ensure(): Promise<void> {
    this.#starting ??= this.#ensure().finally(() => (this.#starting = null));
    return this.#starting;
  }

  async #ensure(): Promise<void> {
    if (await this.#answers()) return;
    this.#key();
    try {
      Deno.removeSync(this.#portFile);
    } catch {
      // None left.
    }
    // `set -m` puts the keeper in a process group of its own, so launchd
    // ending helm's does not end it.
    const log = join(this.#dir, "keeper.log");
    await new Deno.Command("/bin/sh", {
      args: [
        "-c",
        'set -m; "$0" run --no-config --no-lock --no-prompt --quiet ' +
        '--allow-read="$1" --allow-write="$1" --allow-net=127.0.0.1 ' +
        '--allow-run "$2" "$1" </dev/null >>"$3" 2>&1 &',
        Deno.execPath(),
        this.#dir,
        KEEPER,
        log,
      ],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).output();
    const until = Date.now() + STARTUP_MS;
    while (Date.now() < until) {
      if (await this.#answers()) return;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error("helm's keeper did not start.");
  }

  async #answers(): Promise<boolean> {
    try {
      await this.#ask({ op: "list" });
      return true;
    } catch {
      return false;
    }
  }

  /** What it keeps; nothing when it is not running. */
  async list(): Promise<KeptInfo[]> {
    try {
      const answer = await this.#ask({ op: "list" });
      return Array.isArray(answer.processes)
        ? answer.processes as KeptInfo[]
        : [];
    } catch {
      return [];
    }
  }

  /** Starts a process under the keeper. Failures surface as its end. */
  spawn(options: KeptSpawn): KeptProcess {
    return new Kept(async () => {
      await this.ensure();
      const answer = await this.#ask({ op: "spawn", ...options });
      if (typeof answer.id !== "string") {
        throw new Error(String(answer.error ?? "The keeper did not start it."));
      }
      return {
        id: answer.id,
        conn: await this.#open({ op: "attach", id: answer.id }),
        pid: typeof answer.pid === "number" ? answer.pid : undefined,
      };
    }, false);
  }

  /** Takes up a process a previous helm left with the keeper. */
  attach(info: KeptInfo): KeptProcess {
    return new Kept(
      async () => ({
        id: info.id,
        conn: await this.#open({ op: "attach", id: info.id }),
      }),
      true,
      info.pid,
    );
  }
}

const STDERR_KEPT = 20;

interface Connected {
  id: string;
  conn: Deno.TcpConn;
  pid?: number;
}

class Kept implements KeptProcess {
  pid?: number;
  messages: AsyncIterable<RpcMessage>;
  #conn: Promise<Connected>;
  #writer: Promise<WritableStreamDefaultWriter<Uint8Array>>;
  #stderr: string[] = [];
  #seqs = new WeakMap<RpcMessage, number>();
  #replayed = new WeakSet<RpcMessage>();
  #detached = false;
  #writes: Promise<unknown> = Promise.resolve();
  #ended = false;

  constructor(
    connect: () => Promise<Connected>,
    adopting: boolean,
    pid?: number,
  ) {
    this.pid = pid;
    this.#conn = connect().then((connected) => {
      this.pid ??= connected.pid;
      return connected;
    });
    this.#writer = this.#conn.then(({ conn }) => conn.writable.getWriter());
    // A failure to connect is told by the messages ending.
    this.#writer.catch(() => {});
    this.messages = this.#read(adopting);
  }

  async *#read(adopting: boolean): AsyncGenerator<RpcMessage> {
    let conn: Deno.TcpConn;
    try {
      conn = (await this.#conn).conn;
    } catch (error) {
      this.#stderr.push(error instanceof Error ? error.message : String(error));
      return;
    }
    // Lines from before this attach, up to the first that comes after it,
    // are the previous helm's: only an adopting driver sees any.
    let replaying = adopting;
    try {
      for await (const frame of frames(conn.readable)) {
        if (frame.caughtUp === true) {
          replaying = false;
          continue;
        }
        if (typeof frame.exit === "number") {
          if (Array.isArray(frame.stderr)) {
            this.#stderr.push(...frame.stderr.map(String));
          }
          this.#send({ forget: true });
          break;
        }
        if (typeof frame.line !== "string" || typeof frame.seq !== "number") {
          continue;
        }
        let message: unknown;
        try {
          message = JSON.parse(frame.line);
        } catch {
          this.#stderr.push(`unparsed: ${frame.line.slice(0, 200)}`);
          this.#send({ ack: frame.seq });
          continue;
        }
        if (!isRecord(message)) continue;
        this.#seqs.set(message, frame.seq);
        if (replaying || frame.held === true) this.#replayed.add(message);
        yield message;
      }
    } catch {
      // Detached, or the keeper went away.
    } finally {
      this.#ended = true;
      if (!this.#detached && this.#stderr.length === 0) {
        this.#stderr.push("helm's keeper let go of it.");
      }
      if (this.#stderr.length > STDERR_KEPT) {
        this.#stderr.splice(0, this.#stderr.length - STDERR_KEPT);
      }
    }
  }

  #send(frame: Record<string, unknown>): void {
    if (this.#ended && !("forget" in frame)) return;
    // In order, and all written before a detach closes the connection.
    this.#writes = this.#writes.then(() => this.#writer).then((writer) =>
      writer.write(encoder.encode(`${JSON.stringify(frame)}\n`))
    ).catch(() => {});
  }

  send(message: RpcMessage): void {
    this.#send({ write: JSON.stringify(message) });
  }

  stderr(): string[] {
    return [...this.#stderr];
  }

  kill(): void {
    this.#send({ kill: true });
  }

  handled(message: RpcMessage): void {
    const seq = this.#seqs.get(message);
    if (seq !== undefined) this.#send({ ack: seq });
  }

  hold(message: RpcMessage): void {
    const seq = this.#seqs.get(message);
    if (seq !== undefined) this.#send({ hold: seq });
  }

  release(message: RpcMessage): void {
    const seq = this.#seqs.get(message);
    if (seq !== undefined) this.#send({ release: seq });
  }

  replayed(message: RpcMessage): boolean {
    return this.#replayed.has(message);
  }

  detach(): void {
    this.#detached = true;
    this.#writes.then(() => this.#conn).then(({ conn }) => conn.close())
      .catch(() => {});
  }
}
