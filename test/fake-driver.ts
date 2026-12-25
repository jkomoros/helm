import type { AgentProcess } from "../src/host/load.ts";
import type {
  AgentDriver,
  CommandExecutionResult,
  DriverCallbacks,
  PermissionDecision,
  PromptInput,
  PromptOptions,
  SessionTool,
  SourceDescriptor,
  StartInput,
  SubagentAddress,
} from "../src/host/driver.ts";
import type {
  ModelDescription,
  ProfileAccount,
  ProfileDescription,
  ProviderId,
} from "../src/host/types.ts";

export type FakeCall =
  | { method: "startSession"; id: string; input: StartInput }
  | { method: "prompt"; id: string; input: PromptInput; options: PromptOptions }
  | { method: "cancel"; id: string }
  | {
    method: "messageSubagent";
    id: string;
    address: SubagentAddress;
    text: string;
  }
  | { method: "stopSubagent"; id: string; address: SubagentAddress }
  | { method: "setMode"; id: string; mode: string }
  | { method: "setModel"; id: string; model: string }
  | { method: "release"; id: string };

/**
 * A provider that does only what a test tells it to: it records the calls it
 * receives, and the test plays the provider's side through `emit`, `ask` and
 * `close`. As `codex` it has Codex's modes and no sandbox switch, and, like
 * Codex, names each session it starts with an id of its own.
 */
export class FakeDriver implements AgentDriver {
  readonly source: SourceDescriptor;
  readonly provider: ProviderId;
  calls: FakeCall[] = [];
  live = new Set<string>();
  models: ModelDescription[] = [
    {
      id: "large",
      resolved: "fake-large-1",
      label: "Large 1",
      description: "",
      secondary: false,
      default: true,
    },
    {
      id: "small",
      resolved: "fake-small-1",
      label: "Small 1",
      description: "",
      secondary: false,
      default: false,
    },
  ];
  /** Set by a test to give a profile (by its config dir) models of its own. */
  modelsFor?: (configDir?: string) => ModelDescription[] | undefined;
  account: ProfileAccount | null = {
    email: "me@example.com",
    plan: "max",
    organization: null,
  };
  /** Set by a test to make this provider name sessions. */
  nameSession?: AgentDriver["nameSession"];
  /**
   * Set by a test to make this provider carry transcripts between its
   * profiles. It records what it was asked to carry.
   */
  carrySession?: AgentDriver["carrySession"];
  /** Set by a test to make this provider report limits when asked. */
  readUsage?: AgentDriver["readUsage"];
  /** Set by a test to stand in for a provider that can spend a reset. */
  spendReset?: AgentDriver["spendReset"];
  /** Set by a test to say limits come in this provider's events. */
  limitsInEvents?: boolean;
  /**
   * Set by a test: whether the profile with this configuration directory is
   * signed in (undefined for the default one). Left out, it does not say.
   */
  signedIn?: (configDir: string | undefined) => boolean | null;
  /** When set, the next start or prompt fails with this message. */
  failNext: string | null = null;
  /** While set, every start or prompt fails with this message. */
  failing: string | null = null;
  /** helm's own tools, as each session was last handed them. */
  tools = new Map<string, SessionTool[]>();
  /**
   * When set, each start or prompt waits for what it returns before the
   * provider has the message, as a slow provider would.
   */
  gate: (() => Promise<void>) | null = null;
  /**
   * Like Codex, gives a sub-agent a message directly; set only as `codex`.
   * Like Claude, a session's agent alone can, and this is left out.
   */
  messageSubagent?: AgentDriver["messageSubagent"];
  #callbacks: DriverCallbacks | null = null;
  #asks = new Map<string, AbortController[]>();

  constructor(provider: ProviderId = "claude") {
    this.provider = provider;
    if (provider === "codex") {
      this.messageSubagent = (id, address, text) => {
        this.calls.push({ method: "messageSubagent", id, address, text });
        return Promise.resolve(
          this.live.has(id) ? { status: "succeeded" } : {
            status: "unsupported",
            error: {
              code: "not-live",
              message: "Its session's Codex process has ended.",
              retryable: false,
            },
          },
        );
      };
    }
    this.source = {
      id: provider,
      driver: "fake",
      capabilities: {
        prompt: true,
        startSession: true,
        cancel: true,
        setMode: true,
        setModel: true,
        modes: provider === "codex"
          ? ["read-only", "auto"]
          : provider === "antigravity"
          ? ["auto", "accept-edits", "default", "plan"]
          : ["auto", "acceptEdits", "default", "plan"],
        sandbox: provider === "claude",
        commandCheck: provider === "claude",
        sessionTools: provider === "claude",
        midTurnInput: true,
        callerSessionId: provider === "claude",
        resumesElsewhere: provider === "codex",
      },
    };
  }

  start(callbacks: DriverCallbacks): Promise<void> {
    this.#callbacks = callbacks;
    return Promise.resolve();
  }

  stop(): Promise<void> {
    for (const id of [...this.live]) this.close(id);
    return Promise.resolve();
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  #deliver(id: string): CommandExecutionResult {
    if (this.failNext || this.failing) {
      const message = this.failNext ?? this.failing!;
      this.failNext = null;
      return {
        status: "failed",
        error: { code: "fake-failure", message, retryable: false },
      };
    }
    this.live.add(id);
    return { status: "succeeded" };
  }

  async startSession(id: string, input: StartInput) {
    this.calls.push({ method: "startSession", id, input });
    this.tools.set(id, input.tools ?? []);
    await this.gate?.();
    const result = this.#deliver(id);
    if (this.provider !== "claude" && result.status === "succeeded") {
      result.providerSessionId = `thread-${id}`;
    }
    return result;
  }

  async prompt(id: string, input: PromptInput, options: PromptOptions) {
    this.calls.push({ method: "prompt", id, input, options });
    this.tools.set(id, options.resume.tools ?? []);
    // Like Claude, a quiet word does not start a process of its own; Codex
    // has none.
    if (input.quiet && (this.provider !== "claude" || !this.live.has(id))) {
      return {
        status: "unsupported",
        error: { code: "no-quiet-input", message: "", retryable: false },
      } satisfies CommandExecutionResult;
    }
    await this.gate?.();
    return this.#deliver(id);
  }

  stopSubagent(
    id: string,
    address: SubagentAddress,
  ): Promise<CommandExecutionResult> {
    this.calls.push({ method: "stopSubagent", id, address });
    return Promise.resolve({
      status: "succeeded",
      result: { live: this.live.has(id) },
    });
  }

  cancel(id: string): Promise<CommandExecutionResult> {
    this.calls.push({ method: "cancel", id });
    for (const ask of this.#asks.get(id) ?? []) ask.abort();
    this.#asks.delete(id);
    return Promise.resolve({ status: "succeeded" });
  }

  /** What `agentProcesses` gives: set by a test of the load watch. */
  processes: AgentProcess[] = [];

  agentProcesses(): AgentProcess[] {
    return this.processes;
  }

  setMode(id: string, mode: string): Promise<CommandExecutionResult> {
    this.calls.push({ method: "setMode", id, mode });
    return Promise.resolve({ status: "succeeded" });
  }

  setModel(id: string, model: string): Promise<CommandExecutionResult> {
    this.calls.push({ method: "setModel", id, model });
    return Promise.resolve({ status: "succeeded" });
  }

  describeProfile(configDir?: string): Promise<ProfileDescription> {
    const signedIn = this.signedIn?.(configDir);
    return Promise.resolve({
      models: this.modelsFor?.(configDir) ?? this.models,
      account: signedIn === false ? null : this.account,
      ...(signedIn === undefined ? {} : { signedIn }),
    });
  }

  release(id: string): Promise<void> {
    this.calls.push({ method: "release", id });
    this.close(id);
    return Promise.resolve();
  }

  /** The agent in a session calls one of helm's tools. */
  async tool(
    id: string,
    name: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<{ text: string; isError: boolean }> {
    const tool = this.tools.get(id)?.find((tool) => tool.name === name);
    if (!tool) throw new Error(`Session ${id} has no tool ${name}`);
    const outcome = await tool.run(args, signal);
    return { text: outcome.text, isError: outcome.isError === true };
  }

  /** The provider emits one event. */
  emit(id: string, event: unknown): void {
    this.#callbacks!.onEvent(id, event);
  }

  /** The provider asks permission for a tool call. */
  ask(
    id: string,
    toolName: string,
    input: Record<string, unknown>,
    toolUseId = "toolu_1",
    extra: { title?: string; agentId?: string } = {},
  ): Promise<PermissionDecision> {
    const controller = new AbortController();
    this.#asks.set(id, [...(this.#asks.get(id) ?? []), controller]);
    return this.#callbacks!.onPermissionRequest({
      id: toolUseId,
      nativeSessionId: id,
      tool: toolName,
      input,
      ...extra,
      native: { toolName, input },
    }, controller.signal);
  }

  /** The provider operation behind a session ends. */
  close(id: string, error?: string): void {
    this.live.delete(id);
    this.#callbacks!.onSessionClosed(id, error);
  }
}

export const claudeEvents = {
  init: (mode = "auto", model = "fake-large-1") => ({
    type: "system",
    subtype: "init",
    permissionMode: mode,
    model,
    claude_code_version: "9.9.9",
  }),
  delta: (text: string, parent: string | null = null) => ({
    type: "stream_event",
    parent_tool_use_id: parent,
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  }),
  /** Any other streaming event: a block's start or stop, a message's. */
  stream: (event: Record<string, unknown>, parent: string | null = null) => ({
    type: "stream_event",
    parent_tool_use_id: parent,
    event,
  }),
  thinkingDelta: (
    thinking: string,
    index = 0,
    parent: string | null = null,
  ) => ({
    type: "stream_event",
    parent_tool_use_id: parent,
    event: {
      type: "content_block_delta",
      index,
      delta: { type: "thinking_delta", thinking },
    },
  }),
  inputDelta: (json: string, index = 0, parent: string | null = null) => ({
    type: "stream_event",
    parent_tool_use_id: parent,
    event: {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: json },
    },
  }),
  assistant: (text: string, parent: string | null = null) => ({
    type: "assistant",
    parent_tool_use_id: parent,
    message: { role: "assistant", content: [{ type: "text", text }] },
  }),
  toolUse: (
    name: string,
    id: string,
    input: Record<string, unknown>,
    parent: string | null = null,
  ) => ({
    type: "assistant",
    parent_tool_use_id: parent,
    message: {
      role: "assistant",
      content: [{ type: "tool_use", name, id, input }],
    },
  }),
  toolResult: (id: string, content: string, parent: string | null = null) => ({
    type: "user",
    parent_tool_use_id: parent,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content }],
    },
  }),
  /** A command or sub-agent starts, as Claude Code reports it. */
  taskStarted: (
    task: string,
    toolUseId: string,
    description: string,
    options: { background?: boolean; agent?: boolean; parentTask?: string } =
      {},
  ) => ({
    type: "system",
    subtype: "task_started",
    task_id: task,
    tool_use_id: toolUseId,
    description,
    is_backgrounded: options.background ?? false,
    task_type: options.agent ? "local_agent" : "local_bash",
    ...(options.parentTask
      ? { parent_task_id: options.parentTask, owned_by_subagent: true }
      : {}),
  }),
  taskNotification: (task: string, toolUseId: string, status: string) => ({
    type: "system",
    subtype: "task_notification",
    task_id: task,
    tool_use_id: toolUseId,
    status,
    summary: "",
  }),
  backgroundTaskList: (tasks: { id: string; description: string }[]) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: tasks.map(({ id, description }) => ({
      task_id: id,
      task_type: "local_agent",
      description,
    })),
  }),
  result: (text = "done") => ({
    type: "result",
    subtype: "success",
    result: text,
  }),
  /** An assistant message with the usage of the call that made it. */
  call: (
    text: string,
    usage: { input: number; cacheRead: number; cacheWrite: number },
    parent: string | null = null,
    model = "fake-large-1",
  ) => ({
    type: "assistant",
    parent_tool_use_id: parent,
    message: {
      model,
      role: "assistant",
      content: [{ type: "text", text }],
      usage: {
        input_tokens: usage.input,
        cache_read_input_tokens: usage.cacheRead,
        cache_creation_input_tokens: usage.cacheWrite,
        output_tokens: 12,
      },
    },
  }),
  /** A turn's end that reports each model's context window. */
  resultWithWindows: (windows: Record<string, number>) => ({
    type: "result",
    subtype: "success",
    result: "done",
    modelUsage: Object.fromEntries(
      Object.entries(windows).map(([model, contextWindow]) => [
        model,
        { inputTokens: 1, outputTokens: 1, contextWindow },
      ]),
    ),
  }),
  compactBoundary: (preTokens: number, postTokens?: number) => ({
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: {
      trigger: "auto",
      pre_tokens: preTokens,
      ...(postTokens === undefined ? {} : { post_tokens: postTokens }),
    },
  }),
  stateChanged: (state: "running" | "idle") => ({
    type: "system",
    subtype: "session_state_changed",
    state,
  }),
  backgroundTasks: (...descriptions: string[]) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: descriptions.map((description, i) => ({
      task_id: `task-${i}`,
      task_type: "local_bash",
      description,
    })),
  }),
  /**
   * A turn the network cut off: Claude Code's own last words and its error
   * result, once its retries give up.
   */
  networkError: (
    text =
      "API Error: Can't reach the API server — check your internet or DNS " +
      "(ENOTFOUND)",
  ) => [
    {
      type: "assistant",
      error: "unknown",
      message: { role: "assistant", content: [{ type: "text", text }] },
    },
    { type: "result", subtype: "success", is_error: true, result: text },
  ],
  rateLimit: (window: string, utilization: number, resetsAt: number) => ({
    type: "rate_limit_event",
    rate_limit_info: {
      status: "allowed",
      rateLimitType: window,
      utilization,
      resetsAt,
    },
  }),
};

/** ACP's objects, in the shapes `agy acp` 1.5.31 sent on 2026-12-15. */
export const acpEvents = {
  update: (sessionUpdate: string, fields: Record<string, unknown> = {}) => ({
    sessionId: "acp-1",
    update: { sessionUpdate, ...fields },
  }),
  opened: (model = "gemini-fast", mode = "default") => ({
    sessionId: "acp-1",
    models: { currentModelId: model, availableModels: [] },
    modes: { currentModeId: mode, availableModes: [] },
  }),
  initialized: (version = "1.5.31") => ({
    protocolVersion: 1,
    agentInfo: { name: "Antigravity ACP Server", version },
  }),
  chunk: (text: string, messageId = "step-1", thought = false) =>
    acpEvents.update(
      thought ? "agent_thought_chunk" : "agent_message_chunk",
      { messageId, content: { type: "text", text } },
    ),
  command: (
    id: string,
    command: string,
    status = "in_progress",
    output?: { text: string; exit: number },
  ) =>
    acpEvents.update(output ? "tool_call_update" : "tool_call", {
      toolCallId: id,
      name: "run_command",
      kind: "execute",
      title: command,
      status,
      rawInput: { CommandLine: command, WaitMsBeforeAsync: 5000 },
      ...(output
        ? {
          rawOutput: { output: output.text, exit_code: output.exit },
          content: [{
            type: "content",
            content: { type: "text", text: output.text },
          }],
        }
        : {}),
    }),
  usage: (used: number, size = 1048576) =>
    acpEvents.update("usage_update", { used, size }),
  ended: (stopReason = "end_turn") => ({ stopReason, usage: {} }),
  failed: (message: string) => ({ error: { code: -32000, message } }),
  /**
   * The network cut a turn off, as `agy` said it on 2026-12-25: a warning
   * as the agent's own message (as the driver logs it, put together from
   * its one chunk), then an ordinary end_turn.
   */
  networkNotice: (): Record<string, unknown>[] => [
    acpEvents.update("agent_message_chunk", {
      content: {
        type: "text",
        text: "\n⚠ There was a network issue connecting to the server, " +
          "please try again.\n",
      },
      messageId: "step-862",
      _meta: { helm: { assembledFrom: 1 } },
    }),
    { stopReason: "end_turn" },
  ],
  /** A prompt the network cut off: the details say what failed. */
  networkFailed: () => ({
    error: {
      code: -32603,
      message: "Internal error",
      data: { details: "fetch failed: getaddrinfo ENOTFOUND" },
    },
  }),
};

/** Codex app-server notifications, as its driver hands them on. */
export const codexEvents = {
  /** The thread's token usage: the last call's and the model's window. */
  tokenUsage: (thread: string, last: number, window: number | null) => {
    const breakdown = (total: number) => ({
      totalTokens: total,
      inputTokens: total - 100,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 100,
      reasoningOutputTokens: 0,
    });
    return {
      method: "thread/tokenUsage/updated",
      params: {
        threadId: thread,
        turnId: "turn-1",
        tokenUsage: {
          total: breakdown(last * 3),
          last: breakdown(last),
          modelContextWindow: window,
        },
      },
    };
  },
  threadStarted: (
    id: string,
    model = "gpt-fake",
    parent: string | null = null,
  ) => ({
    method: "thread/started",
    params: {
      thread: { id, model, cliVersion: "0.99.0", parentThreadId: parent },
    },
  }),
  turnStarted: (thread: string, turn = "turn-1") => ({
    method: "turn/started",
    params: { threadId: thread, turn: { id: turn, status: "inProgress" } },
  }),
  turnCompleted: (
    thread: string,
    status = "completed",
    error: string | null = null,
  ) => ({
    method: "turn/completed",
    params: {
      threadId: thread,
      turn: {
        id: "turn-1",
        status,
        error: error ? { message: error } : null,
        durationMs: 2815,
      },
    },
  }),
  delta: (thread: string, item: string, delta: string) => ({
    method: "item/agentMessage/delta",
    params: { threadId: thread, turnId: "turn-1", itemId: item, delta },
  }),
  reasoningDelta: (thread: string, item: string, delta: string) => ({
    method: "item/reasoning/summaryTextDelta",
    params: { threadId: thread, turnId: "turn-1", itemId: item, delta },
  }),
  item: (
    thread: string,
    phase: "started" | "completed",
    item: Record<string, unknown>,
  ) => ({
    method: `item/${phase}`,
    params: { threadId: thread, turnId: "turn-1", item },
  }),
  message: (thread: string, id: string, text: string) =>
    codexEvents.item(thread, "completed", {
      type: "agentMessage",
      id,
      text,
      phase: "final_answer",
    }),
  reasoning: (thread: string, id: string, summary: string[]) =>
    codexEvents.item(thread, "completed", {
      type: "reasoning",
      id,
      summary,
      content: [],
    }),
  command: (
    thread: string,
    phase: "started" | "completed",
    id: string,
    command: string,
    output: string | null = null,
    exitCode: number | null = null,
  ) =>
    codexEvents.item(thread, phase, {
      type: "commandExecution",
      id,
      command,
      cwd: "/work",
      status: phase === "started" ? "inProgress" : "completed",
      aggregatedOutput: output,
      exitCode,
      durationMs: phase === "started" ? null : 12,
    }),
  fileChange: (
    thread: string,
    phase: "started" | "completed",
    id: string,
    path: string,
    status = "completed",
  ) =>
    codexEvents.item(thread, phase, {
      type: "fileChange",
      id,
      changes: [{
        path,
        kind: { type: "update", move_path: null },
        diff: "+x",
      }],
      status: phase === "started" ? "inProgress" : status,
    }),
  /** A turn the network cut off, once Codex's own retries give up. */
  networkFailed: (thread: string) => ({
    method: "turn/completed",
    params: {
      threadId: thread,
      turn: {
        id: "turn-1",
        status: "failed",
        error: {
          message: "stream disconnected before completion: error sending " +
            "request for url (https://api.example.com/v1/responses)",
          codexErrorInfo: { responseStreamDisconnected: {} },
        },
        durationMs: 2815,
      },
    },
  }),
  error: (thread: string, message: string, willRetry = false) => ({
    method: "error",
    params: {
      threadId: thread,
      turnId: "turn-1",
      willRetry,
      error: { message },
    },
  }),
  rateLimits: (
    usedPercent: number,
    minutes = 10080,
    resetsAt = 1797887925,
  ) => ({
    method: "account/rateLimits/updated",
    params: {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent, windowDurationMins: minutes, resetsAt },
        secondary: null,
        rateLimitReachedType: null,
      },
    },
  }),
};
