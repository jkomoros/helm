/**
 * The MCP server a Codex or Antigravity session is given, as a program the
 * provider runs over stdio. It is a pipe, not a server: it connects to helm's
 * loopback socket, sends one line with its session's key, then copies lines
 * both ways. helm speaks MCP itself, at the far end (`tool-socket.ts`), so
 * this file never changes with what helm offers.
 *
 * A process kept across a restart of helm (`src/keeper/`) outlives the socket
 * it was connected to. The pipe then connects again, for a while: helm
 * listens on the same port and knows the key again once it has taken the
 * process up. A tool call that was in flight when the socket went is
 * answered with an error saying so, so that the agent does not wait for ever.
 *
 * It imports nothing, so that it runs with `--no-config` and no network but helm's port.
 */

const port = Number(Deno.env.get("HELM_TOOLS_PORT"));
const key = Deno.env.get("HELM_TOOLS_KEY");
if (!port || !key) {
  console.error("helm tools: HELM_TOOLS_PORT and HELM_TOOLS_KEY are needed.");
  Deno.exit(2);
}

/** How long it tries to reach helm again before it gives up. */
const RECONNECT_MS = 5 * 60_000;

const encoder = new TextEncoder();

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

function idOf(line: string): { id: unknown; request: boolean } | null {
  try {
    const message = JSON.parse(line);
    if (typeof message !== "object" || message === null) return null;
    if (!("id" in message)) return null;
    return { id: message.id, request: typeof message.method === "string" };
  } catch {
    return null;
  }
}

const stdout = Deno.stdout.writable.getWriter();
/** Requests the provider sent that helm has not answered, by id. */
const outstanding = new Map<string, unknown>();
let socket: Deno.TcpConn | null = null;
let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
let connecting: Promise<boolean> | null = null;

async function connect(): Promise<boolean> {
  const until = Date.now() + RECONNECT_MS;
  for (let wait = 100; Date.now() < until; wait = Math.min(wait * 2, 5_000)) {
    try {
      const conn = await Deno.connect({ hostname: "127.0.0.1", port });
      const w = conn.writable.getWriter();
      await w.write(encoder.encode(key + "\n"));
      socket = conn;
      writer = w;
      read(conn);
      return true;
    } catch {
      await new Promise((done) => setTimeout(done, wait));
    }
  }
  return false;
}

function ensure(): Promise<boolean> {
  if (writer) return Promise.resolve(true);
  connecting ??= connect().finally(() => (connecting = null));
  return connecting;
}

async function read(conn: Deno.TcpConn): Promise<void> {
  try {
    for await (const line of lines(conn.readable)) {
      const found = idOf(line);
      if (found && !found.request) outstanding.delete(JSON.stringify(found.id));
      await stdout.write(encoder.encode(line + "\n"));
    }
  } catch {
    // helm went away.
  }
  if (socket !== conn) return;
  socket = null;
  writer = null;
  // What was asked of the helm that went away will not be answered.
  for (const id of outstanding.values()) {
    await stdout.write(encoder.encode(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: "helm restarted while this call ran; try it again.",
        },
      }) + "\n",
    )).catch(() => {});
  }
  outstanding.clear();
  // A helm that has not yet taken this process up closes at once: not too
  // often.
  await new Promise((done) => setTimeout(done, 1_000));
  if (!await ensure()) Deno.exit(1);
}

if (!await ensure()) Deno.exit(1);
for await (const line of lines(Deno.stdin.readable)) {
  const found = idOf(line);
  if (found?.request) outstanding.set(JSON.stringify(found.id), found.id);
  if (!await ensure()) Deno.exit(1);
  await writer!.write(encoder.encode(line + "\n")).catch(() => {});
}
Deno.exit(0);
