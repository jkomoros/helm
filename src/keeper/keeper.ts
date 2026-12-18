/**
 * helm's keeper: a small process that owns agent processes (`agy acp`,
 * `codex app-server`) so that they outlive a restart of helm
 * (docs/keeper.md). It knows nothing of their protocols: it starts a program,
 * relays its stdin and stdout a line at a time, numbers each line of output,
 * and keeps the lines helm has not yet acknowledged, so a helm that comes
 * back can take up where the last one stopped.
 *
 * Its one argument is helm's data directory. It listens on 127.0.0.1, on a
 * port the system picks, written to `keeper-v<version>.port` there. Every
 * connection's first line carries the key in `keeper-v<version>.key`, which
 * helm writes there (readable by its user only) before starting it; any
 * other connection is closed without a word. It imports nothing, so that it
 * changes only when this file does: its files carry `KEEPER_VERSION`, and a
 * helm with another version starts a keeper of its own.
 *
 * Each connection's first line says what it is for, with `key`:
 *
 * - `{"op":"list"}`: answered with every process it keeps, then closed.
 * - `{"op":"spawn", name, executable, args, cwd, env, meta}`: starts one,
 *   answered with `{id, pid}` or `{error}`, then closed.
 * - `{"op":"attach", id}`: from then on this connection is that process's.
 *   The keeper sends `{seq, line}` for each line of output not acknowledged
 *   (held lines first), then `{caughtUp: true}`, then lines as they come,
 *   and `{exit, stderr}` when it ends.
 *   helm sends `{write}` (a line for stdin), `{ack: seq}` (stored up to
 *   here), `{hold: seq}` (replay this line to the next attach, even though
 *   acknowledged: a request still unanswered), `{release: seq}` and
 *   `{kill: true}`, and `{forget: true}` once it has read the exit. A second
 *   attach replaces the first.
 *
 * Caps, rather than guards: a process with nobody attached for
 * `UNATTENDED_MS` is killed, as is one whose unacknowledged output passes
 * `BACKLOG_BYTES`; the keeper exits once it has kept nothing for `EMPTY_MS`.
 */

/** Kept equal to `KEEPER_VERSION` in `client.ts`. */
const VERSION = 1;
const UNATTENDED_MS = 30 * 60_000;
const BACKLOG_BYTES = 64 * 1024 * 1024;
const EMPTY_MS = 60_000;
const STDERR_KEPT = 20;
const KILL_GRACE_MS = 5_000;

interface Line {
  seq: number;
  line: string;
}

interface Kept {
  id: string;
  /** What helm calls it. */
  name: string;
  meta: unknown;
  child: Deno.ChildProcess;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  /** Lines not acknowledged, oldest first. */
  backlog: Line[];
  backlogBytes: number;
  /** Lines acknowledged but held for the next attach, by seq. */
  held: Map<number, Line>;
  seq: number;
  acked: number;
  stderr: string[];
  exited: { code: number } | null;
  /** helm asked for its end: once it has ended, nothing is left to read. */
  killed: boolean;
  /** The attached connection's send, if one is attached. */
  send: ((frame: Record<string, unknown>) => void) | null;
  detachedAt: number;
}

const encoder = new TextEncoder();
const kept = new Map<string, Kept>();
let connections = 0;
let emptySince = Date.now();
let nextId = 0;
/** What every connection must present first. */
let key = "";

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

function kill(process: Kept): void {
  if (process.exited) return;
  try {
    process.child.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      if (!process.exited) process.child.kill("SIGKILL");
    } catch {
      // Gone meanwhile.
    }
  }, KILL_GRACE_MS);
  process.child.status.finally(() => clearTimeout(timer));
}

function spawn(request: Record<string, unknown>): Record<string, unknown> {
  const { executable, args, cwd, env, meta } = request;
  const name = request.name;
  if (
    typeof name !== "string" || typeof executable !== "string" ||
    !Array.isArray(args) || typeof cwd !== "string" ||
    typeof env !== "object" || env === null
  ) return { error: "spawn needs name, executable, args, cwd and env." };
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(executable, {
      args: args.map(String),
      cwd,
      env: env as Record<string, string>,
      clearEnv: true,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const process: Kept = {
    id: `k${Date.now().toString(36)}-${++nextId}`,
    name,
    meta: meta ?? null,
    child,
    writer: child.stdin.getWriter(),
    backlog: [],
    backlogBytes: 0,
    held: new Map(),
    seq: 0,
    acked: 0,
    stderr: [],
    exited: null,
    killed: false,
    send: null,
    detachedAt: Date.now(),
  };
  kept.set(process.id, process);
  (async () => {
    for await (const line of lines(child.stderr)) {
      process.stderr.push(line);
      if (process.stderr.length > STDERR_KEPT) process.stderr.shift();
    }
  })().catch(() => {});
  (async () => {
    for await (const line of lines(child.stdout)) {
      if (!line.trim()) continue;
      const entry = { seq: ++process.seq, line };
      process.backlog.push(entry);
      process.backlogBytes += line.length;
      process.send?.({ seq: entry.seq, line });
      if (process.backlogBytes > BACKLOG_BYTES) {
        process.stderr.push("helm keeper: too much output unread; killed.");
        kill(process);
      }
    }
  })().catch(() => {}).finally(async () => {
    const status = await child.status.catch(() => ({ code: -1 }));
    process.exited = { code: status.code };
    process.send?.({ exit: status.code, stderr: process.stderr });
    if (process.killed && !process.send) kept.delete(process.id);
    // Nobody to tell: kept until the next attach reads what is left, or
    // until it has been unattended too long.
  });
  return { id: process.id, pid: child.pid };
}

function describe(process: Kept): Record<string, unknown> {
  return {
    id: process.id,
    name: process.name,
    pid: process.child.pid,
    meta: process.meta,
    seq: process.seq,
    acked: process.acked,
    attached: process.send !== null,
    exited: process.exited?.code ?? null,
  };
}

function attach(
  process: Kept,
  send: (frame: Record<string, unknown>) => void,
): void {
  // A second attach replaces the first: the old helm is gone.
  process.send = send;
  for (
    const entry of [...process.held.values()].sort((a, b) => a.seq - b.seq)
  ) {
    send({ seq: entry.seq, line: entry.line, held: true });
  }
  for (const entry of process.backlog) {
    send({ seq: entry.seq, line: entry.line });
  }
  // What follows came after this attach.
  send({ caughtUp: true });
  if (process.exited) {
    send({ exit: process.exited.code, stderr: process.stderr });
  }
}

function onAttached(process: Kept, message: Record<string, unknown>): void {
  if (typeof message.write === "string") {
    process.writer.write(encoder.encode(`${message.write}\n`)).catch(() =>
      kill(process)
    );
  } else if (typeof message.ack === "number") {
    const upTo = message.ack;
    process.acked = Math.max(process.acked, upTo);
    while (process.backlog.length > 0 && process.backlog[0].seq <= upTo) {
      process.backlogBytes -= process.backlog.shift()!.line.length;
    }
  } else if (typeof message.hold === "number") {
    const entry = process.backlog.find(({ seq }) => seq === message.hold);
    if (entry) process.held.set(entry.seq, entry);
  } else if (typeof message.release === "number") {
    process.held.delete(message.release);
  } else if (message.kill === true) {
    process.killed = true;
    kill(process);
  } else if (message.forget === true && process.exited) {
    // Its end has been read: nothing is left to keep.
    kept.delete(process.id);
  }
}

async function serve(conn: Deno.Conn): Promise<void> {
  connections++;
  const writer = conn.writable.getWriter();
  let open = true;
  const send = (frame: Record<string, unknown>) => {
    if (!open) return;
    writer.write(encoder.encode(`${JSON.stringify(frame)}\n`)).catch(() => {
      open = false;
    });
  };
  let attachedTo: Kept | null = null;
  try {
    for await (const text of lines(conn.readable)) {
      let message: unknown;
      try {
        message = JSON.parse(text);
      } catch {
        continue;
      }
      if (typeof message !== "object" || message === null) continue;
      const request = message as Record<string, unknown>;
      if (attachedTo) {
        onAttached(attachedTo, request);
        continue;
      }
      if (request.key !== key) break;
      if (request.op === "list") {
        send({ processes: [...kept.values()].map(describe) });
        break;
      }
      if (request.op === "spawn") {
        send(spawn(request));
        break;
      }
      if (request.op === "attach") {
        const process = kept.get(String(request.id));
        if (!process) {
          send({ error: "No such process." });
          break;
        }
        attachedTo = process;
        attach(process, send);
        continue;
      }
      send({ error: "Unknown op." });
      break;
    }
  } catch {
    // The other end went away.
  } finally {
    open = false;
    connections--;
    if (attachedTo && attachedTo.send === send) {
      attachedTo.send = null;
      attachedTo.detachedAt = Date.now();
      // Its end was told to the one attached: nothing is left to keep.
      if (attachedTo.exited) kept.delete(attachedTo.id);
    }
    try {
      await writer.close();
    } catch {
      // Already closed.
    }
  }
}

function sweep(): void {
  const now = Date.now();
  for (const process of kept.values()) {
    if (process.send) continue;
    if (process.exited) {
      // Read to its end by nobody for too long.
      if (now - process.detachedAt > UNATTENDED_MS) kept.delete(process.id);
      continue;
    }
    if (now - process.detachedAt > UNATTENDED_MS) kill(process);
  }
  if (kept.size > 0 || connections > 0) emptySince = now;
  else if (now - emptySince > EMPTY_MS) Deno.exit(0);
}

if (import.meta.main) {
  const dir = Deno.args[0];
  if (!dir) {
    console.error("usage: keeper.ts <data directory>");
    Deno.exit(2);
  }
  key = Deno.readTextFileSync(`${dir}/keeper-v${VERSION}.key`).trim();
  if (key.length < 32) {
    console.error("helm keeper: no key.");
    Deno.exit(2);
  }
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const portFile = `${dir}/keeper-v${VERSION}.port`;
  Deno.writeTextFileSync(`${portFile}.tmp`, String(listener.addr.port));
  Deno.renameSync(`${portFile}.tmp`, portFile);
  setInterval(sweep, 5_000);
  for await (const conn of listener) serve(conn);
}
