/**
 * JSON-RPC over a child process's stdio, one message a line: how helm talks
 * to every provider CLI that serves a protocol of its own (`codex
 * app-server`, `agy acp`).
 */

/**
 * A message as the process writes it. Codex's have no `jsonrpc` member;
 * ACP's do.
 */
export type RpcMessage = Record<string, unknown>;

/** One running process, narrowed so a test can stand in for it. */
export interface RpcProcess {
  /** Writes one message as one line of stdin. */
  send(message: RpcMessage): void;
  /** Every message it writes to stdout, in order; ends when it exits. */
  messages: AsyncIterable<RpcMessage>;
  /** Its last lines of stderr, for an error message. */
  stderr(): string[];
  kill(): void;
  /** Its process id, for the load watch. */
  pid?: number;
  /**
   * A process helm's keeper runs (`src/keeper/client.ts`), which outlives a
   * restart of helm. `handled` says a message is stored and need not be
   * given again; `hold` gives one to the next helm all the same (a request
   * still unanswered) until `release`; `detach` lets go without ending it;
   * `replayed` says a message came from before this helm took it up.
   */
  handled?(message: RpcMessage): void;
  hold?(message: RpcMessage): void;
  release?(message: RpcMessage): void;
  detach?(): void;
  replayed?(message: RpcMessage): boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STDERR_LINES_KEPT = 20;
/** How long a process asked to exit has before it is killed outright. */
const KILL_GRACE_MS = 5_000;

export function spawnRpcProcess({
  executable,
  args,
  cwd,
  env,
  killGraceMs = KILL_GRACE_MS,
}: {
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  killGraceMs?: number;
}): RpcProcess {
  const child = new Deno.Command(executable, {
    args,
    cwd,
    env,
    clearEnv: true,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const writer = child.stdin.getWriter();
  const encoder = new TextEncoder();
  const stderr: string[] = [];
  (async () => {
    for await (const line of lines(child.stderr)) {
      stderr.push(line);
      if (stderr.length > STDERR_LINES_KEPT) stderr.shift();
    }
  })().catch(() => {});
  async function* messages(): AsyncGenerator<RpcMessage> {
    for await (const line of lines(child.stdout)) {
      if (!line.trim()) continue;
      try {
        const message = JSON.parse(line);
        if (isRecord(message)) yield message;
      } catch {
        stderr.push(`unparsed: ${line.slice(0, 200)}`);
      }
    }
    await child.status;
  }
  let exited = false;
  child.status.then(() => (exited = true), () => (exited = true));
  let killing = false;
  // Asked to exit, and killed if it does not: a wedged process would
  // otherwise hold its session, and outlive helm.
  function kill() {
    if (killing || exited) return;
    killing = true;
    try {
      child.kill("SIGTERM");
    } catch {
      return; // Already gone.
    }
    const timer = setTimeout(() => {
      if (exited) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }, killGraceMs);
    Deno.unrefTimer(timer);
    child.status.finally(() => clearTimeout(timer));
  }
  return {
    pid: child.pid,
    send(message) {
      // A process that cannot be written to can do nothing more: it is
      // ended, which ends its messages and fails what waits on it.
      writer.write(encoder.encode(`${JSON.stringify(message)}\n`)).catch(
        (error) => {
          stderr.push(`write failed: ${error}`);
          kill();
        },
      );
    },
    messages: messages(),
    stderr: () => [...stderr],
    kill,
  };
}

async function* lines(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      yield buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
    }
  }
  if (buffer) yield buffer;
}

/** The process answered a request with an error. */
export class RpcError extends Error {}

/**
 * Requests and responses over one process. Its messages are read by `pump`;
 * notifications and the process's own requests go to the handlers.
 */
export class RpcConnection {
  #process: RpcProcess;
  #name: string;
  /** Members every message sent carries. */
  #envelope: RpcMessage;
  #next = 0;
  #pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      onResponse?: (message: RpcMessage) => void;
    }
  >();
  #ended: Error | null = null;

  /**
   * The answer to a request no request of this connection made: one a
   * previous helm sent to a process it left running.
   */
  onStray: ((message: RpcMessage) => void) | null = null;

  /**
   * `name` is what an error message calls the process. `firstId` numbers
   * this connection's requests past those a previous helm may still be
   * waiting on, for a process taken up after a restart.
   */
  constructor(
    process: RpcProcess,
    name: string,
    envelope: RpcMessage = {},
    firstId = 0,
  ) {
    this.#process = process;
    this.#name = name;
    this.#envelope = envelope;
    this.#next = firstId;
  }

  /**
   * `onResponse` is given the response verbatim, an error too, in its place
   * among the notifications: the promise settles only later.
   */
  request(
    method: string,
    params: unknown,
    onResponse?: (message: RpcMessage) => void,
  ): Promise<unknown> {
    if (this.#ended) return Promise.reject(this.#ended);
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, onResponse });
      this.#process.send({ ...this.#envelope, id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.#process.send({
      ...this.#envelope,
      method,
      ...(params === undefined ? {} : { params }),
    });
  }

  respond(id: unknown, result: unknown): void {
    this.#process.send({ ...this.#envelope, id, result });
  }

  respondError(id: unknown, message: string): void {
    this.#process.send({
      ...this.#envelope,
      id,
      error: { code: -32601, message },
    });
  }

  /**
   * Reads until the process ends, handing on what is not a response.
   * Resolves then, with every request still waiting failed.
   */
  async pump(
    onNotification: (message: RpcMessage) => void,
    onRequest: (message: RpcMessage) => void,
  ): Promise<void> {
    try {
      for await (const message of this.#process.messages) {
        const hasMethod = typeof message.method === "string";
        if ("id" in message && !hasMethod) {
          const waiter = this.#pending.get(message.id as number);
          this.#pending.delete(message.id as number);
          if (!waiter) {
            this.onStray?.(message);
          } else {
            waiter.onResponse?.(message);
            if (isRecord(message.error)) {
              waiter.reject(
                new RpcError(
                  String(message.error.message ?? "request failed"),
                ),
              );
            } else {
              waiter.resolve(message.result);
            }
          }
        } else if (hasMethod && "id" in message) {
          onRequest(message);
        } else if (hasMethod) {
          onNotification(message);
        }
        // Stored, or answered or held: a later helm need not see it again.
        this.#process.handled?.(message);
      }
    } finally {
      this.#ended = new Error(`${this.#name} exited.`);
      for (const waiter of this.#pending.values()) waiter.reject(this.#ended);
      this.#pending.clear();
    }
  }
}
