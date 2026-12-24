/**
 * The provider boundary. It follows the shape of an agent connector's
 * `AgentDriver` interface, which helm may later share drivers with,
 * extended with the two things a live harness needs and a batch collector does not: a callback for every streamed provider event
 * and a callback that asks the human for permission. The names of both
 * follow the sketch for that connector's own streaming extension
 * (`onEvent`, `onPermissionRequest`, `PermissionRequest`,
 * `PermissionDecision`), so a driver can move between the two. The
 * difference is where they hang: there on one command's options, here on the
 * driver, because a helm session outlives any one command.
 *
 * Left out of v0, and present on that interface: `listSessions`,
 * `readSession` and `setConfigOption`. helm's own event log is its record of a
 * session, so it has no inventory to read back yet.
 */

import type { AgentProcess } from "./load.ts";
import type { KeptInfo } from "../keeper/client.ts";
import type {
  InputOrigin,
  ProfileDescription,
  ReportedResets,
} from "./types.ts";

export interface DriverCapabilities {
  prompt: boolean;
  startSession: boolean;
  cancel: boolean;
  setMode: boolean;
  setModel: boolean;
  /** The provider's permission modes this driver accepts. */
  modes: string[];
  /** Whether the provider can confine a session's commands itself. */
  sandbox: boolean;
  /**
   * Whether `SessionContext.commandCheck` sees each command before it runs
   * (Claude's PreToolUse hook). Without it, helm learns of a command only
   * if the agent asks permission for it.
   */
  commandCheck?: boolean;
  /** Whether a session can be given helm's own tools (`tools`). */
  sessionTools?: boolean;
  /** Whether `prompt()` can reach a running turn. */
  midTurnInput: boolean;
  /**
   * Whether the provider takes a new session's id from the caller (Claude)
   * and does not choose its own (Codex).
   */
  callerSessionId: boolean;
  /**
   * Whether a session resumes as it is in a working directory other than
   * the one it ran in, the provider's own record and all (Codex's
   * `thread/resume` takes a `cwd`). Without it, a session moved to another
   * directory is carried there as to another profile, by `carrySession`.
   */
  resumesElsewhere: boolean;
}

export interface SourceDescriptor {
  id: string;
  driver: "claude-agent-sdk" | "codex-app-server" | "acp" | "fake";
  version?: string;
  capabilities: DriverCapabilities;
}

export interface ToolParameter {
  /**
   * `numbers` is a list of numbers, `strings` a list of strings, `objects` a
   * list of JSON objects.
   */
  type: "string" | "number" | "boolean" | "numbers" | "strings" | "objects";
  description: string;
  optional?: boolean;
}

export interface ToolOutcome {
  text: string;
  /** Pictures for the model to look at, each base64, after the text. */
  images?: { data: string; mimeType: string }[];
  /** The call was refused or failed; `text` says why, for the agent. */
  isError?: boolean;
}

/**
 * A tool helm itself gives a session, described without reference to any
 * provider. The driver exposes it however its provider allows (for Claude, an
 * in-process MCP server), and calls `run` when the agent uses it.
 */
export interface SessionTool {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  /**
   * The provider decides whether each call needs the human's permission, as
   * it does for a command of its own. Left out, the tool runs unasked, which
   * is only for one that does nothing a session's permissions would hold.
   */
  asksPermission?: boolean;
  /** `signal` aborts when the provider gives up on the call. */
  run(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolOutcome>;
}

/** Where and how a session runs; the same for its start and every resume. */
export interface SessionContext {
  cwd: string;
  /**
   * The provider's id for the session, where it is not the host's: one the
   * provider chose and reported (a Codex thread id), or one the host chose
   * for a provider that takes its id from the caller, because the host's own
   * is already used there (a session that was moved). A resume goes by it,
   * and a provider that takes its id from the caller starts under it.
   */
  providerSessionId?: string;
  /** The provider's configuration directory, for a non-default profile. */
  configDir?: string;
  /**
   * On a start: the provider's id of an earlier session, whose transcript
   * `carrySession` brought to this profile, that this one continues. The new
   * session starts with that one's whole conversation.
   */
  continues?: string;
  mode: string;
  /** Left out, the provider chooses, or keeps a resumed session's own. */
  model?: string;
  sandbox: boolean;
  /**
   * Commands in the sandbox still ask, where they would otherwise go ahead
   * for being sandboxed: for a session sandboxed under a confined one, in a
   * mode that asks before commands.
   */
  sandboxAsks?: boolean;
  /** Paths outside `cwd` the sandbox lets commands write to. */
  sandboxWritePaths?: string[];
  title?: string;
  /** Standing instructions, added to the provider's own system prompt. */
  instructions?: string;
  /**
   * A session that only answers: no tools, none of the machine's settings,
   * hooks, skills or MCP servers, and `instructions` as its whole system
   * prompt. For calls helm makes on its own behalf.
   */
  bare?: boolean;
  /**
   * helm's own word on a tool call before it runs, read live on each call:
   * refuse it with a reason the agent reads, or let it run with a note.
   * Null: nothing to say. For quiet mode (docs/quiet.md).
   */
  commandCheck?: (
    tool: string,
    input: unknown,
  ) => { deny: string } | { note: string } | null;
  /** helm's own tools for this session, already bound to it. */
  tools?: SessionTool[];
  /** How to use `tools`, told to the agent along with them. */
  toolInstructions?: string;
  /**
   * Takes away the provider's built-in sub-agents, so that delegation goes
   * through `tools` and every sub-agent is a session helm can see.
   */
  withoutNativeSubagents?: boolean;
}

export interface PromptInput {
  text: string;
  /**
   * Who the text is from. The driver tells the provider, where the provider
   * has a way to be told, so that only `human` input passes for the user's.
   * The host always says; without one the text is taken as the human's, as
   * the log takes an input event with no origin.
   */
  origin?: InputOrigin;
  /**
   * For bus input, the sending session as it stands now: a provider that
   * weighs a peer's message by the sender's permission mode is told it.
   */
  sender?: { title: string; mode: string };
  /**
   * Put it in the agent's context without starting a turn, where the
   * provider can: it is read with whatever comes next. A driver that cannot
   * answers `unsupported`.
   */
  quiet?: boolean;
  /**
   * Images the human attached, by their saved paths. `text` already names
   * every attached file; a driver whose provider takes an image as input
   * of its own (Codex) gives these that way too, and another ignores them.
   */
  images?: string[];
}

/**
 * How a provider addresses one of a session's sub-agents, as its own events
 * reported it.
 */
export interface SubagentAddress {
  /** Claude's task id, which `SendMessage` and `stopTask` take. */
  taskId?: string;
  /** Codex's thread id of the sub-agent. */
  threadId?: string;
}

export interface StartInput extends PromptInput, SessionContext {}

export interface PromptOptions {
  /**
   * The session's context, for a prompt to a session this driver process has
   * no live provider operation for: the driver resumes it from this.
   */
  resume: SessionContext;
}

export interface CommandExecutionResult {
  status: "succeeded" | "failed" | "unsupported";
  /**
   * The id the provider gave the session, from a provider that chooses its
   * own. The host keeps it, to resume by.
   */
  providerSessionId?: string;
  result?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
}

export interface PermissionRequest {
  /** Stable for the life of the request: the provider's tool-use id. */
  id: string;
  /** The id the host knows the session by. */
  nativeSessionId: string;
  /** What wants to run: the tool name. */
  tool: string;
  /** One human sentence, when the provider supplies one. */
  title?: string;
  /** The tool input, provider-shaped. */
  input: Record<string, unknown>;
  /** The sub-agent asking, when it is not the session's main thread. */
  agentId?: string;
  /** The provider's request, verbatim. */
  native: unknown;
}

export interface PermissionDecision {
  outcome: "allow" | "deny";
  /** Shown to the agent on a denial. */
  message?: string;
  /**
   * What the human wrote with a denial, for a provider whose answer cannot
   * carry a message (Codex): the driver passes it on some other way.
   */
  note?: string;
  /**
   * Provider-shaped fields merged into the response. For Claude an allow
   * carries `updatedInput`, the input that runs.
   */
  native?: Record<string, unknown>;
}

/** One subscription limit of an account, in that connector's shape. */
export interface UsageLimit {
  /** `five-hour`, `seven-day`, or the provider's own name for the window. */
  window: string;
  /** Share of the limit used. Null when the provider did not say. */
  usedPercent: number | null;
  /** An ISO 8601 instant. Null when the provider did not say. */
  resetsAt: string | null;
  status?: "allowed" | "warning" | "rejected";
}

export interface UsageReport {
  limits: UsageLimit[];
  /**
   * The account's usage-limit resets. Left out or null when the provider's
   * answer has no word of them.
   */
  resets?: ReportedResets | null;
  /** The provider's payload, verbatim. */
  native: unknown;
}

/** What a driver reports to its host. */
export interface DriverCallbacks {
  /** One provider event, verbatim, in the order the provider emitted it. */
  onEvent(nativeSessionId: string, event: unknown): void;
  /**
   * The provider wants permission for an act. The promise may stay pending
   * for as long as the human takes; nothing times it out. `signal` aborts
   * when the provider withdraws the request.
   */
  onPermissionRequest(
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision>;
  /**
   * The provider operation behind a session ended. With `error`, it ended
   * abnormally. Either way the session can be resumed by the next prompt.
   */
  onSessionClosed(nativeSessionId: string, error?: string): void;
}

export interface AgentDriver {
  readonly source: SourceDescriptor;
  start(callbacks: DriverCallbacks, signal?: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  /**
   * Starts a session the host knows as `nativeSessionId`, and delivers
   * `input.text` as its first prompt. A provider that takes its session id
   * from the caller (Claude) uses this one, or `input.providerSessionId` when
   * given; one that chooses its own (Codex) returns that as
   * `providerSessionId`. Either way the driver keeps
   * addressing the session by `nativeSessionId`. Resolves once the provider
   * operation exists; the turn's outcome arrives as events.
   */
  startSession(
    nativeSessionId: string,
    input: StartInput,
  ): Promise<CommandExecutionResult>;
  /**
   * Delivers a prompt, resuming the session first when nothing live backs it.
   * A prompt sent while a turn is running is queued by the provider. Resolves
   * once delivered, not once answered.
   */
  prompt(
    nativeSessionId: string,
    input: PromptInput,
    options: PromptOptions,
  ): Promise<CommandExecutionResult>;
  /** Interrupts the running turn, if any. */
  cancel(nativeSessionId: string): Promise<CommandExecutionResult>;
  /**
   * Gives one of a session's sub-agents a message directly, where the
   * provider lets a client address a sub-agent. `unsupported` where it does
   * not, or not now (the session's process has ended); the host then asks
   * the session's agent to pass the message on, where it can.
   */
  messageSubagent?(
    nativeSessionId: string,
    address: SubagentAddress,
    text: string,
  ): Promise<CommandExecutionResult>;
  /**
   * Stops one running sub-agent, leaving the session's own turn running.
   * Succeeds with `{ live: false }` when nothing of the session is running,
   * so the sub-agent cannot be either.
   */
  stopSubagent?(
    nativeSessionId: string,
    address: SubagentAddress,
  ): Promise<CommandExecutionResult>;
  setMode(
    nativeSessionId: string,
    mode: string,
  ): Promise<CommandExecutionResult>;
  /**
   * The agent process of each live session, for the load watch to put CPU
   * down to sessions: by pid, or by a token its command line carries as a
   * flag's value.
   */
  agentProcesses?(): AgentProcess[];
  /**
   * Changes the model a live session uses from its next response on. With
   * nothing live, the model in the next prompt's `resume` context applies.
   */
  setModel(
    nativeSessionId: string,
    model: string,
  ): Promise<CommandExecutionResult>;
  /**
   * The models a profile's login may use, and which account it is signed in
   * to, as the provider reports them. Spends no quota.
   */
  describeProfile(configDir: string | undefined): Promise<ProfileDescription>;
  /**
   * The subscription limits of a profile's account, read now. Null when it
   * said nothing. Spends no quota.
   */
  readUsage?(configDir: string | undefined): Promise<UsageReport | null>;
  /**
   * Spends one of the account's usage-limit resets: the one with this id,
   * or the provider's pick for null. `key` names the attempt, the same on a
   * retry. Resolves to the provider's word for what happened: `reset`,
   * `nothingToReset`, `noCredit` or `alreadyRedeemed`. A driver without it
   * cannot spend one: the user does, in the provider's own CLI.
   */
  spendReset?(
    configDir: string | undefined,
    offerId: string | null,
    key: string,
  ): Promise<string>;
  /**
   * Whether the provider's own events report the limits as a session runs,
   * so they need not be read again after each turn.
   */
  readonly limitsInEvents?: boolean;
  /**
   * A short name for a session, from the prompt it was started with, by a
   * small model on the profile's login. Spends a little quota. Null when the
   * model gave nothing usable. A driver without it leaves naming to another.
   */
  nameSession?(
    prompt: string,
    configDir: string | undefined,
  ): Promise<string | null>;
  /**
   * Brings the provider's own transcript of a session, which must not be
   * live, from where it ran to another of the provider's profiles, or to
   * another working directory (`toCwd`, left out the same one), or both:
   * wherever a start that names it as `continues` looks for it. Returns the
   * provider's id of the session brought; null when there is nothing to
   * bring. Nothing where it is taken from is changed. A driver without it
   * cannot carry a transcript, and a session moved is started from helm's
   * record.
   */
  carrySession?(
    nativeSessionId: string,
    from: SessionContext,
    toConfigDir: string | undefined,
    toCwd?: string,
  ): Promise<string | null>;
  /**
   * Lets the provider operation behind an idle session end, to free its
   * process. The session stays resumable; `onSessionClosed` follows.
   */
  release(nativeSessionId: string): Promise<void>;
  /** Whether a provider operation is live for the session. */
  isLive(nativeSessionId: string): boolean;
  /**
   * For a driver whose processes helm's keeper runs (docs/keeper.md): those
   * an earlier helm left running, by session; then `adopt` takes one up, and
   * `dropKept` ends one no session is left for.
   */
  kept?(): Promise<Map<string, KeptInfo>>;
  adopt?(
    nativeSessionId: string,
    context: SessionContext,
    info: KeptInfo,
    working: boolean,
  ): CommandExecutionResult;
  dropKept?(info: KeptInfo): void;
}
