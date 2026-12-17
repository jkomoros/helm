/**
 * Drives an agent that serves the Agent Client Protocol on stdio, as an ACP
 * client connector does. What is particular to one agent is an
 * `AcpAgent` (`antigravity.ts`).
 *
 * helm never reads a credential file, never sets an API key and never calls
 * `authenticate`: the agent uses the login it already holds, or says that it
 * has none.
 *
 * One process backs each active session, as with Codex. The agent chooses its
 * own session id; the driver hands it back as `providerSessionId` and resumes
 * by it.
 *
 * Two things are the driver's to settle, because ACP leaves them open:
 *
 * - **Messages are put together here.** ACP streams a message in chunks and
 *   never sends it whole, and the log keeps chunks only until the whole
 *   message replaces them (`assembled` in `acp.ts`).
 * - **A prompt sent in mid-turn steers the turn.** The agent then answers the
 *   earlier `session/prompt` at once, with `end_turn`, and goes on working:
 *   only the newest prompt's answer ends the turn, and only that is reported.
 *   An agent that does not take a prompt in mid-turn needs a queue here.
 */

import { tmpdir } from "node:os";
import { acpAct, acpSpeech, acpUpdate, assembled } from "./acp.ts";
import { childEnv } from "./child-env.ts";
import type { AgentProcess } from "./load.ts";
import type {
  AgentDriver,
  CommandExecutionResult,
  DriverCallbacks,
  PermissionDecision,
  PromptInput,
  PromptOptions,
  SessionContext,
  SourceDescriptor,
  StartInput,
  UsageReport,
} from "./driver.ts";
import {
  isRecord,
  RpcConnection,
  type RpcMessage,
  type RpcProcess,
  spawnRpcProcess,
} from "./json-rpc.ts";
import type { ProfileDescription, ProviderId } from "./types.ts";
import type { StdioServer, ToolLease, ToolServing } from "./tool-socket.ts";

/** Runs the agent's CLI once and resolves to its stdout. */
export type RunCli = (args: string[]) => Promise<string>;

/** What the driver has to be told of an agent, because ACP does not say. */
export interface AcpAgent {
  id: ProviderId;
  /** What an error message calls it. */
  name: string;
  /** The arguments that make its CLI serve ACP. */
  args: string[];
  /** The session modes it offers. */
  modes: string[];
  /** Variables its processes must not see, beyond every provider's. */
  strippedEnv: RegExp[];
  /** `_meta` for `session/new` and `session/resume`. */
  sessionMeta(context: SessionContext): Record<string, unknown> | undefined;
  describe(run: RunCli): Promise<ProfileDescription>;
  usage?(run: RunCli): Promise<UsageReport | null>;
}

export type SpawnAgent = (options: {
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}) => RpcProcess;

export interface AcpDriverOptions {
  agent: AcpAgent;
  /** The installed CLI. */
  executable: string;
  /** The environment its processes start from. */
  baseEnv?: Record<string, string>;
  spawn?: SpawnAgent;
  run?: RunCli;
  /** What helm calls itself in `initialize`. */
  version?: string;
  /** Serves helm's own tools to the session, as an MCP server. */
  tools?: ToolServing;
}

/** helm's tool server as ACP's `mcpServers` names a stdio server. */
export function acpToolServer(server: StdioServer): Record<string, unknown> {
  return {
    name: server.name,
    command: server.command,
    args: server.args,
    env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
  };
}

/** A message whose chunks are still arriving. */
interface Draft {
  type: string;
  messageId: string | null;
  text: string;
  chunks: number;
  last: RpcMessage;
}

interface LiveSession {
  process: RpcProcess;
  connection: RpcConnection;
  /** Null until the agent has opened the session. */
  sessionId: string | null;
  /** The newest prompt, by a number of its own, while its turn runs. */
  turn: number | null;
  draft: Draft | null;
  /** Permission requests waiting on the human. */
  asking: Set<{ id: unknown; controller: AbortController }>;
  /** Set when helm itself ends the process, so its end is not an error. */
  closing: boolean;
  pump: Promise<void>;
  /** helm's tools, served to this process while it lives. */
  lease: ToolLease | null;
  /** The names `agy` gives those of them that run unasked. */
  unasked: Set<string>;
}

/** Updates about the session, which can come in the middle of a message. */
const ASIDE = new Set([
  "session_info_update",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
]);

const CANCELLED = { outcome: { outcome: "cancelled" } };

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
 * The agent's one option of a kind, or null: where it offers several ways to
 * allow, it is asking a question, and picking one would answer for the human.
 */
function onlyOption(params: RpcMessage, kind: string): string | null {
  const options = (Array.isArray(params.options) ? params.options : [])
    .filter(isRecord).filter((option) => option.kind === kind);
  return options.length === 1 && typeof options[0].optionId === "string"
    ? options[0].optionId
    : null;
}

export class AcpDriver implements AgentDriver {
  readonly source: SourceDescriptor;
  readUsage?: AgentDriver["readUsage"];
  #options: AcpDriverOptions;
  #agent: AcpAgent;
  #spawn: SpawnAgent;
  #run: RunCli;
  #callbacks: DriverCallbacks | null = null;
  #live = new Map<string, LiveSession>();
  #turns = 0;

  constructor(options: AcpDriverOptions) {
    const { agent } = options;
    this.#options = options;
    this.#agent = agent;
    this.#spawn = options.spawn ?? spawnRpcProcess;
    this.#run = options.run ?? ((args) => this.#runCli(args));
    if (agent.usage) this.readUsage = () => agent.usage!(this.#run);
    this.source = {
      id: agent.id,
      driver: "acp",
      capabilities: {
        prompt: true,
        startSession: true,
        cancel: true,
        setMode: true,
        setModel: true,
        modes: [...agent.modes],
        sandbox: false,
        // `session/new` and `session/resume` take MCP servers, which is how
        // helm's tools reach it (`tool-socket.ts`).
        sessionTools: options.tools !== undefined,
        midTurnInput: true,
        callerSessionId: false,
        // `agy` takes a `cwd` on `session/resume` and goes on in the old one.
        resumesElsewhere: false,
      },
    };
  }

  start(callbacks: DriverCallbacks): Promise<void> {
    this.#callbacks = callbacks;
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    await Promise.allSettled(
      [...this.#live.keys()].map((id) => this.release(id)),
    );
  }

  isLive(id: string): boolean {
    return this.#live.has(id);
  }

  startSession(id: string, input: StartInput): Promise<CommandExecutionResult> {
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
    if (input.quiet) {
      return {
        status: "unsupported",
        error: {
          code: "no-quiet-input",
          message:
            `${this.#agent.name} cannot be told something without a turn.`,
          retryable: false,
        },
      };
    }
    const live = this.#live.get(id);
    if (live?.sessionId && !live.closing) {
      this.#send(id, live, input.text);
      return { status: "succeeded" };
    }
    // The process is ending; resume once it has, so two never share a
    // session.
    if (live) await live.pump;
    const { resume } = options;
    return await this.#open(
      id,
      resume,
      resume.providerSessionId ?? null,
      input.text,
    );
  }

  /** Starts a turn, or steers the running one. Its end arrives as an event. */
  #send(id: string, live: LiveSession, text: string): void {
    const turn = ++this.#turns;
    live.turn = turn;
    live.connection.request("session/prompt", {
      sessionId: live.sessionId,
      prompt: [{ type: "text", text }],
    }, (response) => {
      if (live.turn !== turn) return;
      live.turn = null;
      this.#finishDraft(id, live);
      this.#emit(
        id,
        isRecord(response.result)
          ? response.result
          : { error: response.error ?? {} },
      );
    }).catch(() => {
      // An error is reported above; a process that ended, by its pump.
    });
  }

  cancel(id: string): Promise<CommandExecutionResult> {
    const live = this.#live.get(id);
    if (live?.sessionId && live.turn !== null) {
      live.connection.notify("session/cancel", { sessionId: live.sessionId });
      // ACP has the client answer what the agent was asking.
      this.#withdraw(live);
    }
    return Promise.resolve({
      status: "succeeded",
      result: { live: Boolean(live) },
    });
  }

  agentProcesses(): AgentProcess[] {
    return [...this.#live.entries()].flatMap(([sessionId, live]) =>
      live.process.pid ? [{ sessionId, pid: live.process.pid }] : []
    );
  }

  async setMode(id: string, mode: string): Promise<CommandExecutionResult> {
    if (!this.#agent.modes.includes(mode)) {
      return failed("mode-not-offered", `Mode ${mode} is not offered.`);
    }
    return await this.#set(id, "session/set_mode", { modeId: mode });
  }

  async setModel(id: string, model: string): Promise<CommandExecutionResult> {
    return await this.#set(id, "session/set_model", { modelId: model });
  }

  /** With nothing live, the next prompt's resume context applies. */
  async #set(
    id: string,
    method: string,
    params: Record<string, string>,
  ): Promise<CommandExecutionResult> {
    const live = this.#live.get(id);
    if (!live?.sessionId || live.closing) {
      return { status: "succeeded", result: { live: false } };
    }
    try {
      await live.connection.request(method, {
        sessionId: live.sessionId,
        ...params,
      });
      return { status: "succeeded", result: { live: true } };
    } catch (error) {
      return failed("not-set", error);
    }
  }

  /** The agent has one login, so there is one profile to describe. */
  describeProfile(): Promise<ProfileDescription> {
    return this.#agent.describe(this.#run);
  }

  async release(id: string): Promise<void> {
    const live = this.#live.get(id);
    if (!live) return;
    live.closing = true;
    live.process.kill();
    await live.pump;
  }

  #env(): Record<string, string> {
    return childEnv(
      this.#options.baseEnv ?? Deno.env.toObject(),
      this.#agent.strippedEnv,
    );
  }

  async #runCli(args: string[]): Promise<string> {
    const { success, stdout, stderr } = await new Deno.Command(
      this.#options.executable,
      {
        args,
        cwd: tmpdir(),
        env: this.#env(),
        clearEnv: true,
        stdin: "null",
        signal: AbortSignal.timeout(30_000),
      },
    ).output();
    if (!success) {
      throw new Error(
        `${this.#agent.name} ${args.join(" ")} failed: ` +
          new TextDecoder().decode(stderr).trim().slice(0, 400),
      );
    }
    return new TextDecoder().decode(stdout);
  }

  /**
   * Starts a process for the session, opens it there (a new one, or
   * `resumed`), puts it in its mode and on its model, and sends `text`.
   */
  async #open(
    id: string,
    context: SessionContext,
    resumed: string | null,
    text: string,
  ): Promise<CommandExecutionResult> {
    const callbacks = this.#callbacks;
    if (!callbacks) return failed("not-started", "The driver is not started.");
    if (!this.#agent.modes.includes(context.mode)) {
      return failed("mode-not-offered", `Mode ${context.mode} is not offered.`);
    }
    let process: RpcProcess;
    try {
      process = this.#spawn({
        executable: this.#options.executable,
        args: this.#agent.args,
        cwd: context.cwd,
        env: this.#env(),
      });
    } catch (error) {
      return failed("spawn-failed", error);
    }
    const connection = new RpcConnection(process, this.#agent.name, {
      jsonrpc: "2.0",
    });
    // Made again for each process: the key dies with the last one.
    const lease = context.tools?.length && this.#options.tools
      ? this.#options.tools.lease(id, context.tools, context.toolInstructions)
      : null;
    const live: LiveSession = {
      process,
      connection,
      sessionId: null,
      turn: null,
      draft: null,
      asking: new Set(),
      closing: false,
      pump: Promise.resolve(),
      lease,
      unasked: new Set(
        lease
          ? (context.tools ?? []).filter((tool) => !tool.asksPermission)
            .map((tool) => `mcp_${lease.server.name}_${tool.name}`)
          : [],
      ),
    };
    this.#live.set(id, live);
    live.pump = this.#pump(id, live, callbacks);
    try {
      const initialized = await connection.request("initialize", {
        protocolVersion: 1,
        // The agent reads files and runs commands itself.
        clientCapabilities: {},
        clientInfo: { name: "helm", version: this.#options.version ?? "0.1.0" },
      });
      const meta = this.#agent.sessionMeta(context);
      const opened = await connection.request(
        resumed ? "session/resume" : "session/new",
        {
          ...(resumed ? { sessionId: resumed } : {}),
          cwd: context.cwd,
          mcpServers: lease ? [acpToolServer(lease.server)] : [],
          ...(meta ? { _meta: meta } : {}),
        },
      );
      const sessionId = isRecord(opened) && typeof opened.sessionId === "string"
        ? opened.sessionId
        : resumed;
      if (!sessionId) {
        throw new Error(`${this.#agent.name} did not name its session.`);
      }
      const { modes, models } = isRecord(opened) ? opened : {};
      if (!isRecord(modes) || modes.currentModeId !== context.mode) {
        await connection.request("session/set_mode", {
          sessionId,
          modeId: context.mode,
        });
      }
      if (
        context.model &&
        !(isRecord(models) && models.currentModelId === context.model)
      ) {
        await connection.request("session/set_model", {
          sessionId,
          modelId: context.model,
        });
      }
      live.sessionId = sessionId;
      // Reported only now: an event tells the host the session exists.
      this.#emit(id, initialized);
      this.#emit(id, opened);
      this.#send(id, live, text);
      return {
        status: "succeeded",
        providerSessionId: sessionId,
        result: { resumed: resumed !== null },
      };
    } catch (error) {
      const detail = process.stderr().filter(Boolean).slice(-5).join("\n");
      live.closing = true;
      process.kill();
      await live.pump;
      const message = error instanceof Error ? error.message : String(error);
      return failed(
        resumed ? "resume-failed" : "start-failed",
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
        (message) => this.#onNotification(id, live, message),
        (message) => this.#onRequest(id, live, callbacks, message),
      );
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : String(thrown);
    }
    this.#finishDraft(id, live);
    for (const ask of live.asking) ask.controller.abort();
    live.asking.clear();
    live.lease?.revoke();
    if (this.#live.get(id) === live) this.#live.delete(id);
    if (!live.closing) {
      const detail = live.process.stderr().filter(Boolean).slice(-5)
        .join("\n");
      const message = error ?? `${this.#agent.name} exited.`;
      error = detail ? `${message}\n${detail}` : message;
    }
    callbacks.onSessionClosed(id, live.closing ? undefined : error);
  }

  /**
   * A failure to record one event must not end the reading: the process
   * would run on unread.
   */
  #emit(id: string, event: unknown): void {
    try {
      this.#callbacks?.onEvent(id, event);
    } catch (thrown) {
      console.error("helm: recording a provider event failed", thrown);
    }
  }

  #onNotification(id: string, live: LiveSession, message: RpcMessage): void {
    const native = message.params;
    const update = acpUpdate(native);
    // Before the session is open, what comes is about the agent.
    if (!update || !isRecord(native) || !live.sessionId) return;
    const speech = acpSpeech(native);
    const { draft } = live;
    if (
      draft && !ASIDE.has(String(update.sessionUpdate)) &&
      (!speech?.partial || speech.type !== draft.type ||
        speech.messageId !== draft.messageId)
    ) this.#finishDraft(id, live);
    if (speech?.partial) {
      live.draft ??= {
        type: speech.type,
        messageId: speech.messageId,
        text: "",
        chunks: 0,
        last: native,
      };
      live.draft.text += speech.text;
      live.draft.chunks++;
      live.draft.last = native;
    }
    this.#emit(id, native);
  }

  #finishDraft(id: string, live: LiveSession): void {
    const { draft } = live;
    if (!draft) return;
    live.draft = null;
    this.#emit(id, assembled(draft.last, draft.text, draft.chunks));
  }

  #withdraw(live: LiveSession): void {
    for (const ask of live.asking) {
      live.connection.respond(ask.id, CANCELLED);
      ask.controller.abort();
    }
    live.asking.clear();
  }

  #onRequest(
    id: string,
    live: LiveSession,
    callbacks: DriverCallbacks,
    message: RpcMessage,
  ): void {
    const params = isRecord(message.params) ? message.params : {};
    const call = isRecord(params.toolCall) ? params.toolCall : {};
    const act = acpAct(call);
    if (message.method !== "session/request_permission" || !act) {
      live.connection.respondError(
        message.id,
        `helm does not handle ${String(message.method)}.`,
      );
      return;
    }
    // Only "allow once" and "deny once" are ever answered, whatever else
    // the agent offers.
    const allow = onlyOption(params, "allow_once");
    const deny = onlyOption(params, "reject_once");
    const selected = (optionId: string | null) =>
      optionId === null
        ? CANCELLED
        : { outcome: { outcome: "selected", optionId } };
    if (allow === null) {
      live.connection.respond(message.id, CANCELLED);
      return;
    }
    // helm's own tools run unasked, as they do for Claude, unless one asks
    // the human itself; `agy`'s auto-review would otherwise make every bus
    // call a card. Only helm's own server's calls are answered so.
    if (typeof call.name === "string" && live.unasked.has(call.name)) {
      live.connection.respond(message.id, selected(allow));
      return;
    }
    const ask = { id: message.id, controller: new AbortController() };
    live.asking.add(ask);
    let decided: Promise<PermissionDecision>;
    try {
      decided = callbacks.onPermissionRequest({
        id: act.id,
        nativeSessionId: id,
        tool: act.name,
        title: typeof call.title === "string" ? call.title : undefined,
        input: act.input,
        native: params,
      }, ask.controller.signal);
    } catch (error) {
      // Unrecorded, it cannot be shown, so it cannot be allowed.
      console.error("helm: recording an approval request failed", error);
      live.asking.delete(ask);
      live.connection.respond(message.id, selected(deny));
      return;
    }
    decided.then((decision) => {
      // A withdrawn request is answered already.
      if (!live.asking.delete(ask) || live.closing) return;
      const allowed = decision.outcome === "allow";
      live.connection.respond(message.id, selected(allowed ? allow : deny));
      // ACP's answers carry no message, so the human's note on a denial
      // reaches the agent as part of the turn.
      if (!allowed && decision.note) {
        this.#send(
          id,
          live,
          `The user denied the ${act.name} request and said: ${decision.note}`,
        );
      }
    }, () => live.asking.delete(ask));
  }
}
