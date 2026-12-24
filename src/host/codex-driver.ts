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
import { childEnv } from "./child-env.ts";
import {
  isRecord,
  RpcConnection,
  RpcError,
  type RpcMessage,
  type RpcProcess,
  spawnRpcProcess,
} from "./json-rpc.ts";
import { parseCodexResets } from "./resets.ts";
import type { AgentProcess } from "./load.ts";
import type {
  AgentDriver,
  CommandExecutionResult,
  DriverCallbacks,
  PermissionDecision,
  PermissionRequest,
  PromptInput,
  PromptOptions,
  SessionContext,
  SessionTool,
  SourceDescriptor,
  StartInput,
  SubagentAddress,
  UsageLimit,
  UsageReport,
} from "./driver.ts";
import type {
  ModelDescription,
  ProfileAccount,
  ProfileDescription,
} from "./types.ts";
import type { StdioServer, ToolLease, ToolServing } from "./tool-socket.ts";

export type SpawnAppServer = (options: {
  executable: string;
  cwd: string;
  env: Record<string, string>;
  /** After `app-server`: config overrides and features. */
  args?: string[];
}) => RpcProcess;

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
  /** Serves helm's own tools to the session, as an MCP server. */
  tools?: ToolServing;
}

/**
 * The `-c` overrides that give one app-server helm's tools as an MCP server
 * of its own. Values are TOML; a JSON string or list of strings is one. The
 * key is in app-server's environment, named in `env_vars`, never in argv.
 * A tool that asks permission is left to Codex's prompt; the rest are helm's
 * own and run unasked, as they do for Claude.
 */
export function codexToolArgs(
  server: StdioServer,
  tools: SessionTool[],
): string[] {
  const prefix = `mcp_servers.${server.name}`;
  const set = (key: string, value: unknown) => [
    "-c",
    `${prefix}.${key}=${JSON.stringify(value)}`,
  ];
  return [
    ...set("command", server.command),
    ...set("args", server.args),
    ...set("env_vars", Object.keys(server.env)),
    ...set("startup_timeout_sec", 30),
    // A panel may wait on the human all night.
    ...set("tool_timeout_sec", 24 * 60 * 60),
    ...set("default_tools_approval_mode", "approve"),
    ...tools.filter((tool) => tool.asksPermission).flatMap((tool) =>
      set(`tools.${tool.name}.approval_mode`, "prompt")
    ),
  ];
}

/**
 * helm's Codex modes, which are Codex's own presets: the sandbox commands run
 * in, when Codex asks before going outside it, and who answers it then.
 *
 * In `auto` Codex's own auto-review answers: a sub-agent of Codex's that
 * weighs each escalation (a command leaving the sandbox, the network, a
 * write outside the workspace, an MCP tool that asks) and approves or
 * refuses it, as Claude's classifier does in Claude's auto. In `read-only`
 * the human answers, whatever the profile's own config says.
 */
export const CODEX_MODE_SETTINGS: Record<
  string,
  { sandbox: string; approvalPolicy: string; approvalsReviewer: string }
> = {
  "read-only": {
    sandbox: "read-only",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
  },
  auto: {
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
  },
  "full-access": {
    sandbox: "danger-full-access",
    approvalPolicy: "never",
    approvalsReviewer: "user",
  },
};
export const CODEX_MODES = ["read-only", "auto"];
export const CODEX_FULL_ACCESS = "full-access";

/**
 * Any `CODEX_*` belongs to a Codex session helm may itself be running in, or
 * names a home helm did not choose; the API-key variables would let a session
 * run on a key rather than the profile's subscription login.
 */
const STRIPPED_ENV = [
  /^CODEX_/,
  /^OPENAI_API_KEY$/,
  /^AZURE_OPENAI_API_KEY$/,
];

export function codexEnv(
  base: Record<string, string>,
  configDir: string | undefined,
  executable: string,
): Record<string, string> {
  const env = childEnv(base, STRIPPED_ENV);
  if (configDir) env.CODEX_HOME = configDir;
  // The npm-installed CLI is a Node script (`#!/usr/bin/env node`), and under
  // launchd PATH need not hold the Node it was installed with, which nvm
  // keeps beside it.
  env.PATH = [dirname(executable), env.PATH].filter(Boolean).join(":");
  return env;
}

/** Starts `codex app-server` as a child process. */
const spawnAppServer: SpawnAppServer = (options) =>
  spawnRpcProcess({
    ...options,
    args: ["app-server", ...(options.args ?? [])],
  });

interface LiveSession {
  configDir: string | undefined;
  process: RpcProcess;
  connection: RpcConnection;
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
  /** helm's tools, served to this process while it lives. */
  lease: ToolLease | null;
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

/**
 * A message as Codex takes it: the text, then each image by its path, which
 * Codex reads, and scales down to what its model takes, itself.
 */
export function textInput(text: string, images: string[] = []) {
  return [
    { type: "text", text, text_elements: [] },
    ...images.map((path) => ({ type: "localImage", path })),
  ];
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
  #probes = new Set<RpcProcess>();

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
        sessionTools: options.tools !== undefined,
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
    return this.#open(id, input, null, input.text, input.images);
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
        await this.#send(live, input.text, input.images);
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
      input.images,
    );
  }

  /** Adds to the running turn, or starts the next one. */
  async #send(
    live: LiveSession,
    text: string,
    images: string[] = [],
  ): Promise<void> {
    if (live.turnId) {
      try {
        await live.connection.request("turn/steer", {
          threadId: live.threadId,
          input: textInput(text, images),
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
      input: textInput(text, images),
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

  agentProcesses(): AgentProcess[] {
    return [...this.#live.entries()].flatMap(([sessionId, live]) =>
      live.process.pid ? [{ sessionId, pid: live.process.pid }] : []
    );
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
    return await this.#ask(
      configDir,
      (connection) => this.#describe(connection),
    );
  }

  /** `account/rateLimits/updated` reports the limits as a session runs. */
  readonly limitsInEvents = true;

  /** The account's limits, as app-server reads them for its own status. */
  async readUsage(configDir: string | undefined): Promise<UsageReport | null> {
    return await this.#ask(
      configDir,
      async (connection) =>
        parseCodexUsage(
          await connection.request("account/rateLimits/read", {}),
        ),
    );
  }

  /**
   * Spends a reset credit, as app-server's own client would
   * (`account/rateLimitResetCredit/consume`). The key makes a retry of the
   * same attempt spend nothing more.
   */
  async spendReset(
    configDir: string | undefined,
    offerId: string | null,
    key: string,
  ): Promise<string> {
    return await this.#ask(configDir, async (connection) => {
      const answer = await connection.request(
        "account/rateLimitResetCredit/consume",
        {
          idempotencyKey: key,
          ...(offerId === null ? {} : { creditId: offerId }),
        },
      );
      return isRecord(answer) && typeof answer.outcome === "string"
        ? answer.outcome
        : "unknown";
    });
  }

  /** Asks a live app-server of the profile, or else one started to answer. */
  async #ask<T>(
    configDir: string | undefined,
    question: (connection: RpcConnection) => Promise<T>,
  ): Promise<T> {
    const live = [...this.#live.values()].find((session) =>
      session.configDir === configDir && !session.closing
    );
    if (live) return await question(live.connection);
    const process = this.#spawn({
      executable: this.#options.executable,
      cwd: tmpdir(),
      env: this.#env(configDir),
    });
    this.#probes.add(process);
    const connection = new RpcConnection(process, "Codex app-server");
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
      return await question(connection);
    } finally {
      this.#probes.delete(process);
      process.kill();
      await pump.catch(() => {});
    }
  }

  async #describe(connection: RpcConnection): Promise<ProfileDescription> {
    const [models, read] = await Promise.all([
      this.#models(connection),
      // Models without an account are still worth having.
      connection.request("account/read", {}).catch(() => undefined),
    ]);
    return {
      models,
      account: describeCodexAccount(read),
      signedIn: codexSignedIn(read),
    };
  }

  /**
   * The models app-server lists for the login. The one
   * marked default is the model a new thread would get: the profile's
   * configured model when it sets one, else Codex's own default.
   */
  async #models(connection: RpcConnection): Promise<ModelDescription[]> {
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

  async #initialize(connection: RpcConnection): Promise<void> {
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
    images: string[] = [],
  ): Promise<CommandExecutionResult> {
    const callbacks = this.#callbacks;
    if (!callbacks) return failed("not-started", "The driver is not started.");
    const settings = CODEX_MODE_SETTINGS[context.mode];
    if (!settings || !this.source.capabilities.modes.includes(context.mode)) {
      return failed("mode-not-offered", `Mode ${context.mode} is not offered.`);
    }
    const lease = context.tools?.length && this.#options.tools
      ? this.#options.tools.lease(id, context.tools, context.toolInstructions)
      : null;
    let process: RpcProcess;
    try {
      process = this.#spawn({
        executable: this.#options.executable,
        cwd: context.cwd,
        env: { ...this.#env(context.configDir), ...lease?.server.env },
        args: [
          ...(lease ? codexToolArgs(lease.server, context.tools ?? []) : []),
          // Its own sub-agents off, so delegation goes through helm's.
          ...(context.withoutNativeSubagents
            ? ["--disable", "multi_agent"]
            : []),
        ],
      });
    } catch (error) {
      lease?.revoke();
      return failed("spawn-failed", error);
    }
    const connection = new RpcConnection(process, "Codex app-server");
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
      lease,
    };
    this.#live.set(id, live);
    live.pump = this.#pump(id, live, callbacks);
    try {
      await this.#initialize(connection);
      const params = {
        cwd: context.cwd,
        sandbox: settings.sandbox,
        approvalPolicy: settings.approvalPolicy,
        approvalsReviewer: settings.approvalsReviewer,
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
      await this.#send(live, text, images);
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
    live.lease?.revoke();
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

/**
 * The login `account/read` reports. helm never asks app-server to refresh a
 * token, so this is only what Codex already holds.
 */
export function describeCodexAccount(read: unknown): ProfileAccount | null {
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
 * Whether `account/read` shows a login: false only when it has no account and
 * says one is needed; null when it did not answer.
 */
export function codexSignedIn(read: unknown): boolean | null {
  if (!isRecord(read)) return null;
  if (isRecord(read.account)) return true;
  return read.requiresOpenaiAuth === true ? false : null;
}

/** One window of a Codex rate-limit snapshot, named as Claude's are. */
export interface CodexWindow {
  window: string;
  status: "allowed" | "rejected";
  /** 0 to 100. */
  usedPercent: number;
  /** Seconds since the epoch. */
  resetsAt: number | null;
}

/**
 * The windows of a Codex rate-limit snapshot. Each limit has a primary and a
 * secondary window, known by its length; a limit other than `codex` keeps its
 * id as a prefix.
 */
export function codexWindows(snapshot: unknown): CodexWindow[] {
  if (!isRecord(snapshot)) return [];
  const limit = typeof snapshot.limitId === "string" &&
      snapshot.limitId !== "codex"
    ? `${snapshot.limitId}_`
    : "";
  const status = snapshot.rateLimitReachedType ? "rejected" : "allowed";
  const windows: CodexWindow[] = [];
  for (const key of ["primary", "secondary"]) {
    const data = snapshot[key];
    if (!isRecord(data) || typeof data.usedPercent !== "number") continue;
    const minutes = data.windowDurationMins;
    const window = minutes === 300
      ? "five_hour"
      : minutes === 10080
      ? "seven_day"
      : `${String(minutes ?? key)}_minutes`;
    windows.push({
      window: `${limit}${window}`,
      status,
      usedPercent: data.usedPercent,
      resetsAt: typeof data.resetsAt === "number" ? data.resetsAt : null,
    });
  }
  return windows;
}

/** The limits `account/rateLimits/read` reports, every bucket of them. */
export function parseCodexUsage(native: unknown): UsageReport | null {
  if (!isRecord(native)) return null;
  const byId = isRecord(native.rateLimitsByLimitId)
    ? Object.values(native.rateLimitsByLimitId)
    : [native.rateLimits];
  const limits = byId.flatMap(codexWindows).map((each): UsageLimit => ({
    window: each.window,
    usedPercent: each.usedPercent,
    resetsAt: each.resetsAt === null
      ? null
      : new Date(each.resetsAt * 1000).toISOString(),
    status: each.status,
  }));
  return limits.length > 0
    ? { limits, resets: parseCodexResets(native), native }
    : null;
}
