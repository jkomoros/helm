/**
 * helm's own tools for sessions of providers that run in another process
 * (Codex, Antigravity), served as an MCP server over a loopback socket.
 *
 * The provider runs `tool-pipe.ts` as a stdio MCP server; the pipe connects
 * here, presents its session's key, and from then on every byte is MCP,
 * spoken by this file for that session's tools alone. The Claude driver hands
 * the same `SessionTool`s over in process instead.
 *
 * The socket listens on 127.0.0.1, on a port the system picks, which helm
 * already has Deno's leave to use (a Unix socket would need a fixed path in
 * the start command). It is not HTTP, has no route to the web half and is
 * not what `tailscale serve` forwards: a connection whose first line is not a
 * live key is closed without a word. A key is 32 random bytes, held in memory only: it is passed to the pipe in its
 * environment, never in argv, and dies when the session's process does. It
 * grants that session's tools and nothing else. It does not stand against an
 * agent running as the same user, which could read another process's
 * environment; neither does `data/local-key` (README, Permissions debt).
 */

import { fileURLToPath } from "node:url";
import type { SessionTool, ToolParameter } from "./driver.ts";
import {
  isRecord,
  object,
  type Schema,
  SchemaError,
  text,
  unknownValue,
} from "../schema.ts";

/** What a provider is told to run as helm's MCP server for one session. */
export interface StdioServer {
  name: string;
  command: string;
  args: string[];
  /** Holds the key: given to the server's environment, never in argv. */
  env: Record<string, string>;
}

/** One session's tools, served while its process lives. */
export interface ToolLease {
  server: StdioServer;
  /** Its key, for a process kept across a restart to be leased again by. */
  key?: string;
  /** Ends it: the key is dead, and an open connection is closed. */
  revoke(): void;
}

/** What a driver needs of the socket. */
export interface ToolServing {
  lease(
    sessionId: string,
    tools: SessionTool[],
    instructions?: string,
    /** A key a process kept across a restart still presents. */
    key?: string,
  ): ToolLease;
}

/** The name the server goes by in the provider. */
export const TOOL_SERVER_NAME = "helm";

const PROTOCOL_VERSION = "2025-06-18";

const PIPE = fileURLToPath(new URL("./tool-pipe.ts", import.meta.url));

interface Entry {
  sessionId: string;
  tools: SessionTool[];
  instructions: string | undefined;
  /** The connection serving it now; one at a time. */
  conn: Deno.Conn | null;
}

export class ToolSocket implements ToolServing {
  #listener: Deno.TcpListener | null = null;
  #keys = new Map<string, Entry>();
  #conns = new Set<Deno.Conn>();
  #log: (message: string) => void;

  constructor(options: { log?: (message: string) => void } = {}) {
    this.#log = options.log ?? ((message) => console.error(message));
  }

  /** The port it listens on, once started. */
  get port(): number | null {
    return this.#listener?.addr.port ?? null;
  }

  /**
   * Listens on `port` if it is free, so that the pipes of processes kept
   * across a restart (`src/keeper/`) find it again, else on any.
   */
  async start(port = 0): Promise<void> {
    // A port just let go of can take a moment to be free again.
    for (let tries = port ? 10 : 0; tries > 0 && !this.#listener; tries--) {
      try {
        this.#listener = Deno.listen({ hostname: "127.0.0.1", port });
      } catch {
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    this.#listener ??= Deno.listen({ hostname: "127.0.0.1", port: 0 });
    this.#accept(this.#listener);
  }

  async stop(): Promise<void> {
    this.#listener?.close();
    this.#listener = null;
    for (const conn of this.#conns) closeQuietly(conn);
    this.#conns.clear();
    this.#keys.clear();
    await Promise.resolve();
  }

  lease(
    sessionId: string,
    tools: SessionTool[],
    instructions?: string,
    given?: string,
  ): ToolLease {
    const port = this.port;
    if (port === null) throw new Error("helm's tool socket is not started.");
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = given ??
      Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const entry: Entry = { sessionId, tools, instructions, conn: null };
    this.#keys.set(key, entry);
    const env: Record<string, string> = {
      HELM_TOOLS_PORT: String(port),
      HELM_TOOLS_KEY: key,
    };
    // Deno finds its cache under HOME; a provider may start the server with
    // only the variables it is given.
    const home = Deno.env.get("HOME");
    if (home) env.HOME = home;
    const denoDir = Deno.env.get("DENO_DIR");
    if (denoDir) env.DENO_DIR = denoDir;
    return {
      key,
      server: {
        name: TOOL_SERVER_NAME,
        command: Deno.execPath(),
        args: [
          "run",
          "--no-config",
          "--no-lock",
          "--no-prompt",
          "--quiet",
          "--allow-env=HELM_TOOLS_PORT,HELM_TOOLS_KEY",
          `--allow-net=127.0.0.1:${port}`,
          PIPE,
        ],
        env,
      },
      revoke: () => {
        if (this.#keys.get(key) !== entry) return;
        this.#keys.delete(key);
        if (entry.conn) closeQuietly(entry.conn);
      },
    };
  }

  async #accept(listener: Deno.TcpListener): Promise<void> {
    try {
      for await (const conn of listener) {
        this.#conns.add(conn);
        this.#serve(conn)
          .catch(() => {})
          .finally(() => {
            this.#conns.delete(conn);
            closeQuietly(conn);
          });
      }
    } catch {
      // The listener was closed.
    }
  }

  async #serve(conn: Deno.Conn): Promise<void> {
    // Before the key, a line longer than one is refused unread.
    const lines = readLines(conn.readable, 256);
    const first = await withTimeout(lines.next(), 10_000);
    const key = first && !first.done ? first.value.trim() : "";
    const entry = this.#keys.get(key);
    if (!entry) return;
    if (entry.conn) {
      // One connection at a time: a second, while the first is open, is
      // something else holding the key.
      this.#log(
        `helm tools: a second connection for session ${entry.sessionId} ` +
          "was refused.",
      );
      return;
    }
    entry.conn = conn;
    const writer = conn.writable.getWriter();
    const send = (message: Record<string, unknown>) =>
      writer.write(
        new TextEncoder().encode(
          JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n",
        ),
      ).catch(() => {});
    const calls = new Map<unknown, AbortController>();
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        let request: RpcMessage;
        try {
          request = rpcMessage.parse(message, "message");
        } catch (error) {
          if (!(error instanceof SchemaError)) throw error;
          // A response to us, or not JSON-RPC: nothing to answer.
          if (isRecord(message) && message.method !== undefined) {
            this.#log(`helm tools: ${entry.sessionId}: ${error.message}`);
            if (message.id !== undefined) {
              send({
                id: message.id,
                error: { code: -32600, message: error.message },
              });
            }
          }
          continue;
        }
        this.#handle(entry, request, send, calls);
      }
    } finally {
      for (const controller of calls.values()) controller.abort();
      if (entry.conn === conn) entry.conn = null;
    }
  }

  #handle(
    entry: Entry,
    message: RpcMessage,
    send: (message: Record<string, unknown>) => Promise<void>,
    calls: Map<unknown, AbortController>,
  ): void {
    const { id, method, params } = message;
    const respond = (result: unknown) => send({ id, result });
    const fail = (code: number, text: string) =>
      send({ id, error: { code, message: text } });
    switch (method) {
      case "initialize":
        respond({
          protocolVersion: typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: TOOL_SERVER_NAME, version: "0.1.0" },
          ...(entry.instructions ? { instructions: entry.instructions } : {}),
        });
        return;
      case "ping":
        respond({});
        return;
      case "tools/list":
        respond({ tools: entry.tools.map(describe) });
        return;
      case "tools/call": {
        const tool = entry.tools.find(({ name }) => name === params.name);
        if (!tool) {
          respond({
            content: [{ type: "text", text: `No tool ${params.name}.` }],
            isError: true,
          });
          return;
        }
        const controller = new AbortController();
        calls.set(id, controller);
        const args = recordOrEmpty.parse(params.arguments, "arguments");
        Promise.resolve()
          .then(() => tool.run(args, controller.signal))
          .then(
            (outcome) => ({
              content: [
                { type: "text", text: outcome.text },
                ...(outcome.images ?? []).map((image) => ({
                  type: "image",
                  data: image.data,
                  mimeType: image.mimeType,
                })),
              ],
              ...(outcome.isError ? { isError: true } : {}),
            }),
            (error) => ({
              content: [{
                type: "text",
                text: error instanceof Error ? error.message : String(error),
              }],
              isError: true,
            }),
          )
          .then((result) => {
            calls.delete(id);
            if (!controller.signal.aborted) respond(result);
          });
        return;
      }
      case "notifications/cancelled":
        calls.get(params.requestId)?.abort();
        calls.delete(params.requestId);
        return;
      default:
        // A notification needs no answer; a request we do not know does.
        if (id !== undefined) fail(-32601, `Unknown method ${method}.`);
    }
  }
}

/** A tool as `tools/list` gives it. */
export function describe(tool: SessionTool): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [name, parameter] of Object.entries(tool.parameters)) {
    properties[name] = schemaOf(parameter);
    if (!parameter.optional) required.push(name);
  }
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    },
    // Antigravity loads a client's MCP tools lazily, behind one generic
    // tool, unless a tool asks to be loaded at once.
    _meta: { "antigravity/alwaysLoad": true },
  };
}

function schemaOf(parameter: ToolParameter): Record<string, unknown> {
  const { description } = parameter;
  switch (parameter.type) {
    case "number":
      return { type: "number", description };
    case "numbers":
      return { type: "array", items: { type: "number" }, description };
    case "strings":
      return { type: "array", items: { type: "string" }, description };
    case "objects":
      return { type: "array", items: { type: "object" }, description };
    case "boolean":
      return { type: "boolean", description };
    default:
      return { type: "string", description };
  }
}

async function* readLines(
  readable: ReadableStream<Uint8Array>,
  firstMax: number,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let first = true;
  for await (const chunk of readable) {
    buffer += decoder.decode(chunk, { stream: true });
    if (first && buffer.length > firstMax && !buffer.includes("\n")) return;
    if (buffer.includes("\n")) first = false;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      yield buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
    }
  }
  if (buffer) yield buffer;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function closeQuietly(conn: Deno.Conn): void {
  try {
    conn.close();
  } catch {
    // Already closed.
  }
}

/** An object as it is, or an empty one for anything else: MCP's leniency. */
const recordOrEmpty: Schema<Record<string, unknown>> = {
  parse: (value) => isRecord(value) ? value : {},
};

/** A JSON-RPC request or notification, as the pipe passes it on. */
interface RpcMessage {
  /** Absent for a notification; echoed back as it came. */
  id?: unknown;
  method: string;
  params: Record<string, unknown>;
}

const rpcMessage = object<RpcMessage>({
  id: unknownValue,
  method: text(1000),
  params: recordOrEmpty,
});
