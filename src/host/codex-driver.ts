/**
 * Drives Codex through `codex app-server`: the JSON-RPC-over-stdio interface
 * Codex's own IDE extension uses, served by the installed, unmodified Codex
 * CLI on the login already on this machine.
 *
 * helm never reads a credential file, never sets an API key and never talks
 * to the OpenAI API itself: the only thing it tells the binary about identity
 * is which Codex home (profile) to use.
 *
 * One app-server process backs each active session, so releasing an idle
 * session frees exactly its process, and a session's approval requests can
 * only ever come from its own process. Codex chooses its own thread id; the
 * driver hands it back to the host as `providerSessionId` and resumes by it.
 */

import { dirname } from "node:path";
import { tmpdir } from "node:os";
import type {
  AgentDriver,
  CommandExecutionResult,
  DriverCallbacks,
  PermissionDecision,
  PermissionRequest,
  PromptInput,
  PromptOptions,
  SessionContext,
  SourceDescriptor,
  StartInput,
  SubagentAddress,
} from "./driver.ts";
import type {
  ModelDescription,
  ProfileAccount,
  ProfileDescription,
} from "./types.ts";

/** A JSON-RPC message as app-server writes it: no `jsonrpc` member. */
export type RpcMessage = Record<string, unknown>;

/** One running app-server, narrowed so a test can stand in for it. */
export interface AppServerProcess {
  /** Writes one message as one line of stdin. */
  send(message: RpcMessage): void;
  /** Every message it writes to stdout, in order; ends when it exits. */
  messages: AsyncIterable<RpcMessage>;
  /** Its last lines of stderr, for an error message. */
  stderr(): string[];
  kill(): void;
}

export type SpawnAppServer = (options: {
  executable: string;
  cwd: string;
  env: Record<string, string>;
}) => AppServerProcess;

export interface CodexDriverOptions {
  /** The installed Codex CLI. */
  executable: string;
  /** Whether the full-access mode may be used at all. */
  allowBypassPermissions: boolean;
  /** The environment app-server processes start from. */
  baseEnv?: Record<string, string>;
  spawn?: SpawnAppServer;
  /** What helm calls itself in `initialize`. */
  version?: string;
}

/**
 * helm's Codex modes, which are Codex's own presets: the sandbox commands run
 * in, and when Codex asks before going outside it.
 */
export const CODEX_MODE_SETTINGS: Record<
  string,
  { sandbox: string; approvalPolicy: string }
> = {
  "read-only": { sandbox: "read-only", approvalPolicy: "on-request" },
  auto: { sandbox: "workspace-write", approvalPolicy: "on-request" },
  "full-access": { sandbox: "danger-full-access", approvalPolicy: "never" },
};
export const CODEX_MODES = ["read-only", "auto"];
export const CODEX_FULL_ACCESS = "full-access";

/**
 * Variables that must not leak from helm's own environment into Codex. Any
 * `CODEX_*` belongs to a Codex session helm may itself be running in, or
 * names a home helm did not choose; the API-key variables would let a session
 * run on a key rather than the profile's subscription login. Claude Code's
 * session variables would make a `claude` the agent runs believe it is
 * nested, and `XPC_SERVICE_NAME` is how helm knows launchd restarts it.
 */
const STRIPPED_ENV = [
  /^CODEX_/,
  /^OPENAI_API_KEY$/,
  /^AZURE_OPENAI_API_KEY$/,
  /^CLAUDECODE$/,
  /^CLAUDE_CODE_/,
  /^CLAUDE_PID$/,
  /^CLAUDE_CONFIG_DIR$/,
  /^AI_AGENT$/,
  /^XPC_SERVICE_NAME$/,
  /^ANTHROPIC_API_KEY$/,
  /^ANTHROPIC_AUTH_TOKEN$/,
];

export function codexEnv(
  base: Record<string, string>,
  configDir: string | undefined,
  executable: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (!STRIPPED_ENV.some((pattern) => pattern.test(name))) env[name] = value;
  }
  if (configDir) env.CODEX_HOME = configDir;
  // The npm-installed CLI is a Node script (`#!/usr/bin/env node`), and under
  // launchd PATH need not hold the Node it was installed with, which nvm
  // keeps beside it.
  env.PATH = [dirname(executable), env.PATH].filter(Boolean).join(":");
  return env;
}

const STDERR_LINES_KEPT = 20;

/** Starts `codex app-server` as a child process. */
export const spawnAppServer: SpawnAppServer = ({ executable, cwd, env }) => {
  const child = new Deno.Command(executable, {
    args: ["app-server"],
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
  return {
    send(message) {
      writer.write(encoder.encode(`${JSON.stringify(message)}\n`)).catch(
        () => {},
      );
    },
    messages: messages(),
    stderr: () => [...stderr],
    kill() {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    },
  };
};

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

class RpcError extends Error {}

/**
 * Requests and responses over one app-server process. Its messages are read
 * by `pump`; notifications and the server's own requests go to the handlers.
 */
class Connection {
  #process: AppServerProcess;
  #next = 0;
  #pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  #ended: Error | null = null;

  constructor(process: AppServerProcess) {
    this.#process = process;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.#ended) return Promise.reject(this.#ended);
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#process.send({ id, method, params });
    });
  }

  notify(method: string): void {
    this.#process.send({ method });
  }

  respond(id: unknown, result: unknown): void {
    this.#process.send({ id, result });
  }

  respondError(id: unknown, message: string): void {
    this.#process.send({ id, error: { code: -32601, message } });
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
          if (!waiter) continue;
          if (isRecord(message.error)) {
            waiter.reject(
              new RpcError(String(message.error.message ?? "request failed")),
            );
          } else {
            waiter.resolve(message.result);
          }
        } else if (hasMethod && "id" in message) {
          onRequest(message);
        } else if (hasMethod) {
          onNotification(message);
        }
      }
    } finally {
      this.#ended = new Error("Codex app-server exited.");
      for (const waiter of this.#pending.values()) waiter.reject(this.#ended);
      this.#pending.clear();
    }
  }
}

interface LiveSession {
  configDir: string | undefined;
  process: AppServerProcess;
  connection: Connection;
  threadId: string | null;
  /** The mode the process was opened in; another needs a new process. */
  mode: string;
  /** The model the next turn asks for, when one was chosen while live. */
  model: string | undefined;
  /** The running turn, which `turn/interrupt` and `turn/steer` name. */
  turnId: string | null;
  /**
   * The sub-agent threads this process has heard of, each to its running
   * turn, or null between turns.
   */
  subagentTurns: Map<string, string | null>;
  /** Items seen started and not yet completed, by id. */
  items: Map<string, Record<string, unknown>>;
  /** Approval requests waiting on the human, by JSON-RPC request id. */
  approvals: Map<string, AbortController>;
  /** Set when helm itself ends the process, so its end is not an error. */
  closing: boolean;
  pump: Promise<void>;
}

function failed(code: string, error: unknown): CommandExecutionResult {
  return {
    status: "failed",
    error: {
      code,
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
    },
  };
}

function textInput(text: string) {
  return [{ type: "text", text, text_elements: [] }];
}

/** What helm shows for an approval request, and how it answers one. */
interface Approval {
  tool: string;
  title?: string;
  input: Record<string, unknown>;
  allow: unknown;
  deny: unknown;
}

/** Request fields that route a request rather than describe the act. */
const ROUTING = new Set([
  "threadId",
  "turnId",
  "itemId",
  "startedAtMs",
  "approvalId",
  "environmentId",
  "conversationId",
  "callId",
]);

function described(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).filter(([key, value]) =>
      !ROUTING.has(key) && value !== null && value !== undefined
    ),
  );
}

/**
 * Turns one of Codex's requests to the human into a held act. Only "allow
 * once" and "deny" are ever answered: never an amendment, a session-wide
 * grant or a policy change, whatever Codex proposes.
 */
export function codexApproval(
  method: string,
  params: Record<string, unknown>,
  items: Map<string, Record<string, unknown>>,
): Approval | null {
  const reason = typeof params.reason === "string" ? params.reason : undefined;
  switch (method) {
    case "item/commandExecution/requestApproval":
      return {
        tool: "Shell",
        title: reason,
        input: described(params),
        allow: { decision: "accept" },
        deny: { decision: "decline" },
      };
    case "item/fileChange/requestApproval": {
      // The request names the item; the changes themselves are on it.
      const item = items.get(String(params.itemId));
      return {
        tool: "Edit",
        title: reason,
        input: {
          changes: Array.isArray(item?.changes) ? item.changes : [],
          ...described(params),
        },
        allow: { decision: "accept" },
        deny: { decision: "decline" },
      };
    }
    case "item/permissions/requestApproval": {
      const requested = isRecord(params.permissions) ? params.permissions : {};
      const granted = Object.fromEntries(
        Object.entries(requested).filter(([, value]) => value !== null),
      );
      return {
        tool: "Permissions",
        title: reason,
        input: described(params),
        allow: { permissions: granted, scope: "turn" },
        deny: { permissions: {}, scope: "turn" },
      };
    }
    case "mcpServer/elicitation/request":
      return {
        tool: `MCP ${String(params.serverName ?? "server")}`,
        title: typeof params.message === "string" ? params.message : undefined,
        input: described(params),
        allow: {
          action: "accept",
          content: params.mode === "url" ? null : {},
          _meta: null,
        },
        deny: { action: "decline", content: null, _meta: null },
      };
    // The protocol's first version, which a v2 thread should not send.
    case "execCommandApproval":
      return {
        tool: "Shell",
        title: reason,
        input: {
          ...described(params),
          command: Array.isArray(params.command)
            ? params.command.join(" ")
            : params.command,
        },
        allow: { decision: "approved" },
        deny: { decision: { denied: { rejection: "The user denied this." } } },
      };
    case "applyPatchApproval":
      return {
        tool: "Edit",
        title: reason,
        input: described(params),
        allow: { decision: "approved" },
        deny: { decision: { denied: { rejection: "The user denied this." } } },
      };
    default:
      return null;
  }
}

/** The part of app-server's `Model` this driver uses. */
interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  hidden: boolean;
  isDefault: boolean;
}

export class CodexDriver implements AgentDriver {
  readonly source: SourceDescriptor;
  #options: CodexDriverOptions;
  #spawn: SpawnAppServer;
  #callbacks: DriverCallbacks | null = null;
  #live = new Map<string, LiveSession>();
  /** Processes opened only to ask a question, never sent a prompt. */
  #probes = new Set<AppServerProcess>();

  constructor(options: CodexDriverOptions) {
    this.#options = options;
    this.#spawn = options.spawn ?? spawnAppServer;
    this.source = {
      id: "codex",
      driver: "codex-app-server",
      capabilities: {
        prompt: true,
        startSession: true,
        cancel: true,
        setMode: true,
        setModel: true,
        modes: options.allowBypassPermissions
          ? [...CODEX_MODES, CODEX_FULL_ACCESS]
          : [...CODEX_MODES],
        // The mode carries the sandbox; there is no separate switch.
        sandbox: false,
        midTurnInput: true,
        callerSessionId: false,
        resumesElsewhere: true,
      },
    };
  }

  start(callbacks: DriverCallbacks): Promise<void> {
    this.#callbacks = callbacks;
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    for (const probe of this.#probes) probe.kill();
    const live = [...this.#live.values()];
    for (const session of live) {
      session.closing = true;
      session.process.kill();
    }
    await Promise.allSettled(live.map((session) => session.pump));
  }

  isLive(id: string): boolean {
    return this.#live.has(id);
  }

  startSession(
    id: string,
    input: StartInput,
  ): Promise<CommandExecutionResult> {
    if (this.#live.has(id)) {
      return Promise.resolve(
        failed("already-started", "The session is already running."),
      );
    }
    return this.#open(id, input, null, input.text);
  }

  async prompt(
    id: string,
    input: PromptInput,
    options: PromptOptions,
  ): Promise<CommandExecutionResult> {
    // Codex has no way to add to a thread without starting a turn.
    if (input.quiet) {
      return {
        status: "unsupported",
        error: {
          code: "no-quiet-input",
          message: "Codex cannot be told something without a turn.",
          retryable: false,
        },
      };
    }
    const context = options.resume;
    let live = this.#live.get(id);
    // A mode is fixed when the thread is loaded, so another one needs the
    // thread loaded again, which waits for the running turn to end.
    if (live && !live.closing && !live.turnId && live.mode !== context.mode) {
      await this.release(id);
      live = undefined;
    }
    if (live && !live.closing) {
      try {
        await this.#send(live, input.text);
        return { status: "succeeded" };
      } catch (error) {
        return failed("prompt-failed", error);
      }
    }
    // The process is ending; resume once it has, so two never share a
    // thread.
    if (live) await live.pump;
    return await this.#open(
      id,
      context,
      context.providerSessionId ?? null,
      input.text,
    );
  }

  /** Adds to the running turn, or starts the next one. */
  async #send(live: LiveSession, text: string): Promise<void> {
    if (live.turnId) {
      try {
        await live.connection.request("turn/steer", {
          threadId: live.threadId,
          input: textInput(text),
          expectedTurnId: live.turnId,
        });
        return;
      } catch (error) {
        // The turn ended between the two; the message starts the next.
        if (!(error instanceof RpcError)) throw error;
      }
    }
    // The turn's id is taken from `turn/started`, which comes in order with
    // `turn/completed`; the response may come after both.
    await live.connection.request("turn/start", {
      threadId: live.threadId,
      input: textInput(text),
      ...(live.model ? { model: live.model } : {}),
    });
  }

  /**
   * A sub-agent's thread is loaded in its session's process, so a message is
   * a turn of its own there: added to the one running, or a new one.
   */
  async messageSubagent(
    id: string,
    address: SubagentAddress,
    text: string,
  ): Promise<CommandExecutionResult> {
    const live = this.#live.get(id);
    const threadId = address.threadId;
    if (!threadId) {
      return failed("no-address", "Codex did not say which thread it is.");
    }
    if (!live || live.closing) {
      return {
        status: "unsupported",
        error: {
          code: "not-live",
          message: "Its session's Codex process has ended, and the " +
            "sub-agent's thread with it. Make it a session to talk to it.",
          retryable: false,
        },
      };
    }
    const turnId = live.subagentTurns.get(threadId) ?? null;
    try {
      if (turnId) {
        try {
          await live.connection.request("turn/steer", {
            threadId,
            input: textInput(text),
            expectedTurnId: turnId,
          });
          return { status: "succeeded", result: { steered: true } };
        } catch (error) {
          // The turn ended between the two; the message starts the next.
          if (!(error instanceof RpcError)) throw error;
        }
      }
      await live.connection.request("turn/start", {
        threadId,
        input: textInput(text),
      });
      return { status: "succeeded", result: { steered: false } };
    } catch (error) {
      return failed("message-failed", error);
    }
  }

  async stopSubagent(
    id: string,
    address: SubagentAddress,
  ): Promise<CommandExecutionResult> {
    const live = this.#live.get(id);
    if (!address.threadId) {
      return failed("no-address", "Codex did not say which thread it is.");
    }
    if (!live) return { status: "succeeded", result: { live: false } };
    const turnId = live.subagentTurns.get(address.threadId);
    if (!turnId) return { status: "succeeded", result: { live: true } };
    try {
      await live.connection.request("turn/interrupt", {
        threadId: address.threadId,
        turnId,
      });
      return { status: "succeeded", result: { live: true } };
    } catch (error) {
      return failed("stop-failed", error);
    }
  }

  async cancel(id: string): Promise<CommandExecutionResult> {
    const live = this.#live.get(id);
    if (!live) return { status: "succeeded", result: { live: false } };
    if (!live.turnId) return { status: "succeeded", result: { live: true } };
    try {
      await live.connection.request("turn/interrupt", {
        threadId: live.threadId,
        turnId: live.turnId,
      });
      return { status: "succeeded", result: { live: true } };
    } catch (error) {
      return failed("interrupt-failed", error);
    }
  }

  setMode(id: string, mode: string): Promise<CommandExecutionResult> {
    if (!this.source.capabilities.modes.includes(mode)) {
      return Promise.resolve(
        failed("mode-not-offered", `Mode ${mode} is not offered.`),
      );
    }
    // The next prompt loads the thread again in the new mode: app-server
    // sets a thread's sandbox and approval policy when it loads it.
    return Promise.resolve({
      status: "succeeded",
      result: { live: this.#live.has(id), appliesFrom: "next-turn" },
    });
  }

  setModel(id: string, model: string): Promise<CommandExecutionResult> {
    const live = this.#live.get(id);
    if (live && !live.closing) live.model = model;
    // With nothing live, the resume context's model applies.
    return Promise.resolve({
      status: "succeeded",
      result: { live: Boolean(live), appliesFrom: "next-turn" },
    });
  }

  async describeProfile(
    configDir: string | undefined,
  ): Promise<ProfileDescription> {
    const live = [...this.#live.values()].find((session) =>
      session.configDir === configDir && !session.closing
    );
    if (live) return await this.#describe(live.connection);
    const process = this.#spawn({
      executable: this.#options.executable,
      cwd: tmpdir(),
      env: this.#env(configDir),
    });
    this.#probes.add(process);
    const connection = new Connection(process);
    const pump = connection.pump(
      () => {},
      (request) =>
        connection.respondError(
          request.id,
          "helm is only describing the profile.",
        ),
    );
    try {
      await this.#initialize(connection);
      return await this.#describe(connection);
    } finally {
      this.#probes.delete(process);
      process.kill();
      await pump.catch(() => {});
    }
  }

  async #describe(connection: Connection): Promise<ProfileDescription> {
    const [models, account] = await Promise.all([
      this.#models(connection),
      // Models without an account are still worth having.
      this.#account(connection).catch(() => null),
    ]);
    return { models, account };
  }

  /**
   * The login app-server reports. Never asks it to refresh a token, so this
   * only reads what Codex already holds.
   */
  async #account(connection: Connection): Promise<ProfileAccount | null> {
    const read = await connection.request("account/read", {});
    const account = isRecord(read) && isRecord(read.account)
      ? read.account
      : null;
    if (!account) return null;
    const email = typeof account.email === "string" ? account.email : null;
    const plan = typeof account.planType === "string"
      ? account.planType
      : account.type === "apiKey"
      ? "API key"
      : null;
    if (!email && !plan) return null;
    return { email, plan, organization: null };
  }

  /**
   * The models app-server lists for the login. The one
   * marked default is the model a new thread would get: the profile's
   * configured model when it sets one, else Codex's own default.
   */
  async #models(connection: Connection): Promise<ModelDescription[]> {
    const models: CodexModel[] = [];
    let cursor: string | null = null;
    do {
      const page = await connection.request("model/list", {
        includeHidden: true,
        ...(cursor ? { cursor } : {}),
      }) as { data?: CodexModel[]; nextCursor?: string | null };
      models.push(...(page.data ?? []));
      cursor = page.nextCursor ?? null;
    } while (cursor);
    let configured: string | null = null;
    try {
      const read = await connection.request("config/read", {});
      const config = isRecord(read) && isRecord(read.config) ? read.config : {};
      if (typeof config.model === "string") configured = config.model;
    } catch {
      // Codex's own default, then.
    }
    const marked =
      models.find((model) =>
        model.id === configured || model.model === configured
      ) ?? models.find((model) => model.isDefault);
    // A hidden model is one Codex keeps out of its own picker (internal
    // reviewers, retired models); it is offered only when it is the one
    // the profile is configured to use.
    return models.filter((model) => !model.hidden || model === marked).map((
      model,
    ) => ({
      id: model.id,
      resolved: model.model ?? null,
      label: model.displayName || model.id,
      description: model.description ?? "",
      secondary: model.hidden === true,
      default: model === marked,
    }));
  }

  async release(id: string): Promise<void> {
    const live = this.#live.get(id);
    if (!live) return;
    live.closing = true;
    live.process.kill();
    await live.pump;
  }

  #env(configDir: string | undefined): Record<string, string> {
    return codexEnv(
      this.#options.baseEnv ?? Deno.env.toObject(),
      configDir,
      this.#options.executable,
    );
  }

  async #initialize(connection: Connection): Promise<void> {
    await connection.request("initialize", {
      clientInfo: {
        name: "helm",
        title: "helm",
        version: this.#options.version ?? "0.1.0",
      },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    connection.notify("initialized");
  }

  /**
   * Starts an app-server for the session, loads its thread (a new one, or
   * `threadId` resumed), and starts a turn with `text`. Resolves once the
   * turn has begun.
   */
  async #open(
    id: string,
    context: SessionContext,
    threadId: string | null,
    text: string,
  ): Promise<CommandExecutionResult> {
    const callbacks = this.#callbacks;
    if (!callbacks) return failed("not-started", "The driver is not started.");
    const settings = CODEX_MODE_SETTINGS[context.mode];
    if (!settings || !this.source.capabilities.modes.includes(context.mode)) {
      return failed("mode-not-offered", `Mode ${context.mode} is not offered.`);
    }
    let process: AppServerProcess;
    try {
      process = this.#spawn({
        executable: this.#options.executable,
        cwd: context.cwd,
        env: this.#env(context.configDir),
      });
    } catch (error) {
      return failed("spawn-failed", error);
    }
    const connection = new Connection(process);
    const live: LiveSession = {
      configDir: context.configDir,
      process,
      connection,
      threadId,
      mode: context.mode,
      model: undefined,
      turnId: null,
      subagentTurns: new Map(),
      items: new Map(),
      approvals: new Map(),
      closing: false,
      pump: Promise.resolve(),
    };
    this.#live.set(id, live);
    live.pump = this.#pump(id, live, callbacks);
    try {
      await this.#initialize(connection);
      const params = {
        cwd: context.cwd,
        sandbox: settings.sandbox,
        approvalPolicy: settings.approvalPolicy,
        ...(context.model ? { model: context.model } : {}),
        ...(context.instructions
          ? { developerInstructions: context.instructions }
          : {}),
      };
      // helm's own log is the session's history, so a resume asks for none.
      const loaded = await connection.request(
        threadId ? "thread/resume" : "thread/start",
        threadId ? { threadId, ...params, excludeTurns: true } : params,
      );
      const thread = isRecord(loaded) && isRecord(loaded.thread)
        ? loaded.thread
        : {};
      if (typeof thread.id !== "string") {
        throw new Error("Codex did not say which thread it opened.");
      }
      live.threadId = thread.id;
      await this.#send(live, text);
      return {
        status: "succeeded",
        providerSessionId: thread.id,
        result: { resumed: threadId !== null },
      };
    } catch (error) {
      const detail = process.stderr().filter(Boolean).slice(-5).join("\n");
      live.closing = true;
      process.kill();
      await live.pump;
      const message = error instanceof Error ? error.message : String(error);
      return failed(
        threadId ? "resume-failed" : "start-failed",
        detail ? `${message}\n${detail}` : message,
      );
    }
  }

  async #pump(
    id: string,
    live: LiveSession,
    callbacks: DriverCallbacks,
  ): Promise<void> {
    let error: string | undefined;
    try {
      await live.connection.pump(
        (message) => this.#onNotification(id, live, callbacks, message),
        (message) => this.#onRequest(id, live, callbacks, message),
      );
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : String(thrown);
    }
    for (const approval of live.approvals.values()) approval.abort();
    live.approvals.clear();
    if (this.#live.get(id) === live) this.#live.delete(id);
    if (!live.closing) {
      const detail = live.process.stderr().filter(Boolean).slice(-5)
        .join("\n");
      const message = error ?? "Codex app-server exited.";
      error = detail ? `${message}\n${detail}` : message;
    }
    callbacks.onSessionClosed(id, live.closing ? undefined : error);
  }

  #onNotification(
    id: string,
    live: LiveSession,
    callbacks: DriverCallbacks,
    message: RpcMessage,
  ): void {
    const params = isRecord(message.params) ? message.params : {};
    // Only the session's own thread's turns; a sub-agent's thread has its
    // own.
    const own = params.threadId === undefined ||
      params.threadId === live.threadId;
    const turn = isRecord(params.turn) ? params.turn : null;
    const item = isRecord(params.item) ? params.item : null;
    switch (message.method) {
      case "turn/started":
        if (typeof turn?.id !== "string") break;
        if (own) live.turnId = turn.id;
        else live.subagentTurns.set(String(params.threadId), turn.id);
        break;
      case "turn/completed":
        if (own) {
          if (turn?.id === live.turnId) live.turnId = null;
        } else if (
          live.subagentTurns.get(String(params.threadId)) === turn?.id
        ) {
          live.subagentTurns.set(String(params.threadId), null);
        }
        break;
      case "thread/started": {
        // A sub-agent's thread, which this process can address.
        const thread = isRecord(params.thread) ? params.thread : {};
        if (
          typeof thread.id === "string" && thread.id !== live.threadId &&
          !live.subagentTurns.has(thread.id)
        ) live.subagentTurns.set(thread.id, null);
        break;
      }
      case "item/started":
        if (typeof item?.id === "string") live.items.set(item.id, item);
        break;
      case "item/completed":
        if (typeof item?.id === "string") live.items.delete(item.id);
        break;
      case "serverRequest/resolved":
        // Codex settled it itself (the turn was interrupted, say).
        live.approvals.get(String(params.requestId))?.abort();
        break;
    }
    // A failure to record one event must not end the reading: the process
    // would run on unread.
    try {
      callbacks.onEvent(id, message);
    } catch (thrown) {
      console.error("helm: recording a provider event failed", thrown);
    }
  }

  #onRequest(
    id: string,
    live: LiveSession,
    callbacks: DriverCallbacks,
    message: RpcMessage,
  ): void {
    const method = String(message.method);
    const params = isRecord(message.params) ? message.params : {};
    const approval = codexApproval(method, params, live.items);
    if (!approval) {
      // Not a question about an act: nothing for the human to answer.
      live.connection.respondError(
        message.id,
        `helm does not handle ${method}.`,
      );
      return;
    }
    const key = String(message.id);
    const controller = new AbortController();
    live.approvals.set(key, controller);
    const request: PermissionRequest = {
      id: typeof params.itemId === "string"
        ? params.itemId
        : typeof params.callId === "string"
        ? params.callId
        : key,
      nativeSessionId: id,
      tool: approval.tool,
      title: approval.title,
      input: approval.input,
      native: message,
    };
    let decided: Promise<PermissionDecision>;
    try {
      decided = callbacks.onPermissionRequest(request, controller.signal);
    } catch (error) {
      // Unrecorded, it cannot be shown, so it cannot be allowed.
      console.error("helm: recording an approval request failed", error);
      live.approvals.delete(key);
      live.connection.respond(message.id, approval.deny);
      return;
    }
    decided.then(
      (decision: PermissionDecision) => {
        const withdrawn = controller.signal.aborted;
        live.approvals.delete(key);
        // Codex has settled a withdrawn request already.
        if (withdrawn || live.closing) return;
        const allowed = decision.outcome === "allow";
        live.connection.respond(
          message.id,
          allowed ? approval.allow : approval.deny,
        );
        // Codex's answers carry no message, so the human's note on a
        // denial reaches the agent as part of the turn.
        if (!allowed && decision.note) {
          this.#send(
            live,
            `The user denied the ${approval.tool} request and said: ` +
              decision.note,
          ).catch(() => {});
        }
      },
      () => live.approvals.delete(key),
    );
  }
}
