/**
 * The records the agent host keeps and the boundary the web server reaches
 * it through. Everything here is plain JSON: the two halves run in one process
 * in v0, and the boundary is kept serializable so the host can move behind a
 * socket and outlive web server restarts.
 */

export type ProviderId = "claude" | "codex";

export const PROVIDER_IDS: readonly ProviderId[] = ["claude", "codex"];

/**
 * `working`: the provider is running a turn. `waiting`: a held act needs the
 * human. `listening`: no turn is running, but a background task the agent
 * started (a command waiting for a reply, a monitor) is, and will wake it.
 * `idle`: nothing is running. `error`: the provider process ended abnormally;
 * the next prompt resumes the session.
 */
export type SessionStatus =
  | "working"
  | "waiting"
  | "listening"
  | "idle"
  | "error";

/**
 * `orchestrator`: the session that works on helm itself and receives feedback.
 * At most one that is not archived is in use; archiving it retires it, and the
 * next feedback starts a fresh one.
 */
export type SessionRole = "orchestrator";

/**
 * `running`: it has not ended. `done` and `failed`: it ended and said how.
 * `stopped`: it was cut off, by an interruption or by its process ending.
 */
export type SubagentState = "running" | "done" | "failed" | "stopped";

/** One sub-agent a session started, as the sidebar lists it. */
export interface SubagentSummary {
  /**
   * The call that started it. Its events carry this as `parentToolUseId`,
   * which is the transcript scope that shows them.
   */
  id: string;
  /** The sub-agent that started it; null when the session itself did. */
  parentId: string | null;
  description: string;
  state: SubagentState;
  /** The sequence number of the event that started it. */
  seq: number;
  /**
   * A human cleared it from the sidebar. It is still in the log and the
   * transcript; only the sidebar leaves it out.
   */
  cleared?: boolean;
}

/**
 * How full a session's context window is, as its provider last reported:
 * the tokens of the newest call its own thread made (a sub-agent's are its
 * own), against the model's window.
 */
export interface ContextUsage {
  /** Null just after a compaction that did not say what it left. */
  tokens: number | null;
  /** The window as the provider reports it; null until it has. */
  window: number | null;
  /** When the provider reported it. */
  updatedAt: string;
}

/** A session as the store keeps it. */
export interface StoredSession {
  /**
   * helm's own id. Claude is told to use it as its session id, until the
   * session is moved; Codex assigns a thread id of its own. helm keeps
   * either beside this one.
   */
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

/**
 * A session as the host reports it: what is stored, and what the host
 * derives from its log.
 */
export interface SessionRecord extends StoredSession {
  /**
   * What the provider is running for it now, in a turn or left running after
   * one: background commands and sub-agents. A session with any is still at
   * work even when its status is `idle`.
   */
  running: string[];
  /** Its sub-agents, oldest first, the newest when there are many. */
  subagents: SubagentSummary[];
  /** Null until its agent has made a call it reported usage for. */
  context: ContextUsage | null;
}

/** The kind of the event that records a session's move. */
export const MOVED_KIND = "helm.moved";

/** Where a session runs, or ran before it was moved. */
export interface SessionPlace {
  provider: ProviderId;
  profile: string;
  /** The login the profile was signed in to then, as far as helm knew. */
  account: ProfileAccount | null;
  mode: string;
  model: string | null;
  /**
   * The id the provider knows the session by there, by which its own record
   * of it can be found again. Null where it had not said, and for a Claude
   * session never moved, which goes by helm's id.
   */
  providerSessionId: string | null;
}

/** The `native` of a `helm.moved` event. */
export interface MovedEvent {
  from: SessionPlace;
  to: SessionPlace;
  issuedBy: string;
  /** Whether a turn was running, and was cut off by the move. */
  interrupted: boolean;
  /**
   * What the agent in the new place is given to go on. `transcript`: the
   * provider's own transcript of the session, brought to the new profile, so
   * it remembers. `record`: helm's own record of the session, rendered from
   * this log, which it reads.
   */
  carry: "record" | "transcript";
  /**
   * With `transcript`: the provider's id of the session the new one starts
   * as a continuation of.
   */
  continues: string | null;
}

/**
 * The kind of the event that records that a moved session's agent could not
 * take up its transcript. From then on it is started from helm's record.
 */
export const CARRY_FAILED_KIND = "helm.carry_failed";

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
  /** Left out, Claude. */
  provider?: ProviderId;
  /** One of the provider's profiles. Left out, its default. */
  profile?: string;
  mode?: string;
  /** The `id` of a model offered for the profile. Left out, the provider chooses. */
  model?: string;
  sandbox?: boolean;
  title?: string;
  /**
   * The human has agreed to let this provider work in a directory it has not
   * worked in under helm before, knowing the directory's own settings,
   * hooks and MCP servers will load.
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

/**
 * Moves a session to another account: another profile of its provider, or a
 * profile of another provider. It stays the same helm session, with the same
 * log. See `handoff.ts` for what the agent there is given to go on.
 */
export interface MoveCommand extends CommandBase {
  kind: "move";
  sessionId: string;
  /** Left out, the session's own provider. */
  provider?: ProviderId;
  /** One of that provider's profiles. */
  profile: string;
  /**
   * The `id` of a model offered for the profile. Left out, the session's own
   * model where the profile offers it, else the provider's choice.
   */
  model?: string;
  /**
   * As for `start`: the human has agreed to let a provider that has not
   * worked in the session's directory under helm before work there.
   */
  trustDirectory?: boolean;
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

/**
 * Clears finished sub-agents from the sidebar, or with `cleared: false` puts
 * them back. Nothing is removed from the log.
 */
export interface ClearSubagentsCommand extends CommandBase {
  kind: "clear-subagents";
  sessionId: string;
  /** Sub-agent ids, as in `SubagentSummary`. */
  ids: string[];
  cleared: boolean;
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
  | MoveCommand
  | ClearSubagentsCommand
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

/** The login a profile is signed in to, as its provider reports it. */
export interface ProfileAccount {
  email: string | null;
  /** The subscription, for example `max` or `pro`. */
  plan: string | null;
  organization: string | null;
}

/** What a profile's provider says about it. */
export interface ProfileDescription {
  models: ModelDescription[];
  /** Null when the provider would not say. */
  account: ProfileAccount | null;
}

/** One provider a session can run on, and the choices it offers. */
export interface ProviderDescription {
  id: ProviderId;
  /** How the page names it: `Claude`, `Codex`. */
  label: string;
  version: string | null;
  /** Its configuration directories, each its own login. */
  profiles: string[];
  defaultProfile: string;
  modes: ModeDescription[];
  defaultMode: string;
  /**
   * Whether helm's per-session sandbox switch applies. Codex's sandbox comes
   * with its permission mode instead.
   */
  sandbox: boolean;
  /**
   * Whether a session moved between this provider's profiles keeps the
   * provider's own transcript, and so its memory.
   */
  carriesTranscript: boolean;
}

export interface HostDescription {
  /** In the order the page offers them; the first is the default. */
  providers: ProviderDescription[];
  /** The models each profile's login may use, once its provider has said. */
  models: Record<string, ModelDescription[]>;
  /** The login each profile is signed in to, once its provider has said. */
  accounts: Record<string, ProfileAccount>;
  defaultSandbox: boolean;
  /** Directories offered for a new session, most recently used first. */
  recentDirectories: string[];
}

export type HostNotification =
  | { type: "session"; session: SessionRecord }
  | { type: "event"; event: EventRecord }
  | { type: "held"; sessionId: string; held: HeldAct[] }
  | { type: "limits"; limits: ProfileLimit[] }
  | { type: "models"; profile: string; models: ModelDescription[] }
  | { type: "account"; profile: string; account: ProfileAccount };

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
