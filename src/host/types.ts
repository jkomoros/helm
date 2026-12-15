/**
 * The records the agent host keeps and the boundary the web server reaches
 * it through. Everything here is plain JSON: the two halves run in one process
 * in v0, and the boundary is kept serializable so the host can move behind a
 * socket and outlive web server restarts.
 */

export type ProviderId = "claude";

/**
 * `working`: the provider is running a turn. `waiting`: a held act needs the
 * human. `idle`: nothing is running. `error`: the provider process ended
 * abnormally; the next prompt resumes the session.
 */
export type SessionStatus = "working" | "waiting" | "idle" | "error";

/**
 * `orchestrator`: the session that works on helm itself and receives feedback.
 * At most one that is not archived is in use; archiving it retires it, and the
 * next feedback starts a fresh one.
 */
export type SessionRole = "orchestrator";

export interface SessionRecord {
  /** Also the provider's native session id: helm chooses it at creation. */
  id: string;
  provider: ProviderId;
  title: string;
  cwd: string;
  /** The primary checkout `cwd` belongs to; sessions are grouped by it. */
  repoRoot: string;
  profile: string;
  mode: string;
  /**
   * The model last chosen here or reported by the provider, whichever is
   * newer. Null until either has happened.
   */
  model: string | null;
  sandbox: boolean;
  status: SessionStatus;
  statusDetail: string | null;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  /** Sequence number of the session's newest event; 0 before the first. */
  lastSeq: number;
  /** Held acts still waiting for an answer. */
  heldCount: number;
  /** Null for an ordinary session. */
  role: SessionRole | null;
}

export type EventSource = "provider" | "helm";

/**
 * One entry of a session's append-only log. `native` is the provider's event
 * exactly as it arrived (or helm's own payload for a `helm.*` kind); the other
 * fields are the small normalized view used for rendering and indexes.
 */
export interface EventRecord {
  sessionId: string;
  /** Monotonically increasing per session, starting at 1, without gaps. */
  seq: number;
  ts: string;
  source: EventSource;
  kind: string;
  role: "user" | "assistant" | "system" | "tool" | "unknown";
  text: string | null;
  toolName: string | null;
  toolUseId: string | null;
  parentToolUseId: string | null;
  native: unknown;
}

export type HeldActStatus =
  | "pending"
  | "allowed"
  | "denied"
  /** The provider withdrew the request (the turn was interrupted or ended). */
  | "cancelled"
  /** helm restarted while it was pending; the provider process is gone. */
  | "orphaned";

/** An act the provider asked permission for, waiting on the human. */
export interface HeldAct {
  id: string;
  sessionId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** SHA-256 over the canonical JSON of `{ toolName, input }`. */
  digest: string;
  toolUseId: string | null;
  /** The sub-agent that made the call, when it was not the main thread. */
  agentId: string | null;
  reason: string | null;
  status: HeldActStatus;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  note: string | null;
}

interface CommandBase {
  /** Chosen by the sender; a repeated id returns the first receipt. */
  id: string;
  /** Who asked: a Tailscale login, or `local` for a loopback request. */
  issuedBy: string;
}

export interface StartCommand extends CommandBase {
  kind: "start";
  cwd: string;
  prompt: string;
  profile?: string;
  mode?: string;
  /** The `id` of a model offered for the profile. Left out, the provider chooses. */
  model?: string;
  sandbox?: boolean;
  title?: string;
  /**
   * The human has agreed to work in a directory helm has not used before,
   * knowing its own Claude settings, hooks and MCP servers will load.
   */
  trustDirectory?: boolean;
}

export interface PromptCommand extends CommandBase {
  kind: "prompt";
  sessionId: string;
  text: string;
}

/** A file sent with a command, whole. */
export interface AttachedFile {
  name: string;
  /** Its content in base64. */
  data: string;
}

/**
 * Something the human said about helm itself. It goes to the orchestrator
 * session, which is started if there is none.
 */
export interface FeedbackCommand extends CommandBase {
  kind: "feedback";
  text: string;
  /** What the page was showing, as the page describes it. */
  page?: string;
  /** Screenshots and the like. With any, `text` may be empty. */
  files?: AttachedFile[];
}

export interface InterruptCommand extends CommandBase {
  kind: "interrupt";
  sessionId: string;
}

export interface RenameCommand extends CommandBase {
  kind: "rename";
  sessionId: string;
  title: string;
}

export interface SetModeCommand extends CommandBase {
  kind: "set-mode";
  sessionId: string;
  mode: string;
}

export interface SetModelCommand extends CommandBase {
  kind: "set-model";
  sessionId: string;
  /** The `id` of a model offered for the session's profile. */
  model: string;
}

export interface ArchiveCommand extends CommandBase {
  kind: "archive";
  sessionId: string;
  archived: boolean;
}

export interface AnswerHeldActCommand extends CommandBase {
  kind: "answer-held-act";
  sessionId: string;
  heldActId: string;
  /** Must equal the held act's digest: the answer is for that exact act. */
  digest: string;
  decision: "allow" | "deny";
  note?: string;
  /** For an `AskUserQuestion` act: the chosen answer per question text. */
  answers?: Record<string, string>;
}

/** Something the human asked for. */
export type Command =
  | StartCommand
  | PromptCommand
  | FeedbackCommand
  | InterruptCommand
  | RenameCommand
  | SetModeCommand
  | SetModelCommand
  | ArchiveCommand
  | AnswerHeldActCommand;

/**
 * `in-flight` is written before the provider is touched, so a restart finds
 * the claim; one found at startup becomes `unknown`, because helm cannot tell
 * whether the provider acted.
 */
export type ReceiptStatus = "in-flight" | "succeeded" | "failed" | "unknown";

/** What happened to a command. */
export interface Receipt {
  commandId: string;
  sessionId: string | null;
  status: ReceiptStatus;
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
  updatedAt: string;
}

/** The newest usage window a profile's provider reported. */
export interface ProfileLimit {
  profile: string;
  /** For example `five_hour` or `seven_day`. */
  window: string;
  status: string;
  /** 0 to 1, when the provider reports it. */
  utilization: number | null;
  /** Seconds since the epoch. */
  resetsAt: number | null;
  updatedAt: string;
}

export interface ModeDescription {
  id: string;
  label: string;
  description: string;
}

export interface ModelDescription {
  /** What the provider is told to select it. */
  id: string;
  /** The full model id `id` stands for, as the provider reports it. */
  resolved: string | null;
  label: string;
  description: string;
  /** The provider lists it apart from its main choices. */
  secondary: boolean;
  /** The one the provider names as its default, which a new session gets. */
  default: boolean;
}

export interface HostDescription {
  providers: { id: ProviderId; version: string | null }[];
  profiles: string[];
  defaultProfile: string;
  modes: ModeDescription[];
  defaultMode: string;
  /** The models each profile's login may use, once its provider has said. */
  models: Record<string, ModelDescription[]>;
  defaultSandbox: boolean;
  /** Directories offered for a new session, most recently used first. */
  recentDirectories: string[];
}

export type HostNotification =
  | { type: "session"; session: SessionRecord }
  | { type: "event"; event: EventRecord }
  | { type: "held"; sessionId: string; held: HeldAct[] }
  | { type: "limits"; limits: ProfileLimit[] }
  | { type: "models"; profile: string; models: ModelDescription[] };

export interface EventPage {
  events: EventRecord[];
  /** Whether events older than the page's first remain. */
  hasMoreBefore: boolean;
}

/** The whole surface the web server may use. */
export interface HostApi {
  describe(): HostDescription;
  listSessions(): SessionRecord[];
  execute(command: Command): Promise<Receipt>;
  /**
   * Everything after `afterSeq`, in order. Streaming deltas a later complete
   * message has replaced are left out; they remain in the log.
   */
  eventsAfter(
    sessionId: string,
    afterSeq: number,
    limit?: number,
  ): EventRecord[];
  /** The newest `limit` events for a client opening a session cold. */
  eventsTail(sessionId: string, limit: number): EventPage;
  /** The `limit` events just before `beforeSeq`, for scrolling back. */
  eventsBefore(sessionId: string, beforeSeq: number, limit: number): EventPage;
  pendingHeldActs(): HeldAct[];
  limits(): ProfileLimit[];
  subscribe(listener: (notification: HostNotification) => void): () => void;
  stop(): Promise<void>;
}
