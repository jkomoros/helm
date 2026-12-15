import type {
  AgentDriver,
  CommandExecutionResult,
  DriverCallbacks,
  PermissionDecision,
  PromptInput,
  PromptOptions,
  SourceDescriptor,
  StartInput,
} from "../src/host/driver.ts";
import type { ModelDescription } from "../src/host/types.ts";

export type FakeCall =
  | { method: "startSession"; id: string; input: StartInput }
  | { method: "prompt"; id: string; input: PromptInput; options: PromptOptions }
  | { method: "cancel"; id: string }
  | { method: "setMode"; id: string; mode: string }
  | { method: "setModel"; id: string; model: string }
  | { method: "release"; id: string };

/**
 * A provider that does only what a test tells it to: it records the calls it
 * receives, and the test plays the provider's side through `emit`, `ask` and
 * `close`.
 */
export class FakeDriver implements AgentDriver {
  readonly source: SourceDescriptor = {
    id: "claude",
    driver: "fake",
    capabilities: {
      prompt: true,
      startSession: true,
      cancel: true,
      setMode: true,
      setModel: true,
      modes: ["auto", "acceptEdits", "default", "plan"],
      sandbox: true,
      midTurnInput: true,
    },
  };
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
  /** When set, the next start or prompt fails with this message. */
  failNext: string | null = null;
  #callbacks: DriverCallbacks | null = null;
  #asks = new Map<string, AbortController[]>();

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
    if (this.failNext) {
      const message = this.failNext;
      this.failNext = null;
      return {
        status: "failed",
        error: { code: "fake-failure", message, retryable: false },
      };
    }
    this.live.add(id);
    return { status: "succeeded" };
  }

  startSession(id: string, input: StartInput) {
    this.calls.push({ method: "startSession", id, input });
    return Promise.resolve(this.#deliver(id));
  }

  prompt(id: string, input: PromptInput, options: PromptOptions) {
    this.calls.push({ method: "prompt", id, input, options });
    return Promise.resolve(this.#deliver(id));
  }

  cancel(id: string): Promise<CommandExecutionResult> {
    this.calls.push({ method: "cancel", id });
    for (const ask of this.#asks.get(id) ?? []) ask.abort();
    this.#asks.delete(id);
    return Promise.resolve({ status: "succeeded" });
  }

  setMode(id: string, mode: string): Promise<CommandExecutionResult> {
    this.calls.push({ method: "setMode", id, mode });
    return Promise.resolve({ status: "succeeded" });
  }

  setModel(id: string, model: string): Promise<CommandExecutionResult> {
    this.calls.push({ method: "setModel", id, model });
    return Promise.resolve({ status: "succeeded" });
  }

  listModels(): Promise<ModelDescription[]> {
    return Promise.resolve(this.models);
  }

  release(id: string): Promise<void> {
    this.calls.push({ method: "release", id });
    this.close(id);
    return Promise.resolve();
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
  ): Promise<PermissionDecision> {
    const controller = new AbortController();
    this.#asks.set(id, [...(this.#asks.get(id) ?? []), controller]);
    return this.#callbacks!.onPermissionRequest({
      id: toolUseId,
      nativeSessionId: id,
      tool: toolName,
      input,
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
  assistant: (text: string, parent: string | null = null) => ({
    type: "assistant",
    parent_tool_use_id: parent,
    message: { role: "assistant", content: [{ type: "text", text }] },
  }),
  toolUse: (name: string, id: string, input: Record<string, unknown>) => ({
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      role: "assistant",
      content: [{ type: "tool_use", name, id, input }],
    },
  }),
  toolResult: (id: string, content: string) => ({
    type: "user",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content }],
    },
  }),
  result: (text = "done") => ({
    type: "result",
    subtype: "success",
    result: text,
  }),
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
