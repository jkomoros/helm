/**
 * The records the agent host keeps and the boundary the web server reaches
 * it through. Everything here is plain JSON: the two halves run in one process
 * in v0, and the boundary is kept serializable so the host can move behind a
 * socket and outlive web server restarts.
 */

import type { BrowserView } from "../browser/view.ts";
import type { InstanceIdentity } from "../shared/instance.ts";
import type { IndicatorKey } from "../shared/indicator-key.ts";
import type { AllowRule } from "./allow-rules.ts";
import type { ConfigAsk } from "../shared/config-change.ts";
import type { Dream } from "./dreams.ts";
import type { PanelMediaFile } from "./panel-media.ts";
import type { Team, TeamStart } from "./teams.ts";
import type { SpareOffer } from "./spare-offer.ts";
import type { BurnReport } from "./spend-types.ts";
import type { HeldProposal } from "./proposal.ts";
import type { IdleSweepStatus } from "./idle-sweep.ts";
export type { IdleSweepRow, IdleSweepStatus } from "./idle-sweep.ts";
import type { SpareRun } from "./spare-run.ts";
import type {
  ClaimAction,
  ClaimClass,
  ClaimLoad,
  ClaimsSnapshot,
  ClaimsSummary,
  ContextNote,
  Decision,
  LinkType,
} from "./claims/types.ts";

export type ProviderId = "claude" | "codex" | "antigravity";

export const PROVIDER_IDS: readonly ProviderId[] = [
  "claude",
  "codex",
  "antigravity",
];

/** The workspace namespace for helm's own UI and sessions that name none. */
export const DEFAULT_WORKSPACE = "default";

/** Allowed workspace namespace names: lowercase slug, up to 64 characters. */
export const WORKSPACE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The workspace a session belongs to, defaulting to `DEFAULT_WORKSPACE`. */
export function workspaceOf(session: { workspace?: string }): string {
  return session.workspace || DEFAULT_WORKSPACE;
}

/**
 * Per-workspace fairness and concurrency policy (`helm.config.json`'s
 * `workspaces` map). Keeps background swarm workspaces from starving
 * interactive work on the same machine's accounts.
 */
export interface WorkspacePolicy {
  /** Maximum concurrent `working` sessions allowed in this workspace. */
  maxWorking?: number;
  /**
   * Minimum projected/remaining headroom (`0 < value < 1`, e.g. `0.2` for 20%)
   * an account must retain before this workspace starts work on it.
   */
  reserveHeadroom?: number;
}

/** Filter for listing sessions. */
export interface SessionFilter {
  workspace?: string;
}

/** What kind of human attention a `NeedItem` asks for. */
export type NeedKind =
  | "held"
  | "overage"
  | "bus-vet"
  | "pitch"
  | "plan"
  | "approval"
  | "send"
  | "handoff"
  | "model"
  | "config"
  | "action"
  | "deadline"
  | "question"
  | "burn"
  | "ci-failed"
  | "browser";

/** One action a UI or API caller can take to resolve a `NeedItem`. */
export interface NeedAction {
  /** Resolution verb (e.g. "allow", "deny", "approve", "revise", "reply", "done"). */
  id: string;
  label: string;
  primary?: boolean;
}

/**
 * One item waiting on the human, in a suggestion-card-friendly shape
 * (docs/labs-glidepath.md step 2) shared by helm's UI, external UIs, and
 * `/api/v1/needs`.
 */
export interface NeedItem {
  /** Stable identifier within the host (e.g. `held:<id>`, `mark:<sid>:<seq>`). */
  id: string;
  workspace: string;
  sessionId: string;
  sessionTitle: string;
  kind: NeedKind;
  title: string;
  detail?: string;
  createdAt: string;
  actions: NeedAction[];
  /** Ancestor sessions whose relayed ask folded into this pitch or plan. */
  alsoAskedBy?: { sessionId: string; title: string }[];
  /** Structured kind-specific fields for rich renderers and resolution. */
  data?: Record<string, unknown>;
}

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
 * next feedback starts a fresh one. `claims`: one call helm made to an agent
 * for its claims (reading typed messages for steers, wording a line, tending
 * the record). It has no tools, takes no further prompt, and is kept so the
 * human can read how an answer came about.
 */
export type SessionRole = "orchestrator" | "claims";

/**
 * Who an input to a session came from, on `native.origin` of every input
 * event, and of the events helm writes for a message to a sub-agent.
 * `human`: typed by the authenticated user named. `relay`: the
 * user's own words from another session, copied by helm out of its log at
 * a session's request, with whatever that session wrote beside them. `bus`:
 * written by another session, never the human's word. `system`: written by
 * helm itself. `external`: sent by a program outside helm through `/api/v1`
 * with a scoped token, which is named: never the human's word, whoever runs
 * the program. An input event from before this field has none, and was the
 * human's.
 *
 * The host sets this, never the agent that sends. Like an integrity label
 * it only weakens as it travels: words the user typed are `human` where they
 * were typed, `relay` where helm copied them to, and anything retyped,
 * shortened or reworded by an agent is `bus`.
 *
 * Claims read this: only an input whose origin is `human` is queued as a
 * possible steer. A `relay` is the same words again, already read where
 * they were typed (`of`), so it is never a second steer nor a repetition.
 * `bus`, `system` and `external` are never evidence of anything.
 */
export type InputOrigin =
  | { kind: "human"; issuedBy: string }
  | {
    kind: "relay";
    /** The human-typed `helm.prompt` the words are from, however many hops on. */
    of: { sessionId: string; seq: number };
    /** The session that sent this message. */
    from: string;
    messageId: string;
    /** Every session that passed the words on, oldest first; ends in `from`. */
    via?: string[];
  }
  | { kind: "bus"; from: string; messageId: string }
  | { kind: "system"; reason: string }
  | {
    kind: "external";
    /** The id of the token the program presented. */
    token: string;
    /** The token's name, as the user gave it when minting: a label only. */
    name?: string;
  };

/** The `issuedBy` of a command helm issues itself. */
export const HELM_ISSUER = "helm";

/**
 * What opens the `issuedBy` of a command a scoped token sent through
 * `/api/v1`, before the token's id. Such an issuer is an outside program,
 * never the user: the user's own page issues as their login, or `local`.
 */
export const TOKEN_ISSUER_PREFIX = "token:";

/** The id of the token an issuer names; null when it is not a token's. */
export function tokenOfIssuer(issuedBy: unknown): string | null {
  return typeof issuedBy === "string" &&
      issuedBy.startsWith(TOKEN_ISSUER_PREFIX)
    ? issuedBy.slice(TOKEN_ISSUER_PREFIX.length)
    : null;
}

export interface RepoInfo {
  /** The primary checkout the directory belongs to, or the directory. */
  repoRoot: string;
  /** The repository's shared `.git` directory, when it is outside `cwd`. */
  externalGitDir: string | null;
}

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
  /**
   * Whether the human can send it a message: the provider has said how it is
   * addressed (Claude's task id, Codex's thread id).
   */
  messageable: boolean;
  /** The session it was made into, once the human has taken it over. */
  promotedTo: string | null;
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
  /**
   * The group the human chose to list it under in place of `repoRoot`, which
   * changes nothing about where it works. Null for its own.
   */
  groupRoot: string | null;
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
  /** The session that spawned this one over the bus. Null: the human did. */
  parentId: string | null;
  /**
   * Usage credits (Claude's extra usage, Codex's credits). `held`: the
   * provider said the session was spending them, unapproved, so helm stopped
   * it and asks the human. `allowed`: the human let it, for this session on
   * this profile. Null: neither, and the first sign stops it.
   */
  overage: OverageState;
  /**
   * The session's open request to be archived, made with its
   * `request_archive` tool. Null: none open.
   */
  archiveRequest: ArchiveRequest | null;
  /**
   * What the human added to the agent's system prompt when starting it,
   * from a template or typed in: given again at every resume. Null: none.
   */
  instructions: string | null;
  /** Started to make session templates: it has the tools that save them. */
  makesTemplates: boolean;
  /** The template it was started from, if any; it may since be deleted. */
  templateId: string | null;
  /**
   * The user parked it: "not now". It stays in view, dimmed, out of Needs
   * you and the tab's count, with its question and unread state kept. See
   * docs/parking.md.
   */
  parked: boolean;
  /**
   * When a park for a while ends (ISO), at which helm unparks it; null when
   * it is parked until something new, or not parked.
   */
  parkedUntil?: string | null;
  /**
   * The user keeps it private: no session outside it, and outside what it
   * started, can find it, read it or message it, except to answer a message
   * it sent. Left out when it is not. See docs/agent-bus.md.
   */
  private?: boolean;
  /**
   * When the human last looked at it, and when the visit before that one
   * ended: the start of "since you last looked". Null until visited. See
   * docs/intentions.md.
   */
  visitAt?: string | null;
  visitFrom?: string | null;
  /**
   * On a root: it and what it starts stay on one account, until a time
   * (docs/session-groups.md §1). Left out: placed as usual.
   */
  pin?: SessionPin | null;
  /** On a root: at a time, helm wraps it up and holds it (§2). */
  deadline?: SessionDeadline | null;
  /** On a root: the team it is listed and acted on with (§3). */
  teamId?: string | null;
  /**
   * The workspace namespace this session belongs to (`DEFAULT_WORKSPACE` for
   * helm's own UI). Sessions in different workspaces share the machine's
   * account pool while keeping their bus, waits, and listings isolated.
   */
  workspace?: string;
}

/** A family kept on one account (docs/session-groups.md §1). */
export interface SessionPin {
  profile: string;
  /** Milliseconds; null: until the user unpins it. Cleared at this time. */
  until: number | null;
}

/** When a family is wrapped up and held (docs/session-groups.md §2). */
export interface SessionDeadline {
  /** Milliseconds. */
  at: number;
  /** When helm told it to wrap up, `WRAP_MS` before. */
  wrappedAt?: number;
  /** When helm stopped and held it: it fires once. */
  firedAt?: number;
  /**
   * Set: `at` is a reset of the family's account, not a fixed time. helm
   * keeps `at` on `leadMs` before the next reset of `window` on the account
   * the root runs on now, reading it from the usage figures until it comes,
   * so it follows the family to another account and a reset that moves.
   */
  reset?: { window: ResetWindow; leadMs: number };
  /** Told to wrap up this long before `at`; left out, `WRAP_MS`. */
  wrapMs?: number;
  /** Who set it: "user", "agent" (on the user's word) or "helm". */
  setBy?: "user" | "agent" | "helm";
}

/** The windows a session may be held at the reset of. */
export type ResetWindow = "five_hour" | "seven_day";

/**
 * A session's request to be archived, while it is open. `to` is who decides:
 * its parent, which is told with the report of the turn the request was made
 * in, or the user, who is offered a button. It falls to the user when there
 * is no parent to ask, when the parent could not or did not archive it in
 * the turn it was told in, or when it was taken over.
 */
export interface ArchiveRequest {
  /** The agent's one line of why. An agent's words. */
  reason: string;
  at: string;
  to: "parent" | "user";
  /** With `to: "parent"`: the report that carried it, once one did. */
  report?: string;
  /**
   * Why helm's archive gate refused it (`archive-gate.ts`), where every pull
   * request that blocked is merged and only its CI on main is not green: the
   * user is offered to archive it anyway, as they may archive any session.
   * Dropped once the gate passes; always `to: "user"`.
   */
  refused?: string;
}

/** The kind of the events that record a request to be archived, step by step. */
export const ARCHIVE_REQUEST_KIND = "helm.archive.request";

/** The `native` of a `helm.archive.request` event. */
export interface ArchiveRequestEvent {
  /**
   * `requested`: the agent asked. `to-user`: it fell to the user. `withdrawn`:
   * the agent withdrew it (before, a new turn did). `dismissed`: the user said no.
   */
  action: "requested" | "to-user" | "withdrawn" | "dismissed";
  reason?: string;
  to?: ArchiveRequest["to"];
  /** Why it fell to the user, or who dismissed it. */
  why?: string;
  issuedBy?: string;
}

/** The kind of the event that records a session being archived or unarchived. */
export const ARCHIVED_KIND = "helm.archived";

/** The `native` of a `helm.archived` event. */
export interface ArchivedEvent {
  archived: boolean;
  /** The user's login, or `session:<id>` for a parent that archived its child. */
  issuedBy: string;
  /** Whether it answered the session's own request. */
  requested: boolean;
}

/**
 * The kind of the event an agent's `waiting_on_user` call writes: its turn
 * ends blocked on the user doing something outside helm.
 */
export const WAITING_ON_USER_KIND = "helm.waiting-on-user";

/**
 * The kind of the event that records helm finding a session's directory gone,
 * and making it again or not (`heal.ts`).
 */
export const HEALED_KIND = "helm.healed";

/**
 * The kind of the event that records helm removing an archived session's
 * worktree, or keeping it and why (`reap.ts`).
 */
export const REAPED_KIND = "helm.reaped";

/** The `native` of a `helm.waiting-on-user` event. */
export interface WaitingOnUserEvent {
  /** One line: what the user is to do, as the agent put it. */
  action: string;
  /** A message the agent drafted for the user to send (`ask_user_to_send`). */
  send?: SendDraft;
  /** An act the agent waits on the user's go for (`request_approval`). */
  approve?: ApprovalAsk;
  /**
   * The agent took back its standing Approve cards (`park_until` with no
   * conditions): nothing waits on the user. `action` is empty.
   */
  withdrawn?: boolean;
  /**
   * With `withdrawn`: the `id` of the one decision card taken back
   * (`ask_decision` with `withdraw`). The other cards stand.
   */
  withdraws?: string;
  /**
   * Written by a helm whose Approve cards stack (`StandingApproval`): this
   * event leaves the cards asked before it standing. One without it, from
   * before, replaced the card standing then, and is read so still.
   */
  stacks?: boolean;
  /**
   * The id of a dream it waits on the user to accept or drop (a park on
   * `dream-accepted`): its card shows the item with Accept and Drop.
   */
  dream?: string;
  /**
   * The id of the open panel it waits on the user to answer (a park on
   * `panel-sent`): a question whose body is a page.
   */
  panel?: string;
  /**
   * The agent handed helm's browser to the user for a step of theirs
   * (`browser_hand_over`): its card's Take over opens the Browser view and
   * takes it over.
   */
  browser?: BrowserHandOver;
}

/**
 * An Approve card an agent asked for with `request_approval` that still
 * stands: not answered from its card, not taken back, not replaced by the
 * same act asked again. A session may have several, one per act, each
 * answered on its own. `seq` is its `helm.waiting-on-user` event's.
 */
export interface StandingApproval {
  seq: number;
  approve: ApprovalAsk;
}

/**
 * A step in helm's browser an agent hands to the user (`browser_hand_over`):
 * the site the tab is on (scheme and host only) and why, in its words.
 */
export interface BrowserHandOver {
  /** The tab's scheme and host when it was handed over, or null. */
  origin: string | null;
  why: string;
}

/**
 * What helm itself knows of a question a session's last words asked: the
 * message it closed, and, when the agent has asked the same thing before
 * (restated at the end of later reports), how often and since when.
 */
export interface AskedContext {
  /** The message that asked it, its end kept if it is long. */
  text: string;
  seq: number;
  at: string;
  /** How many of its recent messages ended on this same question. */
  times: number;
  /** The first of them, when `times` is more than 1. */
  first?: { seq: number; at: string; text: string };
}

/** One option of a decision (`ApprovalAsk.options`). */
export interface DecisionOption {
  /** A few words: what the button says. */
  label: string;
  /** One line: what choosing it means. */
  means: string;
  /** The one the agent recommends, if any. */
  recommended?: boolean;
}

/**
 * An act an agent stopped short of because it needs the user's go: merge
 * this pull request, deploy, send, delete. The user's Approve is their
 * words "Approved: <act>", given to the agent as their message, and nothing
 * more: it widens no permission.
 */
export interface ApprovalAsk {
  /**
   * One line: the act, as the agent put it ("Merge PR #12 in acme/app").
   * For a decision (`options`), the decision itself, standing alone.
   */
  act: string;
  /** A sentence or two more, if the agent gave them. */
  detail?: string;
  /**
   * A decision among options (`ask_decision`), not a go on one act: the
   * card carries its own brief, so it reads cold. The user's answer is
   * their words "Decided: <act> → <label>". Words from its box are
   * discussion and leave it standing; the agent amends it by asking the
   * same `id` again.
   */
  options?: DecisionOption[];
  /** The agent's name for a decision: asked again, it replaces its card. */
  id?: string;
  /** A decision's why: the problem, and why it is the user's now. */
  why?: string;
  /** A decision's longer body, in markdown, folded behind "more". */
  more?: string;
  /** A link to what it is about: the pull request, the deploy. */
  link?: string;
  /**
   * helm read it from the agent's last words, which said it waits on the
   * user's go, as the agent did not call `request_approval`.
   */
  guessed?: boolean;
  /**
   * Guessed too, but what the words hand the user is a step to do by hand
   * ("copy this brief to your agents"), not a go: `act` is that sentence.
   */
  step?: boolean;
  /**
   * A hand-off the agent proposed (`propose_handoff`): another session
   * should own this task. The user's Hand off sends that session this one's
   * original request, as the user's words, and archives this one.
   */
  handoff?: HandoffAsk;
  /**
   * A model the agent suggested it be switched to (`suggest_model`). The
   * user's Switch changes the session's model, as the header's picker does,
   * and tells it; Keep tells it the user kept the one it is on.
   */
  model?: ModelAsk;
  /**
   * A change to helm.config.json the agent proposed
   * (`propose_config_change`). The user's Apply writes it (backed up into
   * the data directory) and restarts helm to load it; Decline tells the
   * agent no.
   */
  config?: ConfigAsk;
}

/** The model an agent suggested for itself, as helm offered it then. */
export interface ModelAsk {
  /** The id helm selects it by. */
  id: string;
  /** Its label, as the picker shows it. */
  label: string;
  /** The label of the model the session was on when it asked. */
  fromLabel: string;
}

/** The session an agent proposed to hand its task to, as it was then. */
export interface HandoffAsk {
  to: string;
  toTitle: string;
}

/**
 * A short message an agent drafted for the user to send someone outside
 * helm, by `ask_user_to_send`: to point a collaborator at an issue, pull
 * request or doc and ask their view. helm never sends it: the user copies
 * it, sends it themselves, and may pass the answer back.
 */
export interface SendDraft {
  /** Who, as the agent named them: "bob". */
  to: string;
  /** Where, as the agent named it: "chat", "email". */
  via: string;
  /** The draft: a couple of sentences, with the link. */
  message: string;
  /** A link that opens the app or thread to send it in, if the agent had one. */
  link?: string;
}

/**
 * The kind of the event that takes a message the user sent on an agent's
 * behalf off "Waiting on others": they passed its reply back, or said none
 * is needed (`awaiting-reply` command; src/host/awaiting-replies.ts).
 */
export const AWAITING_REPLY_END_KIND = "helm.awaiting-reply-end";

/** The `native` of a `helm.awaiting-reply-end` event. */
export interface AwaitingReplyEnd {
  /** The seq of the draft's `helm.waiting-on-user` event. */
  seq: number;
  why: "replied" | "dismissed";
  issuedBy?: string;
}

/**
 * A message an agent drafted (`ask_user_to_send`) that the user marked Sent,
 * whose reply nobody has passed back yet: a row of "Waiting on others".
 */
export interface AwaitingReply {
  /** The seq of the draft's `helm.waiting-on-user` event: its id. */
  seq: number;
  to: string;
  via: string;
  message: string;
  /** ISO: when the user marked it Sent. */
  sentAt: string;
}

/**
 * What a session's turn ended waiting on the human for, besides a question:
 * something to do outside helm (`waiting_on_user`), a pitch or plan it
 * marked for their decision, or a wait of its own that reached its deadline
 * with nothing it waited on having happened (docs/self-park.md).
 */
export type Awaits =
  | {
    kind: "action";
    action: string;
    send?: SendDraft;
    approve?: ApprovalAsk;
    /** A dream to accept or drop, by id (`WaitingOnUserEvent.dream`). */
    dream?: string;
    /** An open panel to answer, by id (`WaitingOnUserEvent.panel`). */
    panel?: string;
    /** A step in the browser to take over (`WaitingOnUserEvent.browser`). */
    browser?: BrowserHandOver;
  }
  | { kind: "pitch" | "plan"; mark: number }
  | { kind: "deadline"; summary: string; days: number };

/** The kinds of the events of a session's own wait (docs/self-park.md). */
export const WAIT_KIND = "helm.wait";
export const WAIT_CHECK_KIND = "helm.wait-check";
export const WAIT_END_KIND = "helm.wait-end";
/** The origin reason of the prompt that wakes a waiting session. */
export const WAKE_REASON = "wake";

/**
 * One thing a waiting session waits on: any one of a wait's conditions
 * wakes it. A `session` condition keeps the target's newest event at park
 * time, so a turn that ended before does not count.
 */
export type WaitCondition =
  | { kind: "time"; at: string }
  | {
    kind: "session";
    sessionId: string;
    on: "turn-ends" | "archived";
    sinceSeq: number;
  }
  /**
   * `after`: the user's step comes after another of the wait's conditions
   * ("once the release ships, try it"), so it is not theirs until that one
   * is met: no Needs you while the wait is open; the wake asks them then.
   */
  | { kind: "user"; action: string; after?: true }
  /** `root`: a directory CI is read from. Its main: the default branch. */
  | { kind: "ci-green"; repo: string; root: string }
  | {
    kind: "pr";
    repo: string;
    number: number;
    /**
     * `checks-done`: every check on the pull request's head has finished
     * (green or red), or the pull request merged or closed: the wait a
     * background CI watch would otherwise be, kept across a restart.
     */
    state: "merged" | "closed" | "any" | "checks-done";
  }
  /** `branch`: the default branch it lands on, read at park time. */
  | { kind: "landed"; repo: string; ref: string; branch: string }
  /**
   * A branch's work is on `base`, the default branch, by any route: a pull
   * request from it merged (a squash too), or its tip an ancestor of
   * `base`. `tip` is its tip at park time; `since` when it parked, so a
   * pull request merged from the branch before then does not count unless
   * the branch has not moved since.
   */
  | {
    kind: "branch-landed";
    repo: string;
    branch: string;
    base: string;
    tip: string;
    since: string;
  }
  /** Approved as it stands; run in `cwd`. */
  | { kind: "command"; cmd: string; cwd: string }
  /**
   * A deployment target of `selfPark.deployTargets` runs a version that
   * includes `commit`: its configured check says so.
   */
  | { kind: "deployed"; target: string; commit: string }
  /**
   * What a configured `selfPark.refReaders` reader prints for `ref` changes:
   * `digest` is a SHA-384 of its output at park time, read in `cwd` (the
   * session's directory) unless the reader names its own.
   */
  | {
    kind: "ref-changed";
    ref: string;
    reader: string;
    digest: string;
    cwd: string;
  }
  /**
   * A published release of `repo` whose tag matches the glob `tag` (null:
   * any) and is newer than `after`: published after `since` (the `after`
   * release's date, or the park's if no `after` was named), or, where
   * `after` named no release helm could read (`since` null), a higher
   * version than it. Drafts never count; prereleases only if `prerelease`.
   * With `asset`, a glob, only once an asset it matches is fully uploaded:
   * the build is shipped, not just tagged. `target`: the
   * `selfPark.releaseTargets` entry these were read from at park time.
   */
  | {
    kind: "release";
    repo: string;
    tag: string | null;
    asset: string | null;
    after: string | null;
    since: string | null;
    prerelease: boolean;
    target: string | null;
  }
  | { kind: "text"; criteria: string; refs: string[]; everyHours: number }
  /**
   * The page in helm's browser that the session holds has (`present`) or
   * lacks an element matching `selector`, on an address that matches `url`
   * (a substring, or a glob with `*`) if one is given.
   */
  | { kind: "browser"; selector: string; present: boolean; url?: string }
  /**
   * The user does something in helm (`helm-actions.ts`): `subject` is what
   * it is done to, if named; `was`, the state at park time, if not.
   */
  | {
    kind: "helm";
    action:
      | "machine-granted"
      | "session-started"
      | "mode-changed"
      | "model-changed"
      | "dream-accepted"
      | "update-accepted"
      | "update-applied"
      | "quiet-ended"
      | "panel-sent"
      | "browser-returned"
      | "cli-updated";
    subject?: string;
    was?: string;
  };

/** The `native` of a `helm.wait` event: a wait begins. */
export interface WaitEvent {
  id: string;
  conditions: WaitCondition[];
  summary: string;
  /** ISO. */
  deadline: string;
  parkedAt: string;
  /** The repository's root its checks run in, and its directory. */
  cwd: string;
  /**
   * Set when helm itself paused the session because its provider's usage
   * limit cut a turn off (docs/limit-stop.md): its one condition is the time
   * it resumes, and the wake is the carry-on prompt.
   */
  limit?: WaitLimit;
  /**
   * Set when helm paused the session because its provider's CLI was too old
   * for its turn (docs/cli-update.md): its one condition is the binary on
   * disk changing (`cli-updated`), and the wake is the carry-on prompt.
   */
  outdated?: WaitOutdated;
  /**
   * Set when helm paused the session because a lost network connection cut
   * a turn off (docs/network-stop.md): its one condition is the time it
   * resumes, held while the machine has no network, and the wake is the
   * carry-on prompt.
   */
  network?: WaitNetwork;
}

/** A pause for a lost network connection, on its wait. */
export interface WaitNetwork {
  provider: string;
  /** The error the turn ended on, in a line. */
  text: string;
  /** Which stop in a row this is, from 1. */
  attempt: number;
  /** ISO: when helm resumes it, if the machine has a network by then. */
  resumesAt: string;
  /** The summary of the agent's own park this pause replaced, if any. */
  dropped?: string;
}

/** A pause for a CLI too old, on its wait. */
export interface WaitOutdated {
  provider: string;
  /** The error the turn ended on, in a line. */
  text: string;
  /** The version the failing process ran, and the one needed, if said. */
  running: string | null;
  required: string | null;
  /**
   * The binary's identity as helm last saw it when it paused, so a second
   * stop on the same binary waits on it changing, not on a version.
   */
  binary: string | null;
}

/**
 * A provider whose CLI was too old for some session's turn, while any
 * session waits on it: the one item the page shows for it, with what helm
 * runs and how to update it (docs/cli-update.md).
 */
export interface CliAlert {
  provider: ProviderId;
  /** The agent, as people call it: "Claude Code". */
  agent: string;
  /** The binary helm starts, as configured, and what it resolves to. */
  executable: string | null;
  resolved: string | null;
  /** Its version on disk now; null if it would not say. */
  version: string | null;
  /** The version that failed, and the one needed, as the error said. */
  running: string | null;
  required: string | null;
  /** The newest such error, in a line. */
  text: string;
  /** The sessions paused until it is updated. */
  sessions: number;
  /** The update command helm can run, as words; null if none. */
  update: string | null;
  /** helm is running it now. */
  updating: boolean;
  /** What the last update said, when it failed or changed nothing. */
  failed?: string;
}

/** A pause for a usage limit, on its wait. */
export interface WaitLimit {
  provider: string;
  profile: string;
  /** The error the turn ended on, in a line. */
  text: string;
  /** ISO: when helm resumes it. */
  resumesAt: string;
  /** With no reset known, the backoff this pause waits; null otherwise. */
  backoffMs: number | null;
}

export type WaitVerdict =
  | "met"
  | "not-yet"
  | "cant-tell"
  | "needs-user"
  | "error";

/** The `native` of a `helm.wait-check` event: one look worth keeping. */
export interface WaitCheckEvent {
  id: string;
  /** The condition's index in the wait. */
  condition: number;
  verdict: WaitVerdict;
  quote?: string;
  reason: string;
  at: string;
}

export type WaitEndWhy =
  | "fired"
  | "user"
  | "deadline"
  | "replaced"
  | "cleared"
  | "archived";

/** The `native` of a `helm.wait-end` event: a wait ends. */
export interface WaitEndEvent {
  id: string;
  why: WaitEndWhy;
  /** For `fired`: the condition's index. */
  condition?: number;
  /** For `fired`: what showed it, in a line. */
  evidence?: string;
  /** Who ended it, for `user` and `cleared`. */
  issuedBy?: string;
}

/** A session's open wait, as its row and overview show it. */
export interface WaitView {
  id: string;
  summary: string;
  parkedAt: string;
  deadline: string;
  /** It waits on the user: it is in Needs you, not quiet. */
  user: boolean;
  conditions: {
    kind: WaitCondition["kind"];
    /** What it waits on, in words. */
    text: string;
    /** How helm checks it, in words. */
    how: string;
    /** The newest look worth keeping. */
    last?: { verdict: WaitVerdict; reason: string; at: string };
  }[];
  /** When helm next looks, ISO; null when everything is seen at once. */
  next: string | null;
  /** A wake fired and is held: the family is throttled, or it is busy. */
  owed?: string;
  /** Something helm cannot do for it, said once: gh missing, say. */
  problem?: string;
  /** Paused by a usage limit: when it resumes, ISO, and on what. */
  limit?: {
    resumesAt: string;
    provider: string;
    profile: string;
    /**
     * Due, but held in its account's queue: its place, from 1, and why the
     * queue is held (the account blocked, or on pace to be), if it is.
     */
    queued?: { position: number; held: string | null };
    /** Its place in its account's resume order, from 1. */
    place?: number;
    /**
     * The resume ranker ranked it: its line of reason, and whether the user
     * has since put the queue in order by hand (their order wins).
     */
    rank?: { reason: string | null; byHand: boolean };
  };
  /**
   * Paused by a lost network connection: when it resumes, ISO, which stop
   * in a row, and whether it is held now because the machine has no
   * network.
   */
  network?: { resumesAt: string; attempt: number; offline: boolean };
}

/** The commands on a session's wait: from its card, and its deadline. */
export interface WaitCommand extends CommandBase {
  kind: "wait";
  sessionId: string;
  /**
   * `check`: look now. `wake`: wake it now. `stop`: stop waiting. `first`,
   * `up`, `down`: move a usage-limit pause in its account's resume order.
   */
  action: "check" | "wake" | "stop" | "first" | "up" | "down";
}

/** The newest `helm.lifecycle.changed` of a session, as a notice. */
export interface LifecycleNotice {
  seq: number;
  /** "CI failing on #34: lint", "Change deployed: v1.4.2 installed". */
  text: string;
  /** "CI", "landed", "deployed", "active", or a label of the user's. */
  stage: string;
  failed: boolean;
}

/** The kind of the event that records a session being parked or unparked. */
export const PARKED_KIND = "helm.parked";

/**
 * Why a session was parked or unparked. `user`: by hand. `replied`: the
 * user acted on it. `new`: something new needs the user. `archived`:
 * archiving cleared it.
 */
export type ParkWhy = "user" | "replied" | "new" | "archived" | "time";

/** The `native` of a `helm.parked` event. */
export interface ParkedEvent {
  parked: boolean;
  /** The user's login, or helm's for an unpark by rule. */
  issuedBy: string;
  why: ParkWhy;
  /** When a park for a while ends (ISO); left out for "until something new". */
  until?: string;
}

export type OverageState = "held" | "allowed" | null;

/** The kind of the event that records each step of an overage hold. */
export const OVERAGE_KIND = "helm.overage";

/** The `native` of a `helm.overage` event. */
export interface OverageEvent {
  /** `held`: helm stopped the turn. `allowed`, `denied`: the human's answer. */
  action: "held" | "allowed" | "denied";
  provider: ProviderId;
  profile: string;
  /** For `held`: what the provider reported, as it reported it. */
  signal?: unknown;
  /** For an answer: who gave it. */
  issuedBy?: string;
}

/**
 * `spawn` starts a child, `report` is a child's final message of a turn.
 * `detached` is helm's own word to a parent that the user took a child of
 * its over: it carries no agent's text. `declined` is helm's own word to a
 * sender that the user discarded a message of its helm had held for their
 * yes: its `text` is the start of that message, the sender's own words.
 */
export type BusMessageType =
  | "spawn"
  | "message"
  | "report"
  | "detached"
  | "declined";

/**
 * How the session at the other end of a bus message stood to this log's
 * session when the message was sent. `peer`: neither its parent nor its
 * child, whether a sibling or a session of another family altogether.
 */
export type BusRelation = "parent" | "child" | "peer";

/**
 * Words the user typed in one session, as helm carries them to another.
 * Every field is the host's: read from the log, never taken from the agent
 * that asked for the relay.
 */
export interface RelayedWords {
  /** The human-typed `helm.prompt` they are from. */
  of: { sessionId: string; seq: number };
  /** The words exactly as typed: always the whole message. */
  text: string;
  /**
   * The whole lines of it, counted from 1, that the sender pointed to, if
   * it pointed to any. helm marks them; it never carries them alone.
   */
  chosen: { from: number; to: number } | null;
  /** Who typed them, and when. */
  saidBy: string;
  saidAt: string;
  /** The session they were typed to, as it was when first relayed. */
  saidTo: { sessionId: string; title: string; cwd: string; repoRoot: string };
  /**
   * What the agent there had last said, which the user was answering. An
   * agent's words: context, not the user's. Null at the start of a session.
   */
  answering: string | null;
  /** The sessions that passed the words on, oldest first, with their titles then. */
  via: { sessionId: string; title: string }[];
}

/** `native` of a `helm.bus.sent` event, in the sender's log. */
export interface BusSent {
  messageId: string;
  type: BusMessageType;
  to: string;
  toTitle: string;
  /** What the receiver was to the sender. Absent in logs from before peers. */
  relation?: BusRelation;
  /** What the sending agent wrote. */
  text: string;
  /** The user's words helm carried with it, if the sender asked for any. */
  relay?: RelayedWords;
  /**
   * On a report: whether the turn it tells of ran to its end. Decides
   * whether a later turn the human alone drove is reported too.
   */
  outcome?: "completed" | "failed";
  /**
   * On a spawn: the sender's mark the child was started to review, as it
   * stood when the child was started.
   */
  reviews?: BusReview;
  /**
   * Sent with `interrupt`: on the user's fresh word, helm stopped the
   * receiver's running turn before giving it this message.
   */
  interrupt?: true;
}

/**
 * A label of the sender's marks a child was started to review: a draft that
 * becomes its next version, or its current one. Which version it informed is
 * read from where the spawn falls in the log among the label's marks.
 */
export interface BusReview {
  label: string;
  /** The label's current version at the spawn: 0 when it had none. */
  version: number;
  /** The label's current `helm.mark` event at the spawn, if it had one. */
  mark?: number;
}

/** `native` of a `helm.bus.received` event, in the receiver's log. */
export interface BusReceived {
  messageId: string;
  type: BusMessageType;
  from: string;
  fromTitle: string;
  /** What the sender was to the receiver. Absent in logs from before peers. */
  relation?: BusRelation;
  /** What the sending agent wrote. */
  text: string;
  /** The user's words helm carried with it. */
  relay?: RelayedWords;
  origin: InputOrigin;
  /**
   * `prompt`: to be given to the agent as input; `helm.bus.delivered` says
   * when it was. `wait`: returned to its `wait_for_session` call. `logged`:
   * held, the receiver being archived; given when it is unarchived.
   */
  delivery: "prompt" | "wait" | "logged";
  /**
   * On a report: the child asked, in the turn reported, to be archived, for
   * this reason. An agent's words.
   */
  archiveAsk?: string;
  /**
   * On a report: the child ended the turn waiting on the user's go for this
   * act (`request_approval`, or guessed from its words). An agent's words.
   */
  awaitsApproval?: string;
  /**
   * On a brief: the profile the child is on, which the user paused; the
   * agent named its provider. It is given only on the user's yes
   * (`helm.bus.vet`).
   */
  paused?: string;
  /**
   * On a brief: the directory, outside the sender's repository, the sender
   * proposed the child for. It is given, and the child starts, only on the
   * user's yes (`helm.bus.vet`), which is also their trust of the directory.
   * Since agents may also propose a costlier model or a top-level session,
   * it is the directory of any held proposal, and `proposal` says why.
   */
  proposed?: string;
  /**
   * With `proposed` (on a brief, or a `declined` notice): why the session
   * waits on the user. Left out in logs from before it, when every proposal
   * was outside the sender's repository.
   */
  proposal?: HeldProposal;
  /**
   * On a `declined` notice: what the user declined was starting the child
   * on this profile, which they had paused.
   */
  declinedStart?: string;
  /**
   * On a `declined` notice: what the user declined was a session proposed
   * in this directory.
   */
  declinedProposal?: string;
  /**
   * Sent with `interrupt`, on the user's fresh word: helm stopped the
   * receiver's turn for it, and it is not held for the user's turn, a demo,
   * or a spent allowance.
   */
  interrupt?: true;
}

/** `native` of `helm.bus.delivered`, in the receiver's log: the agent has it. */
export interface BusDelivered {
  messageId: string;
  /** Taken as the result of `wait_for_session`, not given as a message. */
  via?: "wait";
  /** With `via`: the seq of the `helm.bus.received` it took. */
  received?: number;
  /** With `via`: the tool-use id of the wait call, where it was logged. */
  call?: string;
  /**
   * The message was a peer's. A turn only a peer drove in a child is not
   * its parent's work, and is not reported to it.
   */
  peer?: true;
}

/**
 * `native` of `helm.bus.spent`, in the sender's log: a message sent outside
 * the sender's family, which spends a turn of that family's allowance as it
 * is sent, beside the one its delivery spends of the receiver's.
 */
export interface BusSpent {
  messageId: string;
}

/**
 * `native` of `helm.bus.revived`, in the log of a session an agent brought
 * back from the archive: which session did, and the reason it gave.
 */
export interface BusRevived {
  by: string;
  byTitle: string;
  /** An agent's words, held to one line. */
  reason: string;
}

/**
 * `native` of `helm.bus.vet`, in the receiver's log: helm holds a peer's
 * message for the user's yes, the receiver being wider than its sender.
 */
export interface BusVet {
  messageId: string;
  from: string;
  fromTitle: string;
  /** Both ends as they stood, for the card that asks. */
  senderMode: string;
  senderSandbox: boolean;
  receiverMode: string;
  receiverSandbox: boolean;
  /**
   * The message is a child's brief, held because the profile it is on is
   * paused: the question is whether to start it there, not whether to pass
   * it.
   */
  paused?: string;
  /**
   * The message is the brief of a session proposed in this directory,
   * outside the sender's repository: the question is whether to start it.
   * Now the directory of any held proposal; `proposal` says why it is held.
   */
  proposed?: string;
  proposal?: HeldProposal;
}

/**
 * `native` of `helm.bus.vetted`, in the receiver's log: the user's answer.
 * Allowed, the message is given like any other. Otherwise it never is.
 */
export interface BusVetted {
  messageId: string;
  allow: boolean;
  issuedBy: string;
}

/**
 * `native` of `helm.bus.turn`, in a child's log: the ledger entry for one of
 * its turn ends. It says what drove the turn and whether its parent was told,
 * so nothing has to be inferred from the order of other events.
 */
export interface BusTurn {
  /** The `seq` of the turn end this settles. */
  ended: number;
  outcome: "completed" | "failed";
  /**
   * Bus messages of its family (its parent's, its children's reports) that
   * drove the turn, whether the user typed into it, and whether a peer's
   * message was given in it.
   */
  drivenBy: { bus: string[]; human: boolean; peer?: boolean };
  /** The report made of it. Null: none was owed, the user alone drove it. */
  report: string | null;
}

/**
 * `native` of `helm.bus.chatter`, in a root's log: helm refused a message
 * between two sessions that had traded messages with no work between them.
 */
export interface BusChatter {
  /** The session whose message was refused, and the one it was to. */
  from: string;
  fromTitle: string;
  to: string;
  toTitle: string;
  /** Messages traded with no work, both ways. */
  messages: number;
  /** The newest message between them: one note for one stall. */
  last: string;
}

/** `native` of `helm.bus.parked` and `helm.bus.refilled`, in a root's log. */
export interface BusParked {
  /** Turns the bus started in the family since the user last spoke to it. */
  spent: number;
  allowance: number;
  /** `burn`: throttled for burning fast, not for spending its turns. */
  reason?: "burn";
  /** What was burning, when `reason` is `burn`. */
  detail?: string;
  /** helm throttled it by itself, the burn being extreme. */
  auto?: boolean;
}

/**
 * `native` of `helm.bus.burn`, in a root's log: helm's burn watch saw the
 * family burning fast. See docs/bus-convergence.md, "Burn watch".
 */
export interface BusBurn {
  /** Which signal: `turns`, `spawns`, `working`, `usage`, or the coordinator's `tokens`. */
  signal: string;
  /** What is burning, for the user: "16 sessions started over the bus are working". */
  detail: string;
  rate: number;
  threshold: number;
  /** helm throttled the family too, the burn being extreme. */
  auto: boolean;
}

/** A family's burn flag as its root's row and overview show it. */
export interface BurnFlag {
  detail: string;
  /** The family is throttled: its bus spawns and wakes are held. */
  throttled: boolean;
  auto: boolean;
  /**
   * The coordinator found the waste is polling: who to redirect to helm's
   * waits, and who was (`docs/coordinator.md`, "Polling").
   */
  redirect?: RedirectView;
}

/** A burn card's redirect of polling sessions to helm's waits. */
export interface RedirectView {
  /** The park_until condition the coordinator named, if it could. */
  waitFor?: string;
  /** Found polling and not yet redirected in this request. */
  pending: { sessionId: string; title: string }[];
  /** Redirected in this request. */
  done: { sessionId: string; title: string }[];
  /** Who redirected the newest: helm on its own, or the user. */
  by?: "helm" | "user";
}

/**
 * A session as the host reports it: what is stored, and what the host
 * derives from its log.
 */
export interface SessionRecord extends StoredSession {
  /**
   * Messages its agent drafted that the user sent, still waiting on the
   * reply: the sidebar's "Waiting on others" (src/host/awaiting-replies.ts).
   */
  awaitingReplies?: AwaitingReply[];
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
  /** The group it is listed under: `groupRoot`, else `repoRoot`. */
  group: string;
  /**
   * It has said something since the human last had it open (the blue dot).
   * See `attention.ts`.
   */
  unread: boolean;
  /**
   * Its turn ended waiting on the human, who has not answered or acted
   * since: on a question, or on what `awaits` says.
   */
  asks: boolean;
  /** What else than a question it waits on; left out for a question. */
  awaits?: Awaits;
  /**
   * The seq of the user's newest message, when they wrote to it since its
   * agent's newest settled turn end and it has not errored: the ball is in
   * its agent's court. What it asked before that message, all but its
   * standing Approve cards, then counts in no Needs you (`asksOfYou`,
   * src/shared/attention.ts). Left out when not.
   */
  answering?: number;
  /**
   * Its standing Approve cards (`request_approval`), oldest first, each
   * with its own Approve; left out when none. `awaits` names the newest
   * when nothing else waits on the user.
   */
  approvals?: StandingApproval[];
  /**
   * The pull requests the user allowed to land from their rows
   * (`land-allow.ts`), as `owner/name#n` in lower case; left out when none.
   */
  landAllowed?: string[];
  /**
   * The sentence its last words asked, when that is why it `asks`: shown so
   * the human sees what it wants.
   */
  question?: string;
  /**
   * With `question`: what helm knows of the ask, so its card reads away
   * from the session's own page. See `AskedContext`.
   */
  asked?: AskedContext;
  /**
   * A change of its shipped or its CI broke, and the human has not opened
   * it or said it is done since. See `lifecycle-watch.ts`.
   */
  lifecycle?: LifecycleNotice;
  /**
   * Messages from other sessions that helm holds for the human's yes before
   * its agent is given them; left out when none.
   */
  busVets?: number;
  /** The one held is the brief of a session an agent proposed: start it? */
  busVetProposed?: true;
  /**
   * helm holds the message that would start its next turn (`HELD_WHY`), so
   * the page says "Held" and why rather than look stalled; left out when not.
   */
  held?: HeldReason;
  /**
   * A session of the user's own that another session started (by proposing
   * it as top-level) or that the user took over from one: the family strip
   * says where it came from. Left out for a child, and for one the user
   * started.
   */
  startedFrom?: { sessionId: string; title: string };
  /**
   * On a family's root: helm's burn watch flagged it, or throttled it for
   * burning fast, and the user has not answered. Left out otherwise.
   */
  burn?: BurnFlag;
  /** The linked machines the human lets it use; left out when none. */
  machines?: string[];
  /**
   * helm's browser: "granted" when the human lets it use it, "holding" when
   * it is also the one session using it now. Left out when neither.
   */
  browser?: "granted" | "holding";
  /** The sites it is kept to in the browser; left out when it may use any. */
  browserSites?: string[];
  /**
   * Where its work stands, for the sidebar's phase chip: what its overview
   * fold and the newest cached lifecycle say. Left out when none of it
   * applies, and for an archived session.
   */
  phase?: SessionPhase;
  /** Its own open wait (`park_until`), if it has one. */
  wait?: WaitView;
  /**
   * What kind of session it is (`kinds.ts`): "notes" for a riff on a
   * living draft, listed under Ideas; "question" for a conversation whose
   * work is the answer. Neither shows a pull request or CI. Left out for
   * code.
   */
  kind?: "notes" | "question";
}

/**
 * What a session's row needs to say where it stands, folded on the host so
 * the sidebar fetches no overview: see `phaseFacts` in `overview.ts` and
 * `phaseChip` in `src/client/phase.ts`. Each part is left out when it does
 * not apply.
 */
export interface SessionPhase {
  /** Its current pitch, unless the user dismissed it. */
  pitch?: { version: number; decided: boolean };
  /** Assumptions the user has not locked, rejected or marked seen. */
  assumptions?: number;
  /** Its goal, for the row's tooltip; no chip shows it. */
  goal?: string;
  /** Its current plan's progress, while items are left to do. */
  plan?: { version: number; done: number; total: number };
  /** Its status board in a line, while it has one. */
  board?: BoardGlance;
  /**
   * Its pull request's CI, from the newest lifecycle the host looked up for
   * an overview; never looked up for the row. `text` is the strip's detail.
   */
  ci?: { state: "failing" | "pending"; progress: string; text: string };
  /** The furthest of landed, deployed, active it has reached, likewise. */
  reached?: "landed" | "deployed" | "active";
  /** When the lifecycle parts were looked up (ISO). */
  checkedAt?: string;
  /**
   * Answers to the user's messages they have not acknowledged: `end` the
   * newest's; `flagged` when they asked to be told of one ("Tell me when
   * answered"), and `ready` how many such, when more than one.
   */
  answer?: { end: number; flagged?: boolean; ready?: number };
  /**
   * The turn it is running, in a line, for the dashboard's Working now
   * (`turnGlance`): its newest step, and its own todo list's progress.
   * Left out between turns, and before a turn has shown a step or a plan.
   */
  turn?: TurnGlance;
}

/** A running turn in a line: what `OverviewTurn` shows, cut to a row. */
export interface TurnGlance {
  /** When the turn began (ISO). */
  startedAt?: string;
  /** What it is doing now, from the call it has open ("running deno task test"). */
  now?: string;
  /** Its newest step ("ran deno task test: 1806 passed"). */
  step?: { text: string; at: string; failed?: true };
  /** Its provider's todo list: how many done, of how many, and the one doing. */
  plan?: { done: number; total: number; doing?: string };
  /** Steps so far this turn. */
  steps: number;
}

/** Another Mac linked to this helm. See `docs/machines.md`. */
export interface MachineDescription {
  name: string;
  connected: boolean;
  /** What the Mac calls itself; null while it is not connected. */
  host: string | null;
  /**
   * What the user says of it, for agents (`deno task machine note`): "test
   * only; nothing lives here". Left out when there is none.
   */
  note?: string;
}

/**
 * The kind of the event, in the scope of a session's sub-agent, that records
 * a message the human sent that sub-agent.
 */
export const TO_SUBAGENT_KIND = "helm.to_subagent";

/** The `native` of a `helm.to_subagent` event. */
export interface ToSubagentEvent {
  subagentId: string;
  text: string;
  issuedBy: string;
  /**
   * Who wrote `text`: always the human, who typed it into helm. What reaches
   * the sub-agent is that text only with `via: "direct"`. With `parent` the
   * session's agent retypes it, and by the agent bus's rule (an agent's
   * retyping is never the human's word) the sub-agent has it from an agent.
   */
  origin: InputOrigin;
  /**
   * `direct`: helm gave it to the sub-agent itself (a Codex thread).
   * `parent`: helm asked the session's agent to pass it on unchanged
   * (Claude's `SendMessage`), which takes a turn of the session's own.
   */
  via: "direct" | "parent";
}

/**
 * The kind of the event, in the log of the session a sub-agent belonged to,
 * that records it being made a session of its own.
 */
export const SUBAGENT_PROMOTED_KIND = "helm.subagent_promoted";

/** The `native` of a `helm.subagent_promoted` event. */
export interface SubagentPromotedEvent {
  subagentId: string;
  /** The new session. */
  sessionId: string;
  issuedBy: string;
}

/**
 * The kind of the first event of a session made from a sub-agent, naming
 * where it came from.
 */
export const PROMOTED_KIND = "helm.promoted";

/** The `native` of a `helm.promoted` event. */
export interface PromotedEvent {
  from: {
    sessionId: string;
    sessionTitle: string;
    subagentId: string;
    description: string;
    /**
     * The `helm.subagent_promoted` event in that session's log. Its record
     * of the sub-agent is everything before it.
     */
    seq: number;
  };
  issuedBy: string;
  /** Whether it was running, and was stopped to be taken over. */
  interrupted: boolean;
  /**
   * What the agent of the new session has to go on. `thread`: the provider's
   * own record of the sub-agent, resumed (a Codex thread), so it remembers.
   * `record`: helm's record of the sub-agent's work, which it reads.
   */
  carry: "thread" | "record";
  /**
   * It was never taken over: an agent proposed it as a session of the
   * user's own, and the user started it so (`spawn_session` `topLevel`).
   */
  proposed?: true;
}

/** `draft` is open, and marked not ready. */
export type PullState = "open" | "draft" | "merged" | "closed";

/** All of a pull request's checks, in a word. `none`: it has no checks. */
export type ChecksState = "passing" | "failing" | "pending" | "none";

export type ReviewState =
  | "approved"
  | "changes-requested"
  | "review-required";

/** A pull request a session has to do with, as GitHub last described it. */
export interface PullSummary {
  number: number;
  title: string;
  url: string;
  /** `owner/name`. */
  repo: string;
  /** Its head branch. */
  branch: string | null;
  state: PullState;
  /** The review decision, where the repository requires reviews. */
  review: ReviewState | null;
  /** It cannot merge cleanly into its base. */
  conflicting: boolean;
  checks: ChecksState;
  passed: number;
  failed: number;
  pending: number;
  /** The names of the checks that failed, as GitHub gives them. */
  failing?: string[];
  updatedAt: string | null;
  /** The commit its merge made on the base branch, once merged. */
  mergeCommit?: string | null;
}

/**
 * What the details rail shows about a session beyond its record: things
 * found outside helm, looked up when a page asks.
 */
export interface SessionDetails {
  sessionId: string;
  /** The branch checked out in its directory; null when detached or not git. */
  branch: string | null;
  /**
   * Pull requests from its branch, and those its log links to: open ones
   * first, then the most recently updated.
   */
  pulls: PullSummary[];
  /** Why pull requests could not all be looked up, when they could not. */
  pullsError: string | null;
  checkedAt: string;
}

/** What an artifact is (`src/host/artifacts.ts`). */
export type ArtifactKind = "page" | "image" | "model" | "panel";

/** A message that named an artifact. */
export interface ArtifactMention {
  seq: number;
  at: string;
  /** The message's first line, plain, for "from …". */
  excerpt: string;
}

/**
 * Something a session's agent showed the user to look at: a page, image or
 * model its messages named by path, or a panel. See `docs/artifacts.md`.
 */
export interface SessionArtifact {
  /** `path:<absolute path>` or `panel:<id>`. */
  key: string;
  kind: ArtifactKind;
  /** The file's name, or the panel's title. */
  title: string;
  /** For a page, image or model. */
  path?: string;
  /** For a panel. */
  panelId?: string;
  panelStatus?: "open" | "closed";
  /** The panel is (or was) a repository's home. */
  home?: boolean;
  /** When it was last shown: named, or the panel written to or closed. */
  at: string;
  /** Where in the log it was last shown: what the list is ordered by. */
  seq: number;
  /** The messages that named it, oldest first; the newest few. */
  mentions: ArtifactMention[];
  /** The id the agent published it under (`publish_artifact`), if it did. */
  published?: string;
  /** Its kept versions, oldest first. Left out, none kept yet. */
  versions?: ArtifactVersion[];
}

/** How a version of an artifact came to be kept. */
export type ArtifactOrigin =
  /** The agent published it with `publish_artifact`. */
  | "published"
  /** A message named the file, and helm kept what it held then. */
  | "named"
  /** A panel's page, as opened or replaced. */
  | "panel"
  /** The user viewed it, and it had changed since it was last kept. */
  | "seen";

/** A version as the store keeps it (`artifact_versions`). */
export interface ArtifactVersionRow {
  id: number;
  sessionId: string;
  /** "a<n>" for one the agent published, else `path:<path>`, `panel:<id>`. */
  artifact: string;
  version: number;
  kind: ArtifactKind;
  path?: string;
  panelId?: string;
  title: string;
  note?: string;
  seq: number;
  origin: ArtifactOrigin;
  sha256: string;
  size: number;
  type: string;
  createdAt: string;
}

/** A version of an artifact, as the page is told of it. */
export interface ArtifactVersion {
  id: number;
  version: number;
  at: string;
  /** The log's place of what brought it: what "from" goes to. */
  seq: number;
  origin: ArtifactOrigin;
  /** The file it was read from, for a page, image or model. */
  path?: string;
  /** The agent's line on what changed, when it published it. */
  note?: string;
  /** The first line of the message that named it, when one did. */
  excerpt?: string;
  size: number;
}

/** A session's artifacts, the most lately shown first. */
export interface SessionArtifacts {
  sessionId: string;
  artifacts: SessionArtifact[];
}

/**
 * A session at a glance, from its log and its family's: what it last pitched,
 * what it is doing, how its sub-agents stand and what waits on the user.
 * `docs/overview.md` has the design. Built by `src/host/overview.ts`.
 */
export interface SessionOverview {
  sessionId: string;
  status: OverviewStatus;
  /** The current mark of each label, newest first. */
  marks: OverviewMark[];
  /**
   * The current marks the user dismissed, newest first: listed under "N
   * earlier", where each can be put back. Left out, none.
   */
  dismissed?: OverviewMark[];
  /** The session's newest final message, marked or not. */
  latest: OverviewReply | null;
  /**
   * The answers to the user's messages, oldest first, each until they
   * acknowledge it (`answer-ack.ts`): kept above the latest reply whatever
   * later turns say. Left out when there is none.
   */
  answers?: OverviewAnswer[];
  /**
   * What else the agent said that the page shows, oldest first: each turn
   * the user did not prompt whose words they have not read, the newest turn
   * that said anything (read or not, unless an answer or a mark's card
   * shows it), and the running turn's words so far. With `answers`, the
   * whole of what the overview draws of the agent's words: the host
   * decides, the page only draws. Left out when there is none.
   */
  replies?: OverviewSaid[];
  /** Unread turns older than those in `replies`, not sent. Left out at 0. */
  earlierUnread?: number;
  /**
   * How many turns answered the user's messages, acknowledged or not: the
   * history its answer pager pages through (`answerHistory`). Left out at 0.
   */
  answered?: number;
  /** Everything below it over the bus, parents before children. */
  members: OverviewMember[];
  /** What waits on the user here and below, apart from held acts. */
  needs: OverviewNeed[];
  /** The session's own assumptions, in the order they were noted. */
  assumptions: OverviewAssumption[];
  /** The session's goal as it stands; null until one is set. */
  goal: OverviewGoal | null;
  /**
   * The words the user kept, oldest first (`keepers.ts`). Left out, none.
   */
  keepers?: OverviewKeeper[];
  /**
   * How far the turn it is running has got, while it works. Left out when
   * it rests or the turn has shown nothing yet.
   */
  turn?: OverviewTurn;
  /** Its status board, filled from live state; left out until it has one. */
  board?: OverviewBoard;
}

/** Where an item of a status board stands, as the agent says. */
export type BoardState =
  | "todo"
  | "doing"
  | "blocked"
  | "waiting"
  | "done"
  | "dropped";

/** One item of a status board, as the agent set it (`board.ts`). */
export interface BoardItem {
  /** Unique within the board: what a patch names. */
  id: string;
  text: string;
  state: BoardState;
  note?: string;
  owner?: string;
  /** A session it is linked to: helm shows that session's own status. */
  session?: string;
  /** A pull request, `owner/name#N`: helm shows its state where it knows it. */
  pr?: string;
  /** A commit or a branch, shown as written. */
  ref?: string;
  /** An http(s) link. */
  url?: string;
}

export interface BoardSection {
  title: string;
  items: BoardItem[];
}

/**
 * A session's status board: a long project's workstreams and their items,
 * set whole by the agent's `set_status_board` and patched item by item.
 */
export interface StatusBoard {
  title: string;
  /** The overall state, in a line. */
  state?: string;
  sections: BoardSection[];
  blockers?: string[];
  next?: string[];
}

/** What helm knows now of a board item's linked session. */
export interface BoardLiveSession {
  title: string;
  /** `gone`: helm has no such session. */
  status: SessionStatus | "archived" | "gone";
  /** Its newest report, in a line. */
  report?: string;
  /** When it sent that report (ISO). */
  reportAt?: string;
}

/** What helm already knows of a board item's linked pull request. */
export interface BoardLivePull {
  state: PullState;
  checks: ChecksState;
  url: string;
  title: string;
}

/** A board item as the overview shows it: the agent's word and the live. */
export interface OverviewBoardItem extends BoardItem {
  live?: { session?: BoardLiveSession; pull?: BoardLivePull };
  /**
   * The live state disagrees with the agent's (it says doing, the session
   * is archived): a few words on how. Both are shown.
   */
  conflict?: string;
}

export interface OverviewBoardSection {
  title: string;
  items: OverviewBoardItem[];
  /** Items in each state. */
  counts: Record<BoardState, number>;
}

/** A session's status board, filled from live state, for its overview. */
export interface OverviewBoard {
  title: string;
  state?: string;
  sections: OverviewBoardSection[];
  blockers: string[];
  next: string[];
  /** Items in each state, across the board. */
  counts: Record<BoardState, number>;
  /** When the agent last set or patched it (ISO). */
  at: string;
  /** Its own turn ends since then. */
  turnsAgo: number;
  /** Items whose live state disagrees with the agent's. */
  conflicts: number;
}

/** A status board in a line, for a row or the dashboard. */
export interface BoardGlance {
  title: string;
  done: number;
  /** Items not dropped. */
  total: number;
  blocked: number;
  at: string;
}

/** One item of a session's own plan, as its provider's todo list has it. */
export interface PlanItem {
  text: string;
  state: "done" | "doing" | "todo";
}

/**
 * How far the turn a session is running has got (`turn-progress.ts`), for
 * the overview's Progress section: shown while it works.
 */
export interface OverviewTurn {
  /** When the turn began (ISO): its first event after the turn before. */
  startedAt: string | null;
  /** Its provider's todo list as last set this turn; null for none. */
  plan: PlanItem[] | null;
  /** The newest few steps, newest first, a line each. */
  steps: { seq: number; at: string; text: string; failed?: boolean }[];
  /** Steps this turn not among those shown. */
  more: number;
  /** Commits it made this turn, files it changed, PRs opened and merged. */
  commits: number;
  files: number;
  opened: number[];
  merged: number[];
}

/** Words the user kept from a notes session, for its Keepers list. */
export interface OverviewKeeper {
  /** The `helm.keeper` event that kept them. */
  seq: number;
  text: string;
  /** The event they were kept from, if any. */
  source: number | null;
  at: string;
}

/**
 * What must be true before a session is done, in one to three sentences:
 * set by the agent (`set_goal`) or the user (`set-goal`). See `goal.ts`.
 */
export interface OverviewGoal {
  seq: number;
  text: string;
  /** Who wrote this version. */
  origin: "agent" | "human";
  at: string;
  /** The version it replaced, one tap away on the card. */
  previous: { text: string; origin: "agent" | "human"; at: string } | null;
}

/** A judgement call the agent noted, and where it stands with the user. */
export interface OverviewAssumption {
  /** `a1`, `a2`, … within the session. */
  id: string;
  seq: number;
  /** The agent's words, never the user's. */
  text: string;
  at: string;
  /** `acknowledged`: the user saw it, with no opinion; no longer open. */
  state: "open" | "locked" | "rejected" | "acknowledged" | "superseded";
  replaces?: string;
  supersededBy?: string;
  settled: {
    verdict: "lock" | "reject" | "ack";
    note?: string;
    at: string;
  } | null;
}

export interface OverviewStatus {
  status: SessionStatus;
  /** What it is doing now, from its newest open tool call. */
  activity: string | null;
  /** The working descendants, when the session itself is not working. */
  working: { sessionId: string; title: string; activity: string | null }[];
  /** How many below it are in each state. */
  counts: Record<
    "working" | "waiting" | "listening" | "idle" | "error",
    number
  >;
}

export interface OverviewMark {
  /** The `helm.mark` event. */
  seq: number;
  label: string;
  /** 1 for the first mark of this label, and on. */
  version: number;
  /** helm's copy of the message as it was when marked. */
  text: string;
  /** Who said it: the agent, or the user in a prompt. */
  author: "agent" | "user" | null;
  /** Who marked it. */
  origin: "human" | "agent";
  source: { from: number; to: number; turnEnd?: number } | null;
  at: string;
  /** Its own turn ends since the message's turn. */
  turnsAgo: number;
  /**
   * The user has typed to the session since the message's turn ended (see
   * `markStale`). Absent reads as false.
   */
  repliedSince?: boolean;
  /** The version before, to show what changed. */
  previous: { version: number; text: string } | null;
  /** The user's newest decision on this version. */
  decision: {
    verdict: "approve" | "revise";
    note?: string;
    at: string;
    /** The session's own turn ends since the decision. */
    turnsAgo?: number;
  } | null;
  /**
   * The children started to review this version, not archived: of the
   * draft before it was marked ("before"), or of it since ("since").
   */
  reviews: OverviewReview[];
  /**
   * When this version has none: the newest earlier version that has
   * reviews, and how many.
   */
  reviewedBefore: { version: number; count: number } | null;
  /**
   * The list items of the text, numbered 1.. in document order, and how far
   * the agent says each has got on this version (`mark_progress`). Null when
   * the text has no list items.
   */
  progress?: OverviewProgress | null;
  /**
   * The sessions the agent proposed with this version, outside its
   * repository: approving it starts those still held, and pushing back
   * declines them (`MarkEvent.proposals`).
   */
  proposals?: OverviewProposal[];
}

/** A session a mark proposes, and where it got to. */
export interface OverviewProposal {
  sessionId: string;
  title: string;
  cwd: string;
  brief: string;
  /** Why it waits on the user; left out for one outside the repository. */
  proposal?: HeldProposal;
  /** Held for the user's yes; started; declined; or put away unanswered. */
  state: "held" | "started" | "declined" | "gone";
}

/** The items of a mark and the agent's newest word on them, for a version. */
export interface OverviewProgress {
  items: { text: string; state: "done" | "doing" | "todo" }[];
  done: number;
  note?: string;
  /** When the agent last said; absent until it has. */
  at?: string;
}

/** A child started to review a mark, as it stands. */
export interface OverviewReview {
  sessionId: string;
  /** Started before this version was marked, or since. */
  when: "before" | "since";
  title: string;
  /** Whether it is still at work, has reported, or failed. */
  state: "running" | "done" | "failed" | "idle";
  status: SessionStatus;
  /** Its newest report to the session it reviews for. */
  report: { text: string; at: string; outcome?: "completed" | "failed" } | null;
}

/** The final message of the turn that answered what the user typed. */
export interface OverviewAnswer {
  /** The turn end that closed it: what `ack-answer` names. */
  end: number;
  /** The event the words were read from, as `OverviewReply.seq`. */
  seq: number;
  text: string;
  at: string;
  /**
   * The first line of what the user had typed; of each message, joined,
   * when they sent more than one within the turn that answered.
   */
  asked: string;
  /** The user asked to be told of it: it is listed in Needs you too. */
  flagged?: boolean;
  /** It ends by asking the user something: its card has a box to answer. */
  asks?: boolean;
  /** What the turn said before its final message, oldest first. */
  earlier?: OverviewWords[];
}

/** One whole message the agent said, and the event it was read from. */
export interface OverviewWords {
  seq: number;
  text: string;
}

/**
 * What one turn said, when it is not an answer's card: its final message,
 * and what it said before that.
 */
export interface OverviewSaid extends OverviewReply {
  /** The turn end that closed it (what `ack-answer` names); 0 while it runs. */
  end: number;
  /** What the turn said before its final message, oldest first. */
  earlier?: OverviewWords[];
  /** The user has not had it on screen, nor said Got it. */
  unread?: boolean;
  /** Its turn is still running: `text` is its newest whole message so far. */
  running?: boolean;
}

/** One page of a session's past answers, for the overview's pager. */
export interface AnswerPage {
  sessionId: string;
  /** Oldest first. */
  entries: AnswerHistoryEntry[];
  /** Where the first entry stands in the whole history, from 0. */
  offset: number;
  /** How many answers the whole history holds. */
  total: number;
}

/** A message, or messages, of the user's, and the answer that followed. */
export interface AnswerHistoryEntry {
  /** The turn end that answered: as `OverviewAnswer.end`. */
  end: number;
  /** What the user typed, each message whole, oldest first. */
  asked: string[];
  /** When they typed the first. */
  askedAt: string | null;
  /** The answer's words; null for a turn that said nothing. */
  text: string | null;
  at: string | null;
  /** The user has not acknowledged it yet: it has a card above. */
  open?: boolean;
}

export interface OverviewReply {
  /** The event it was read from, which a mark would point at. */
  seq: number;
  text: string;
  at: string;
  turnsAgo: number;
  /**
   * The parent it went to as the session's report, when it did: a
   * sub-agent's final message is for its parent, not an answer for the
   * user. Left out otherwise.
   */
  reportedTo?: { sessionId: string; title: string };
}

export interface OverviewMember {
  sessionId: string;
  parentId: string;
  title: string;
  /** Generations below the session the overview is of: 1 for a child. */
  depth: number;
  status: SessionStatus;
  statusDetail: string | null;
  archived: boolean;
  activity: string | null;
  /** Its newest report to its parent, as the bus recorded it. */
  report: { text: string; at: string; outcome?: "completed" | "failed" } | null;
  /** Its goal's text, if it has one. */
  goal?: string;
  /** When it was started (ISO). */
  startedAt?: string;
}

export type OverviewNeed =
  /** The family spent its bus-driven turns and waits for more. */
  | { kind: "parked"; sessionId: string }
  /** helm's burn watch flagged or throttled the family. */
  | { kind: "burn"; sessionId: string; flag: BurnFlag }
  /** A descendant stopped with an error. */
  | { kind: "failed"; sessionId: string; title: string; detail: string | null }
  /** A descendant's marked pitch the user has not decided on. */
  | {
    kind: "decide";
    sessionId: string;
    title: string;
    mark: number;
    label: string;
    version: number;
  };

/**
 * Where each session of a family stands with its work in git, looked up on
 * demand (like `SessionDetails`), never kept in the log.
 */
export interface FamilyLanding {
  sessionId: string;
  members: MemberLanding[];
  checkedAt: string;
}

export interface MemberLanding {
  sessionId: string;
  branch: string | null;
  /**
   * `uncommitted`: changes not yet committed. `committed`: commits on its
   * branch that the primary checkout has not. `landed`: its branch has
   * commits and all are in the primary checkout's HEAD. `nothing`: no
   * commits of its own. `shared`: it works in the primary checkout, or a
   * directory another session's landing already covers. `unknown`: not git,
   * or git failed.
   */
  state:
    | "uncommitted"
    | "committed"
    | "landed"
    | "nothing"
    | "shared"
    | "unknown";
  /** Commits on its branch the primary checkout does not have. */
  ahead: number;
  pulls: PullSummary[];
  /** The branch's head commit, when it has landed. */
  commit?: string | null;
  /** The repository's primary checkout, when git knows it. */
  repo?: string | null;
  /**
   * The change's stages, PR → CI → landed → deployed → active, those that
   * apply (`src/host/lifecycle.ts`). Empty when there is no change to follow.
   */
  lifecycle?: LifecycleStage[];
}

export type StageState = "done" | "pending" | "failed";

/** One stage of a change's lifecycle line. */
export interface LifecycleStage {
  /** "PR", "CI", "landed", "deployed", "active", or a label of the user's. */
  name: string;
  state: StageState;
  /** One line: "#12 open", "3 passed", "v1.4.2 installed". */
  detail: string | null;
  url?: string;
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
  /**
   * The directory it worked in, and that directory's repository. Absent from
   * moves recorded before a session could move to another directory.
   */
  cwd?: string;
  repoRoot?: string;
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
   * provider's own transcript of the session, brought to the new profile or
   * the new directory's project folder, so it remembers. `thread`: the
   * provider's own record of it, resumed as it is in the new directory (a
   * Codex thread), so it remembers. `record`: helm's own record of the
   * session, rendered from this log, which it reads.
   */
  carry: "record" | "transcript" | "thread";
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
  /**
   * Who asked: a Tailscale login, or `local` for a loopback request; a
   * session (`session:<id>`); helm; or `token:<id>` for a scoped token's
   * request through `/api/v1`, which is an outside program and never the
   * user.
   */
  issuedBy: string;
  /**
   * The name of the token that issued it, set by `/api/v1` beside a token's
   * `issuedBy`. Shown where its input is; trusted for nothing.
   */
  issuerName?: string;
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
  /**
   * The human has agreed to run it on a reserve profile (see
   * `reserveProfiles` in the config). Only the human's own command can.
   */
  useReserve?: boolean;
  /**
   * A new branch name: helm makes a linked worktree of the directory's
   * repository on it, from the commit the primary checkout has checked out,
   * and the session starts there. Blank, helm names the branch itself from
   * a few words of the title or prompt (see `branchName`), with `-2`, `-3`
   * and so on when that branch or its directory is taken.
   */
  worktree?: string;
  /** Added to the agent's system prompt, at its start and every resume. */
  instructions?: string;
  /**
   * Keep it, and what it starts, on its account until then (ms; null: until
   * unpinned). See docs/session-groups.md §1.
   */
  pin?: { until: number | null };
  /** Wrap it up and hold it then, ms (§2). */
  deadline?: number | null;
  /**
   * Wrap it up and hold it at its account's next reset (§2): a window, or
   * true for the one that resets soonest. `leadMs` holds it that long
   * before the reset; `wrapMs` wraps it up that long before the hold. Takes
   * the place of `deadline`.
   */
  untilReset?:
    | boolean
    | ResetWindow
    | { window: ResetWindow | null; leadMs?: number; wrapMs?: number };
  /** The team it is listed and acted on with (§3). */
  teamId?: string;
  /**
   * The workspace namespace to start the session in (`DEFAULT_WORKSPACE` when
   * omitted). Must match `WORKSPACE_PATTERN`.
   */
  workspace?: string;
  /**
   * Files the human attached to the first prompt, as to a later one
   * (`PromptCommand.files`): saved in the data directory, and named to the
   * agent after the prompt.
   */
  files?: AttachedFile[];
  /**
   * The session is for making session templates with: it is told how, and
   * given the tools that list the choices and save one.
   */
  makesTemplates?: boolean;
  /** The template the form was filled from, if one was. */
  templateId?: string;
  /**
   * Sessions the form offered as maybe owning this work already, that the
   * human started a new one beside: the agent is told of them in a note of
   * helm's after the first prompt (`relatedNote`).
   */
  related?: string[];
}

/**
 * A saved start for a session: what the new-session form asks, all but the
 * human's own prompt. A field left null is the form's own default.
 */
export interface SessionTemplate {
  id: string;
  name: string;
  /** What it is for, in a line. */
  description: string;
  cwd: string | null;
  provider: ProviderId | null;
  profile: string | null;
  model: string | null;
  mode: string | null;
  sandbox: boolean | null;
  /** Whether it starts in a new linked worktree, where it can. */
  worktree: boolean | null;
  /** Added to the agent's system prompt, at its start and every resume. */
  instructions: string;
  /** Put in the first-prompt box, for the human to add to. */
  prompt: string;
  createdAt: string;
  updatedAt: string;
  /** Who saved it last: a login, or `session:<id>` for an agent. */
  updatedBy: string;
}

/** What saving a template sets. */
export type TemplateFields = Omit<
  SessionTemplate,
  "id" | "createdAt" | "updatedAt" | "updatedBy"
>;

/** Saves a template: a new one, or over the one `templateId` names. */
export interface SaveTemplateCommand extends CommandBase {
  kind: "save-template";
  templateId?: string;
  template: TemplateFields;
}

export interface DeleteTemplateCommand extends CommandBase {
  kind: "delete-template";
  templateId: string;
}

/**
 * A template an agent proposed from how the human starts sessions. Nothing
 * is saved until the human accepts it.
 */
export interface TemplateSuggestion {
  id: string;
  template: TemplateFields;
  /** The pattern the agent saw, in its words. */
  reason: string;
  status: "pending" | "accepted" | "dismissed";
  createdAt: string;
}

/** What the page shows of suggested templates. */
export interface TemplateSuggestions {
  /** Those waiting for the human, newest first. */
  pending: TemplateSuggestion[];
  /** Whether an agent is looking for patterns now. */
  looking: boolean;
  /** When the last look ended, and how, if it failed. */
  lastLook: { at: string; error: string | null } | null;
}

/**
 * Saves a suggestion as a template: as proposed, or as the human edited it
 * (`template`).
 */
export interface AcceptSuggestionCommand extends CommandBase {
  kind: "accept-suggestion";
  suggestionId: string;
  template?: TemplateFields;
}

export interface DismissSuggestionCommand extends CommandBase {
  kind: "dismiss-suggestion";
  suggestionId: string;
}

/** Has an agent look for patterns now, not when it next comes due. */
export interface SuggestTemplatesCommand extends CommandBase {
  kind: "suggest-templates";
}

export interface PromptCommand extends CommandBase {
  kind: "prompt";
  sessionId: string;
  text: string;
  /** Screenshots and the like. With any, `text` may be empty. */
  files?: AttachedFile[];
  /**
   * The id of an open assumption this message rejects, saying why. helm
   * puts the agent's words before it in its own framing, and records the
   * reject once the message has gone.
   */
  rejects?: string;
  /**
   * Passages of this session the user points at: each a quote, selected on
   * a card of the overview or in the chat, and what the user typed about
   * it, if anything. helm frames each quote with who said it and when; only
   * `text` is the user's words, never the quote, even of their own words.
   */
  comments?: PromptComment[];
  /**
   * Sent by a button on the page (a quick answer, Done, Keep here, a push
   * back), not typed: the turn that follows is no answer the overview
   * keeps. It still acknowledges the answer before it.
   */
  quick?: boolean;
  /**
   * The user asked to be told when it is answered ("Tell me when
   * answered"): its answer is listed in Needs you until acknowledged.
   */
  flagged?: boolean;
  /**
   * What the page's rules guessed for `flagged` before the user sent it
   * (`src/client/tell-me.ts`): with `flagged`, a labelled example.
   */
  guessed?: boolean;
  /**
   * Sent from the session's standing Approve card (`request_approval`):
   * its Approve, its Don't, or words from its box. This answers the card,
   * which no other message does: it stands across a reply about something
   * else.
   */
  answersApproval?: boolean;
  /**
   * With `answersApproval`: which card, by its seq
   * (`StandingApproval.seq`), when the session has several. Left out, the
   * newest.
   */
  approvalSeq?: number;
  /**
   * With `answersApproval`: more cards it answers besides, by seq: a paged
   * card of several decisions sends one message for all chosen on it.
   */
  approvalSeqs?: number[];
  /**
   * Sent from a pitch or plan's card: the user's decision on that version,
   * with these words as its note. helm records the decision before the
   * words go, and frames them as it ("approved, with these notes", "pushed
   * back: not approved"), so the agent never has to tell from the words
   * alone which they are.
   */
  decides?: PromptDecides;
}

/** A decision on a marked version that a message carries. */
export interface PromptDecides {
  /** The seq of the `helm.mark` decided on. */
  mark: number;
  verdict: "approve" | "revise";
}

/** A passage of the session the user points at, with their comment. */
export interface PromptComment {
  /** The `helm.mark` the quote is from, if from a mark's card. */
  mark?: number;
  /** The event the quote is from, which says who said it and when. */
  seq?: number;
  /** The words, as the user selected them. Never the user's typed words. */
  quote: string;
  /** What the user typed about it; empty for a bare quote. */
  text: string;
}

/**
 * Sends a sub-agent a message from the human. It reaches the sub-agent while
 * it runs, or continues one that has finished, as far as the provider can.
 */
export interface MessageSubagentCommand extends CommandBase {
  kind: "message-subagent";
  sessionId: string;
  /** The `id` of one of the session's `subagents`. */
  subagentId: string;
  text: string;
}

/** Stops one running sub-agent, and leaves the session's turn running. */
export interface StopSubagentCommand extends CommandBase {
  kind: "stop-subagent";
  sessionId: string;
  subagentId: string;
}

/**
 * Makes a sub-agent a top-level session of its own, which the human talks
 * to directly. It is stopped first if it is running, and the new session
 * carries on from where it was. The session it belonged to is told.
 */
export interface PromoteSubagentCommand extends CommandBase {
  kind: "promote-subagent";
  sessionId: string;
  subagentId: string;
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
  /**
   * Interrupt with a message: once the turn is stopped, this is given to the
   * session as the user's message. Left out or blank, a plain stop.
   */
  text?: string;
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

/**
 * Makes a session another one started over the bus a session of the user's
 * own: it has no parent from here on, owes it no reports, and takes no
 * messages from it. It is not stopped. The session that started it is told.
 * Only the user may issue it.
 */
export interface DetachSessionCommand extends CommandBase {
  kind: "detach-session";
  sessionId: string;
}

/**
 * Archives a session, or brings it back. `family` says what happens to the
 * live (unarchived) sessions below it when it is archived: "only" makes its
 * live sub-sessions sessions of the user's own first, so they go on working
 * in view; "all" archives every one of them with it. Left out, they are put
 * away with it as before: hidden, and their turns stopped. The helm
 * orchestrator is never archived.
 */
export interface ArchiveCommand extends CommandBase {
  kind: "archive";
  sessionId: string;
  archived: boolean;
  family?: "only" | "all";
}

/**
 * Gives the family of sessions `sessionId` belongs to its allowance of
 * bus-driven turns back. Only the user may issue it.
 */
export interface RefillBusBudgetCommand extends CommandBase {
  kind: "refill-bus-budget";
  sessionId: string;
}

/**
 * The user's answer to a burn flag on the family `sessionId` belongs to:
 * throttle it (hold its bus spawns and wakes until they lift it with
 * `refill-bus-budget`), or let it carry on, with no flag for an hour.
 */
export interface AnswerBurnCommand extends CommandBase {
  kind: "answer-burn";
  sessionId: string;
  throttle: boolean;
}

/**
 * The user's "Redirect to wait" on a burn card the coordinator found to be
 * polling: the sessions polling are told to park on helm's wait and carry
 * on, and a throttle on the family is lifted. Only the user may issue it.
 */
export interface RedirectBurnCommand extends CommandBase {
  kind: "redirect-burn";
  sessionId: string;
}

/**
 * The user's answer to a peer's message helm held for it (`helm.bus.vet`):
 * pass it on to `sessionId`'s agent, or never. Only the user may issue it.
 */
export interface VetBusMessageCommand extends CommandBase {
  kind: "vet-bus-message";
  sessionId: string;
  messageId: string;
  allow: boolean;
}

/**
 * Moves a session to another account: another profile of its provider, or a
 * profile of another provider; or to another working directory; or both. It
 * stays the same helm session, with the same log. See `handoff.ts` for what
 * the agent there is given to go on.
 */
export interface MoveCommand extends CommandBase {
  kind: "move";
  sessionId: string;
  /** Left out, the session's own provider. */
  provider?: ProviderId;
  /**
   * One of that provider's profiles. Left out, the session's own, or for
   * another provider its default.
   */
  profile?: string;
  /**
   * The absolute directory the agent works in from now on. Left out, the
   * session's own. The session is then listed under its repository.
   */
  cwd?: string;
  /**
   * The `id` of a model offered for the profile. Left out, the session's own
   * model where the profile offers it, else the provider's choice.
   */
  model?: string;
  /**
   * As for `start`: the human has agreed to let a provider that has not
   * worked in the session's directory (or the one it moves to) under helm
   * before work there.
   */
  trustDirectory?: boolean;
  /** As for `start`: the human agreed to move it to a reserve profile. */
  useReserve?: boolean;
}

/**
 * The human's answer to a session stopped for spending usage credits:
 * `allow` lets it spend them from now on and carries on the turn; `deny`
 * leaves it stopped.
 */
/**
 * What the human has seen of a session. `read`: all of it, as opening it
 * does. `unread`: its newest words again, and any question they ask. `done`:
 * read, and its question dealt with without an answer.
 */
/**
 * The human is looking at a session's overview: the intentions'
 * "since you last looked" starts from the visit before. See
 * docs/intentions.md.
 */
export interface VisitCommand extends CommandBase {
  kind: "visit";
  sessionId: string;
}

/**
 * The user passed on the reply to a message they sent for a session, or
 * said none is needed: it leaves "Waiting on others".
 */
export interface AwaitingReplyCommand extends CommandBase {
  kind: "awaiting-reply";
  sessionId: string;
  /** The draft's `helm.waiting-on-user` seq (`AwaitingReply.seq`). */
  seq: number;
  why: "replied" | "dismissed";
}

export interface SetReadCommand extends CommandBase {
  kind: "set-read";
  sessionId: string;
  state: "read" | "unread" | "done";
}

/**
 * The user keeps a session private from other sessions, or no longer. Only
 * the user: no agent hides a session or uncovers one.
 */
export interface SetPrivateCommand extends CommandBase {
  kind: "set-private";
  sessionId: string;
  private: boolean;
}

/**
 * The user parks a session ("not now") or unparks it. Only the user: agents
 * cannot park or unpark one.
 */
export interface SetParkedCommand extends CommandBase {
  kind: "set-parked";
  sessionId: string;
  parked: boolean;
  /**
   * Parks it for this many minutes, after which helm unparks it. Left out,
   * it stays parked until something new needs the user.
   */
  minutes?: number;
}

/** The user turns down a session's request to be archived. */
/**
 * The user marks a message in a session's log with a label (`pitch`, `plan`,
 * `done-when`, or their own), or with `op: "unmark"` takes the label's
 * current mark away. `seq` is the message's event; unused to unmark.
 */
export interface MarkMessageCommand extends CommandBase {
  kind: "mark-message";
  sessionId: string;
  label: string;
  op: "mark" | "unmark";
  seq?: number;
}

/** The user's decision on a marked pitch: approve it, or send it back. */
export interface DecideCommand extends CommandBase {
  kind: "decide";
  sessionId: string;
  /** The seq of the `helm.mark` decided on. */
  mark: number;
  verdict: "approve" | "revise";
  note?: string;
}

/**
 * The user keeps words of the agent's on a notes session's Keepers list
 * (`keepers.ts`): the words, and the event they were kept from, if any.
 */
export interface KeepCommand extends CommandBase {
  kind: "keep";
  sessionId: string;
  text: string;
  seq?: number;
}

/**
 * The user's go, from a pull request's row, for merging that one pull
 * request, or (`allow: false`) taking it back (`land-allow.ts`). Only the
 * user gives it: refused from a session, a token or helm.
 */
export interface AllowLandCommand extends CommandBase {
  kind: "allow-land";
  sessionId: string;
  /** `owner/name`. */
  repo: string;
  number: number;
  allow: boolean;
  /**
   * No other pull request of the session's has this number, so a card that
   * says "Merge PR #12" without its repository is this one's.
   */
  sole?: boolean;
}

/** The user takes a keeper off the list: the seq of its keep. */
export interface UnkeepCommand extends CommandBase {
  kind: "unkeep";
  sessionId: string;
  keeper: number;
}

/**
 * The user acknowledges the answer the turn ending at `answer` gave their
 * message, which takes its card off the overview. With `all`, every answer
 * up to it too (Got all). Their view only.
 */
export interface AckAnswerCommand extends CommandBase {
  kind: "ack-answer";
  sessionId: string;
  answer: number;
  all?: boolean;
}

/**
 * The user takes a mark off their overview, or with `dismissed: false` puts
 * it back. Their view only: the agent is not told.
 */
export interface DismissMarkCommand extends CommandBase {
  kind: "dismiss-mark";
  sessionId: string;
  /** The seq of the `helm.mark`. */
  mark: number;
  dismissed: boolean;
}

/**
 * The user settles an agent's assumption: locks it (a record, and a note to
 * the agent on helm's channel), or rejects it, once their message saying why
 * has been sent.
 */
export interface SettleAssumptionCommand extends CommandBase {
  kind: "settle-assumption";
  sessionId: string;
  /** Its id, `a1`, `a2`, … */
  assumption: string;
  /** `ack`: seen, with no opinion; the agent is told nothing. */
  verdict: "lock" | "reject" | "ack";
  note?: string;
}

/**
 * The user writes a session's goal on its overview. The agent is told on
 * helm's channel; an agent's later `set_goal` may refine it.
 */
export interface SetGoalCommand extends CommandBase {
  kind: "set-goal";
  sessionId: string;
  text: string;
}

/**
 * The user's Hand off on a session's proposed hand-off (`propose_handoff`):
 * the session it named is sent this one's original request, as the user's
 * words, and this one is archived. Only the user may issue it.
 */
export interface HandoffCommand extends CommandBase {
  kind: "handoff";
  sessionId: string;
}

/**
 * The user's Apply on a change to helm.config.json a session proposed
 * (`propose_config_change`): helm backs the file up into its data
 * directory, writes the change, tells the session "Applied" as the user's
 * words, and restarts to load it: once no session is mid-turn, or with
 * `now` at once. Only the user may issue it.
 */
export interface ApplyConfigCommand extends CommandBase {
  kind: "apply-config";
  sessionId: string;
  /** The proposal the user saw (`ConfigAsk.id`). */
  proposal: string;
  now?: boolean;
}

export interface DismissArchiveRequestCommand extends CommandBase {
  kind: "dismiss-archive-request";
  sessionId: string;
}

export interface AnswerOverageCommand extends CommandBase {
  kind: "answer-overage";
  sessionId: string;
  decision: "allow" | "deny";
}

/**
 * Lists a session under another group in the sidebar, or with `group` null
 * under its own repository again. Where its agent works does not change.
 */
export interface SetGroupCommand extends CommandBase {
  kind: "set-group";
  sessionId: string;
  /**
   * An existing group (another session's), or an absolute directory, which
   * stands for the repository it belongs to.
   */
  group: string | null;
}

/** Lets a session use helm's browser, or no longer. */
export interface SetBrowserCommand extends CommandBase {
  kind: "set-browser";
  sessionId: string;
  allowed: boolean;
}

/** Lets a session run commands on a linked machine, or no longer. */
export interface SetMachineCommand extends CommandBase {
  kind: "set-machine";
  sessionId: string;
  machine: string;
  allowed: boolean;
}

/**
 * A panel an agent shows the human is held as an act under this tool name:
 * helm's own, so no provider's tool shares it. See `docs/agent-panels.md`.
 */
export const PANEL_ACT = "helm.panel";
/**
 * A session's request to use helm's browser on named sites is held as an act
 * under this tool name, with `sites` and `why` as its input. See
 * `docs/browser.md`.
 */
export const BROWSER_ACT = "helm.browser";
export const PANEL_TITLE_MAX = 120;
export const PANEL_HTML_MAX = 256 * 1024;
/** The most a panel may send back, as JSON text. */
export const PANEL_DATA_MAX = 64 * 1024;
/** The most panels a session may have open for steering at once. */
export const OPEN_PANELS_MAX = 5;
/** How many of a panel's sends the page is given to show. */
export const PANEL_SENDS_KEPT = 20;

/** Something the human sent from an open panel. */
export interface PanelSend {
  /** JSON text the panel's script gave, if any. */
  data?: string;
  /** What the human typed in helm's box beside the panel. */
  note?: string;
  /** The page of a live panel it was sent from, when not its entry page. */
  page?: string;
  sentBy: string;
  sentAt: string;
}

/**
 * The files a panel is read from, when the agent gave paths in place of
 * inline text (`docs/agent-panels.md`, step 11). Whole paths, as named: the
 * rules are checked again at every read.
 */
export interface PanelSource {
  htmlPath?: string;
  dataPath?: string;
  /**
   * Why the newest read of each failed, so what is shown is what was read
   * before.
   */
  htmlStale?: string;
  dataStale?: string;
}

/**
 * A panel an agent left open for steering: the human sends from it as often
 * as they like, each send a message to the agent. Its html is served by
 * itself (`/panel/<id>`), never in this record.
 */
export interface OpenPanel {
  id: string;
  sessionId: string;
  title: string;
  /** Goes up each time the agent replaces the html. */
  revision: number;
  /** The newest JSON text the agent pushed to the running page, if any. */
  data?: string;
  /** Goes up each time the agent pushes data, so a repeat still arrives. */
  dataSeq: number;
  /** The newest sends, oldest first. */
  sends: PanelSend[];
  createdAt: string;
  /** When the agent last wrote to it: opened it, replaced it or pushed data. */
  updatedAt: string;
  /** It is the home of a repository; left out for an ordinary panel. */
  home?: PanelHome;
  /**
   * Its page or data is read from a file each time the page is served.
   * `entry` is the page's file name, when the page is: its directory is the
   * panel's root, and the page may go to other pages under it. `stale` says
   * why the newest read failed, when it did.
   */
  live?: { entry?: string; stale?: string };
}

/**
 * What makes an open panel a repository's home: the page the user reaches
 * from that repository's place in the sidebar, whichever session is open.
 * One per repository. See `docs/agent-panels.md`, step 8.
 */
export interface PanelHome {
  /** The repository: its owning session's `repoRoot` when it was set. */
  repo: string;
  /** The other session's home this one took the place of, if it did. */
  replaced?: { sessionId: string; title: string };
}

/** A repository's home, for a program that lists them. */
export interface ProjectHome {
  repo: string;
  /** The session that owns the panel, and takes what is sent from it. */
  sessionId: string;
  panelId: string;
  title: string;
  /** When its agent last wrote to it. */
  updatedAt: string;
}

/** The human sends from an open panel: data from it, words, or both. */
export interface PanelSendCommand extends CommandBase {
  kind: "panel-send";
  sessionId: string;
  panelId: string;
  data?: string;
  note?: string;
  /** The page of a live panel the frame showed, when not its entry page. */
  page?: string;
  /**
   * Sent by helm by itself, once the user's edits in a page that sends by
   * itself settled (docs/agent-panels.md, "Edits that send themselves"):
   * data alone, never words, and never a question's answer.
   */
  auto?: boolean;
}

/** The human closes an open panel. */
export interface PanelCloseCommand extends CommandBase {
  kind: "panel-close";
  sessionId: string;
  panelId: string;
}

/**
 * The human brings back the home of a repository that has none: the one
 * closed last, as it was, so a home closed by mistake is not lost.
 */
export interface HomeReopenCommand extends CommandBase {
  kind: "home-reopen";
  repo: string;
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
  /** For a panel: the JSON text its script sent, which the human confirmed. */
  panelData?: string;
  /**
   * With an allow of a Codex or Antigravity shell command: the user's
   * "Always allow…", a rule saved before the act is released
   * (`allow-rules.ts`). Only the user's own command can carry one.
   */
  allowRule?: { prefix: string; directory: string | null };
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

/** A steer typed into the claims view. Held until `reach` says which it is. */
export interface ClaimAddCommand extends CommandBase {
  kind: "claim-add";
  text: string;
  /** As written: `everywhere`, `repo:x, provider:y (when ...)`. */
  scope?: string;
  reach?: "inward" | "outward";
}

/** The human's decision about one claim. */
export interface ClaimUpdateCommand extends CommandBase {
  kind: "claim-update";
  claimId: string;
  action: ClaimAction;
  text?: string;
  scope?: string;
  load?: ClaimLoad;
  supersededBy?: string;
  note?: string;
  /** The human's word on whether the claim touches an outward act. */
  reach?: "inward" | "outward";
  /** For `set-aside`: a feature request, or a wish for a mechanism. */
  class?: ClaimClass;
}

/**
 * The human's answer to a question about claims: what happens to each claim
 * it is about. `option` only records which of the offered answers was
 * picked; its words are never made a claim.
 */
export interface ClaimAnswerCommand extends CommandBase {
  kind: "claim-answer";
  questionId: string;
  option?: number;
  decisions?: Decision[];
  /** Set the question aside without answering it. */
  dismiss?: boolean;
}

/** Takes an answer back: the claims go back to how they were before it. */
export interface ClaimReopenCommand extends CommandBase {
  kind: "claim-reopen";
  questionId: string;
}

/** States how one claim bears on another, or settles a proposed link. */
export interface ClaimLinkCommand extends CommandBase {
  kind: "claim-link";
  add?: { from: string; type: LinkType; target: string; why?: string };
  linkId?: number;
  state?: "confirmed" | "rejected";
}

/**
 * Something the human typed about a claim, a link, a group, a question or a
 * resolution. On a claim, a question or a resolution, with agents on, an
 * agent's reply is shown under it.
 */
export interface ClaimContextCommand extends CommandBase {
  kind: "claim-context";
  target: ContextNote["target"];
  text: string;
}

/** Yes or no to a model's wording of one claim's line. */
export interface ClaimWordingCommand extends CommandBase {
  kind: "claim-wording";
  wordingId: number;
  approve: boolean;
}

/** Yes or no to a change the gardener suggested. */
export interface ClaimProposalCommand extends CommandBase {
  kind: "claim-proposal";
  proposalId: number;
  accept: boolean;
}

/**
 * The human's press on a resolution an agent drafted: apply one alternative
 * whole, or set the resolution aside. `edits` are what they changed on the
 * card before pressing, and what each kept or new claim reaches.
 */
export interface ClaimResolveCommand extends CommandBase {
  kind: "claim-resolve";
  resolutionId: number;
  alternative?: number;
  edits?: {
    index: number;
    text?: string;
    scope?: string;
    reach?: "inward" | "outward";
  }[];
  /** Whether what they typed in its thread goes under the changed claims. */
  quotes?: boolean;
  dismiss?: boolean;
}

/** Switches the gardener's own runs on or off. */
export interface ClaimsGardenerCommand extends CommandBase {
  kind: "claims-gardener";
  on: boolean;
}

/** Loads the seed found in the data directory. Every claim comes in held. */
export interface ClaimsImportCommand extends CommandBase {
  kind: "claims-import";
}

/** Starts a claims run now instead of when it comes due. */
export interface ClaimsRunCommand extends CommandBase {
  kind: "claims-run";
  run: "extract" | "wording" | "garden";
}

export type ClaimsCommand =
  | ClaimAddCommand
  | ClaimUpdateCommand
  | ClaimAnswerCommand
  | ClaimReopenCommand
  | ClaimLinkCommand
  | ClaimContextCommand
  | ClaimWordingCommand
  | ClaimProposalCommand
  | ClaimResolveCommand
  | ClaimsGardenerCommand
  | ClaimsImportCommand
  | ClaimsRunCommand;

export const CLAIMS_COMMAND_KINDS: readonly ClaimsCommand["kind"][] = [
  "claim-add",
  "claim-update",
  "claim-answer",
  "claim-reopen",
  "claim-link",
  "claim-context",
  "claim-wording",
  "claim-proposal",
  "claim-resolve",
  "claims-gardener",
  "claims-import",
  "claims-run",
];

/** Something the human asked for. */
/**
 * Moves the changes found in helm's own checkout into worktrees of their
 * own, one per session that made them, and puts the checkout back on its
 * branch. Nothing is discarded.
 */
export interface RescueCheckoutCommand extends CommandBase {
  kind: "rescue-checkout";
}

/**
 * Runs a provider's own CLI update command (`claude update`), on the user's
 * tap, when its CLI was too old (docs/cli-update.md).
 */
export interface UpdateCliCommand extends CommandBase {
  kind: "update-cli";
  provider: ProviderId;
}

/**
 * The user's answer to a red CI card (docs/red-ci.md): `fix` starts the
 * fixer, and is the user's approval of its outward acts for this break;
 * `not-now` hides the break; `off` and `on` turn the watch off or back on
 * for the repository.
 */
export interface RedCiCommand extends CommandBase {
  kind: "red-ci";
  /** `owner/name`. */
  repo: string;
  action: "fix" | "not-now" | "off" | "on";
}

/**
 * The user's word on the idle sweep (docs/idle-sweep.md): `run` sweeps now;
 * `undo` brings back a session it archived, `archive` and `keep` answer a
 * session it asks about, by `target`; `clear` puts its item away.
 */
export interface IdleSweepCommand extends CommandBase {
  kind: "idle-sweep";
  action: "run" | "undo" | "archive" | "keep" | "clear";
  /** The session a row is about. */
  target?: string;
}

/** What one session's processes use, from the load watch (`load.ts`). */
export interface SessionLoad {
  sessionId: string;
  /** Percent of one core, its agent process and everything under it. */
  cpu: number;
  /** Resident memory, KiB. */
  rss: number;
  /** What uses the most of it, short: "pytest", "deno test". */
  label?: string;
  /** That command line, cut short. */
  command?: string;
  /** How long that has run, in seconds. */
  seconds?: number;
  /** Over the threshold for long enough to show. */
  heavy: boolean;
}

/** What helm and its sessions use of the CPU, most first. */
export interface LoadStatus {
  helm: { cpu: number; rss: number };
  sessions: SessionLoad[];
}

/** What a remote machine's watch command can report (`cpu-watch.ts`). */
export type RemoteMetricKey = "cpu" | "mem" | "io";

/** How bad a value is: under `warn`, from `warn`, from `crit`. */
export type RemoteLevel = "ok" | "warn" | "crit";

/** One metric of a remote machine, for its sparkline. */
export interface RemoteMetric {
  key: RemoteMetricKey;
  /** "cpu", "mem", "io": shown on the chip. */
  label: string;
  /** "CPU busy", "Memory pressure", "Disk latency": shown on hover. */
  name: string;
  unit: "%" | "ms";
  /** One per minute of the last half hour, oldest first; null for none. */
  points: (number | null)[];
  /** The latest value, or null when there is none fresh. */
  current: number | null;
  /** Over the half hour kept. */
  min: number | null;
  max: number | null;
  /** Amber from this, red from `crit`. */
  warn: number;
  crit: number;
  /** The sparkline's top: values over it are drawn at it. */
  top: number;
  /** At or over `crit` for the whole of the span it must hold. */
  hot: boolean;
}

/**
 * A remote machine, for its sparkline chip (`cpu-watch.ts`): each metric its
 * command reports, in a fixed order (CPU, memory pressure, disk latency).
 */
export interface RemoteCpuStatus {
  name: string;
  /** Those the command has reported in the half hour kept. */
  metrics: RemoteMetric[];
  /** When the latest sample came (ms). */
  lastAt: number | null;
  /** A metric is hot. */
  hot: boolean;
  /**
   * Why there is no data: "exited 1: ERROR: ...", "silent for 2 min". Only
   * while there is no fresh sample.
   */
  error?: string;
  /**
   * The command's stderr says a sign-in is needed (`signInFix` in
   * cpu-watch.ts): what to run, "gcloud auth login", or "" for a sign-in
   * with no known command.
   */
  signIn?: string;
  /** The last lines the command wrote to stderr, when it last ended. */
  stderr?: string[];
}

/** Quiet mode as the pages are told it (docs/quiet.md). */
export interface QuietStatus {
  /** The user's demo, while it holds. */
  demo: {
    /** When the user said it ends (ms). */
    until: number;
    /** When it ends by itself: `until` and the grace (ms). */
    endsAt: number;
    since: number;
    setBy: string;
  } | null;
  /** The battery is low and not charging: its percentage. */
  lowBattery: number | null;
  /** Builds and test runs suspended for the demo, one per build. */
  held?: { sessionId: string; what: string }[];
}

/** Keep awake as the pages are told it (src/host/keep-awake.ts). */
export interface KeepAwakeStatus {
  /** The user's switch. */
  on: boolean;
  /** helm holds the Mac awake now. */
  holding: boolean;
  /** The hold keeps the display on too, for an agent's browser work. */
  display?: boolean;
  /** The screen is locked now; null if unread. */
  locked?: boolean | null;
  /** Why, or why not, in one line: "Keeping awake: 3 agents working · …". */
  line: string;
  /** The sidebar's terse label while holding: "Awake · 3 working". */
  short?: string;
}

/**
 * The user names this helm, gives it a mark or a colour, from the page
 * (`src/shared/instance.ts`); all empty goes back to the config's. Belongs to
 * no session.
 */
export interface SetInstanceCommand extends CommandBase {
  kind: "set-instance";
  name: string | null;
  mark: string | null;
  color: string | null;
}

/** The user turns keep awake on or off. Belongs to no session. */
export interface SetKeepAwakeCommand extends CommandBase {
  kind: "set-keep-awake";
  on: boolean;
}

/**
 * The user starts a demo's quiet, moves its end, or (`until` null) ends it
 * (docs/quiet.md). Belongs to no session.
 */
export interface SetQuietCommand extends CommandBase {
  kind: "set-quiet";
  /** When it ends (ms since the epoch); null ends it now. */
  until: number | null;
}

/** A workflow red on a repository's default branch, by its newest run. */
export interface RedCiWorkflow {
  name: string;
  url: string;
}

/**
 * Who helm found on a red main before asking the user (docs/red-ci.md):
 * one of the user's sessions, or someone on GitHub, by their pull request.
 */
export interface RedCiOwner {
  /** One of the user's live sessions. */
  session?: { id: string; title: string };
  /** Someone else, by GitHub login. */
  login?: string;
  /** The pull request that fixes it, if there is one yet. */
  pr?: { number: number; url: string };
  /** That PR merged into main: the break waits on its CI, not on anyone. */
  landed?: boolean;
  /** Its claim on the team's tracker, by link (`redCi.claimCheck`). */
  claim?: string;
}

/**
 * A red default branch, for the sidebar. `red`: offered, no one on it,
 * waiting on the user. `owned`: offered, but `owner` is on it, so it is a
 * quiet line. `fixing`: a fixer holds it. `claimed`: the fixer found
 * someone else on it, as `claim` says.
 */
export interface RedCiCard {
  /** `owner/name`. */
  repo: string;
  state: "red" | "owned" | "fixing" | "claimed";
  workflows: RedCiWorkflow[];
  /** The first red commit. */
  sha: string;
  /** When its first red run started. */
  since: string;
  fixer?: { id: string; title: string };
  claim?: string;
  owner?: RedCiOwner;
}

/** The red CI watch's cards, and the repositories the user turned off. */
export interface RedCiStatus {
  cards: RedCiCard[];
  /** Turned off from a card, by `owner/name` and primary checkout. */
  off: { repo: string; root: string }[];
}

/**
 * Asks a profile's provider again whether it is signed in, and for its
 * limits: after the human signed in, or to see figures before any session
 * has run there. Spends no quota.
 */
export interface CheckProfileCommand extends CommandBase {
  kind: "check-profile";
  profile: string;
}

/**
 * Spends one of an account's usage-limit resets, through its provider's own
 * interface (docs/limit-resets.md). Only the human's own command can, and
 * only where the provider offers a way (Codex). `key` names the attempt, so
 * a retry of it cannot spend twice.
 */
export interface UseResetCommand extends CommandBase {
  kind: "use-reset";
  profile: string;
  /** The offer's id, as the page showed it; null for the provider's pick. */
  offerId: string | null;
  key: string;
}

/**
 * Lets every session a usage limit paused on an account fall due now, a few
 * at a time as at a reset: for after the user spent a reset in the
 * provider's own CLI. Only the human's own command can.
 */
export interface ResumeLimitQueueCommand extends CommandBase {
  kind: "resume-limit-queue";
  profile: string;
}

/**
 * Pauses a profile (an account), or makes it active again. Paused, nothing
 * new goes there unasked: no default or least-used pick takes it, and a bus
 * child lands on it only when its provider has no active account left, the
 * agent named the provider, and the user then says yes. The human can still
 * choose it by hand, and sessions running there go on. Only the human's own
 * command can.
 */
export interface SetProfilePausedCommand extends CommandBase {
  kind: "set-profile-paused";
  profile: string;
  paused: boolean;
}

/**
 * Whether the new-session form starts a repository's sessions in a new
 * linked worktree by default. `repoRoot` is its primary checkout. Only the
 * human's own command can.
 */
export interface SetRepoWorktreeCommand extends CommandBase {
  kind: "set-repo-worktree";
  repoRoot: string;
  worktree: boolean;
}

/**
 * What a repository holds: code, or notes and ideas (`SessionRecord.kind`).
 * `repoRoot` is its primary checkout. Only the human's own command can.
 */
export interface SetRepoKindCommand extends CommandBase {
  kind: "set-repo-kind";
  repoRoot: string;
  repoKind: "code" | "notes";
}

/**
 * What kind one session is (`kinds.ts`), over its repository's: code, notes
 * or a question. Only the human's own command can; the agent has its tool.
 */
export interface SetSessionKindCommand extends CommandBase {
  kind: "set-session-kind";
  sessionId: string;
  sessionKind: "code" | "notes" | "question";
}

/**
 * The user adds a dream (no `dreamId`) or edits one: only the fields named
 * change, and `status` moves it (accepting a proposal is `open`). Only the
 * user's own command can (docs/spare-quota.md).
 */
export interface SaveDreamCommand extends CommandBase {
  kind: "save-dream";
  dreamId?: string;
  fields: Record<string, unknown>;
  status?: string;
}

/** The user removes one of their allow rules (`allow-rules.ts`). */
export interface RemoveAllowRuleCommand extends CommandBase {
  kind: "remove-allow-rule";
  ruleId: string;
}

/** The user's order for dreams: the ids given first, in that order. */
export interface RankDreamsCommand extends CommandBase {
  kind: "rank-dreams";
  order: string[];
}

/**
 * The user's batch start (docs/session-groups.md §3): a team, and its
 * sessions, up to `concurrent` at once and the rest queued.
 */
export interface StartTeamCommand extends CommandBase {
  kind: "start-team";
  title: string;
  concurrent: number;
  starts: TeamStart[];
}

/**
 * The user's word on a spare-quota offer (docs/spare-quota.md §3½): start
 * the ticked dreams, not now (for that window), never for the account, or
 * offer again.
 */
export interface SpareOfferCommand extends CommandBase {
  kind: "spare-offer";
  action: "start" | "snooze" | "never" | "allow";
  profile: string;
  window?: "five_hour" | "seven_day";
  /** With `start`: the ticked dreams, each bonus only unless `keepGoing`. */
  items?: { id: string; keepGoing?: boolean }[];
}

/** The user's word on a team: from its row's menu. */
export interface TeamCommand extends CommandBase {
  kind: "team";
  teamId: string;
  action: "stop" | "resume" | "archive-finished" | "ungroup";
}

/**
 * The user keeps a root and its family on its account (until a time), or
 * lets it go: `until` undefined unpins it.
 */
export interface SetPinCommand extends CommandBase {
  kind: "set-pin";
  sessionId: string;
  pinned: boolean;
  until?: number | null;
}

/** The user sets when a root is wrapped up and held, or clears it. */
export interface SetDeadlineCommand extends CommandBase {
  kind: "set-deadline";
  sessionId: string;
  at: number | null;
  /**
   * In place of `at`: hold it at its account's next reset of this window
   * (true: the one that resets soonest).
   */
  reset?: ResetWindow | true;
}

/**
 * The user's "Spend it": starts a spare-quota run on an account whose quota
 * would go unused at its reset (docs/spare-quota.md, §5).
 */
export interface SpendSpareCommand extends CommandBase {
  kind: "spend-spare";
  profile: string;
}

/**
 * The user's "Something happened": find the session that should hear the
 * news, or propose a new one (route.ts). It only answers: the user sends.
 */
export interface RouteCommand extends CommandBase {
  kind: "route";
  text: string;
  /** The names of files the user attached; the files stay with the page. */
  files?: string[];
}

/** The user's switch: helm starts spare-quota runs by itself, or not. */
export interface SetSpareAutoCommand extends CommandBase {
  kind: "set-spare-auto";
  on: boolean;
}

export type Command =
  | StartCommand
  | StartTeamCommand
  | SpareOfferCommand
  | TeamCommand
  | SetPinCommand
  | SetDeadlineCommand
  | RemoveAllowRuleCommand
  | SpendSpareCommand
  | SetSpareAutoCommand
  | RouteCommand
  | SaveDreamCommand
  | RankDreamsCommand
  | SetProfilePausedCommand
  | SetRepoWorktreeCommand
  | SetRepoKindCommand
  | SetSessionKindCommand
  | RescueCheckoutCommand
  | UpdateCliCommand
  | CheckProfileCommand
  | UseResetCommand
  | ResumeLimitQueueCommand
  | SaveTemplateCommand
  | DeleteTemplateCommand
  | AcceptSuggestionCommand
  | DismissSuggestionCommand
  | SuggestTemplatesCommand
  | PromptCommand
  | FeedbackCommand
  | InterruptCommand
  | RenameCommand
  | SetModeCommand
  | SetModelCommand
  | ArchiveCommand
  | DetachSessionCommand
  | RefillBusBudgetCommand
  | AnswerBurnCommand
  | RedirectBurnCommand
  | VetBusMessageCommand
  | MoveCommand
  | SetGroupCommand
  | SetReadCommand
  | AwaitingReplyCommand
  | VisitCommand
  | SetParkedCommand
  | SetPrivateCommand
  | WaitCommand
  | SetMachineCommand
  | SetBrowserCommand
  | ClearSubagentsCommand
  | MessageSubagentCommand
  | StopSubagentCommand
  | PromoteSubagentCommand
  | AnswerHeldActCommand
  | PanelSendCommand
  | PanelCloseCommand
  | HomeReopenCommand
  | AnswerOverageCommand
  | DismissArchiveRequestCommand
  | HandoffCommand
  | ApplyConfigCommand
  | MarkMessageCommand
  | DecideCommand
  | DismissMarkCommand
  | AckAnswerCommand
  | KeepCommand
  | UnkeepCommand
  | AllowLandCommand
  | SettleAssumptionCommand
  | SetGoalCommand
  | RedCiCommand
  | IdleSweepCommand
  | SetQuietCommand
  | SetKeepAwakeCommand
  | SetInstanceCommand
  | ClaimsCommand;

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

/** One kind of usage-limit reset a provider granted an account. */
export interface ResetOffer {
  /** The provider's id for it, to spend it by; null when it gave none. */
  id: string | null;
  /** What it is, in the provider's words: "Full reset", "weekly". */
  label: string;
  description: string | null;
  /** How many of it are left. */
  count: number;
  /** ISO. Null when it does not expire, or the provider did not say. */
  expiresAt: string | null;
  /** The provider is spending it now. */
  pending?: true;
  /** Why it cannot be used now, in the provider's words. */
  blocked?: string;
}

/** The resets a provider's usage answer reports (src/host/resets.ts). */
export interface ReportedResets {
  /** How many resets in all. */
  available: number;
  /** Each kind, the soonest to expire first. */
  offers: ResetOffer[];
  /**
   * The provider's own block, as JSON cut short, where helm reads a shape
   * it has not seen filled in (Claude, Antigravity).
   */
  raw?: string;
}

/** The newest spend of a reset on an account, from helm's record of them. */
export interface ResetSpend {
  /** ISO. */
  at: string;
  /** `reset`, `nothingToReset`, `noCredit`, `alreadyRedeemed`, `unknown`. */
  outcome: string;
  /** The reset's label, as it was offered. */
  label: string | null;
}

/** An account's usage-limit resets, as the page shows them. */
export interface ProfileResets extends ReportedResets {
  /** helm can spend one by itself; else the user does, in the provider's CLI. */
  spendable: boolean;
  /** The newest spend helm made there. */
  last?: ResetSpend;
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
  /**
   * How fast it is being used, in fraction of the window an hour, as the
   * forecast estimates it (docs/quota-forecast.md): the weekly window's over
   * the last day, a 5-hour window's over the last 45 minutes. Only for those
   * windows, and only once there is anything to go on.
   */
  rate?: number | null;
  /**
   * What may be spent of it before its reset, in fraction of the window,
   * keeping back what the user's worst rush could need
   * (docs/spare-quota.md). Only for an everyday account's 5-hour and weekly
   * windows, and null with too little history.
   */
  spendable?: number | null;
}

/** A usage figure as it was at one time, kept for the forecast. */
export interface LimitSample {
  profile: string;
  window: string;
  utilization: number;
  /** Seconds since the epoch. */
  resetsAt: number | null;
  /** Milliseconds since the epoch. */
  at: number;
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
  /**
   * Whether the profile is signed in, as its provider reports it. False only
   * when the provider says plainly that it is not; left out or null when it
   * cannot tell.
   */
  signedIn?: boolean | null;
}

/** One provider a session can run on, and the choices it offers. */
export interface ProviderDescription {
  id: ProviderId;
  /** How the page names it: `Claude`, `Codex`. */
  label: string;
  /** Its agent, where the page says what that does: `Claude Code`. */
  agent: string;
  version: string | null;
  /** Its configuration directories, each its own login. */
  profiles: string[];
  defaultProfile: string;
  /**
   * Those of `profiles` kept in reserve: never chosen for the human, and
   * used only once the human has agreed.
   */
  reserveProfiles: string[];
  modes: ModeDescription[];
  defaultMode: string;
  /** Whether helm's per-session sandbox switch applies. */
  sandbox: boolean;
  /** What confines its commands, where that switch does not apply. */
  confinement?: string;
  /** Whether a session moved to another directory goes on as it is there. */
  resumesElsewhere: boolean;
  /**
   * Whether a session moved between this provider's profiles keeps the
   * provider's own transcript, and so its memory.
   */
  carriesTranscript: boolean;
  /** Whether its sessions can be let use linked machines. */
  usesMachines?: boolean;
  /**
   * Those of `profiles` the user paused: never picked unasked (see
   * `SetProfilePausedCommand`). Left out when none.
   */
  pausedProfiles?: string[];
}

/** The user has helm's browser in their hands, from a view of theirs. */
export interface BrowserHold {
  /** The authorized user (a Tailscale login, or "local"). */
  by: string;
  since: number;
  /** The session it set aside, if one held the browser. */
  session: string | null;
}

export interface HostDescription {
  /** Whether this helm has a browser to let sessions use. */
  browser?: boolean;
  /** The user's take-over of the browser, if there is one. */
  browserHold?: BrowserHold;
  /** Whether the config's indicator names a key command (Status light key). */
  indicatorKey?: boolean;
  /** In the order the page offers them; the first is the default. */
  providers: ProviderDescription[];
  /** The models each profile's login may use, once its provider has said. */
  models: Record<string, ModelDescription[]>;
  /** The login each profile is signed in to, once its provider has said. */
  accounts: Record<string, ProfileAccount>;
  /**
   * The profiles whose provider says they are not signed in: at a check of
   * the profile, or when a session on it was refused for its login.
   */
  signedOut: string[];
  /**
   * The usage-limit resets each profile's account holds, or the newest
   * spend there: only profiles with either (docs/limit-resets.md).
   */
  resets?: Record<string, ProfileResets>;
  /**
   * The email to sign each profile in with, for its sign-in prompt: the one
   * it was last seen signed in to, else the config's `profileEmails`. Left
   * out, none known.
   */
  signInEmails?: Record<string, string>;
  defaultSandbox: boolean;
  /**
   * Folders offered for a new session, most recently used first: the
   * repositories sessions ran in, by their primary checkouts, never a
   * linked worktree.
   */
  recentDirectories: string[];
  /**
   * Old paths sessions ran in that are now symlinks to another folder (a
   * repository renamed, its old name left as a link), each with its real
   * path: so the page shows a directory it kept under its new name.
   */
  directoryAliases?: Record<string, string>;
  /** The other Macs linked to this helm; left out when none. */
  machines?: MachineDescription[];
  /**
   * Patterns for the models the page marks top tier, when the config sets
   * them; left out, the page's own defaults.
   */
  topTierModels?: string[];
  /** Profiles the config pins to a colour, 0 to 7; left out, none. */
  profileColors?: Record<string, number>;
  /** What is out of place in helm's own checkout; left out when nothing. */
  checkout?: CheckoutReport;
  /** Providers whose CLI sessions wait on being updated; left out, none. */
  cli?: CliAlert[];
  /** Saved starts for a new session, by name. */
  templates: SessionTemplate[];
  /** The dreams, the backlog spare quota is spent on. */
  dreams: Dream[];
  /** The user's allow rules for Codex and Antigravity shell commands. */
  allowRules: AllowRule[];
  /** The home directory `~` names on this machine, for a rule's `cd ~/…`. */
  homeDir?: string;
  /** The latest spare-quota runs, newest first. */
  spareRuns: SpareRun[];
  /** The user's switch: helm starts runs by itself. */
  spareAuto: boolean;
  /** Teams with a member or a start left (docs/session-groups.md §3). */
  teams: Team[];
  /** Spare-quota offers now (docs/spare-quota.md §3½). */
  spareOffers: SpareOffer[];
  /** Accounts the user said not to offer for. */
  spareOfferNever: string[];
  suggestions: TemplateSuggestions;
  /** Red default branches, and repositories the watch is off for. */
  redCi: RedCiStatus;
  /** The idle sweep's item in Needs you, and when it last ran. */
  idleSweep: IdleSweepStatus;
  /** Quiet mode: a demo, a low battery, or neither. */
  quiet: QuietStatus;
  /** Keep awake, on a helm that can hold the Mac awake. */
  keepAwake?: KeepAwakeStatus;
  /** This helm's name, mark and colour; left out when none is set. */
  instance?: InstanceIdentity;
  /** Per-workspace concurrency and headroom policies, when configured. */
  workspaces?: Record<string, WorkspacePolicy>;
  /** What helm and its sessions use of the CPU. */
  load?: LoadStatus;
  /** The remote machines' CPU (`cpuWatch` in config); left out, none. */
  remoteCpu?: RemoteCpuStatus[];
}

/** A file out of place in helm's checkout, and who seems to have put it there. */
export interface CheckoutReportFile {
  /** Relative to the checkout. */
  path: string;
  /** git's two-letter status. */
  status: string;
  /** The session whose tool calls last named it, as far as the log shows. */
  sessionId: string | null;
}

/**
 * helm's own checkout is not clean on its branch: something worked in it
 * rather than in a linked worktree.
 */
export interface CheckoutReport {
  dir: string;
  /** The branch checked out, or null when detached. */
  branch: string | null;
  /** The branch it should be on. */
  home: string;
  files: CheckoutReportFile[];
  /** The sessions files are put down to, with their titles. */
  sessions: { id: string; title: string }[];
  /**
   * Commits on origin's main the checkout lacks, which helm cannot
   * fast-forward onto while it is out of place. Left out when none.
   */
  upstreamBehind?: number;
}

/** What the new-session form needs to know about a directory. */
export interface DirectoryInfo {
  /** The real path. */
  dir: string;
  /** The repository's primary checkout, when it is in one. */
  repoRoot: string | null;
  /** Whether it is the top of a repository's primary checkout. */
  primary: boolean;
  /** Whether it is helm's own checkout, or inside it. */
  helm: boolean;
  /**
   * Whether it is in a linked worktree, whose repository is `repoRoot`. The
   * form offers the repository instead.
   */
  linkedWorktree: boolean;
  /** Linked worktrees there would go beside these. */
  worktreePlace: string | null;
  /**
   * Whether the form ticks "New worktree" there before the user does: in
   * helm's own checkout always; else as the user set it for the repository
   * (`SetRepoWorktreeCommand`, then `repos` in the config); else in a
   * repository's top folder.
   */
  worktreeDefault: boolean;
  /** "notes" in a repository of notes and ideas; left out for code. */
  kind?: "notes";
}

export type HostNotification =
  | { type: "session"; session: SessionRecord }
  | { type: "event"; event: EventRecord }
  | { type: "held"; sessionId: string; held: HeldAct[] }
  /** A session's open panels, all of them, whenever one changes. */
  | { type: "panels"; sessionId: string; panels: OpenPanel[] }
  | { type: "limits"; limits: ProfileLimit[] }
  | { type: "models"; profile: string; models: ModelDescription[] }
  | { type: "machines"; machines: MachineDescription[] }
  /** The user took helm's browser over, or it ended. */
  | { type: "browser-hold"; hold: BrowserHold | null }
  | { type: "account"; profile: string; account: ProfileAccount }
  /** A profile was found signed out, or signed in again. */
  | { type: "login"; profile: string; signedIn: boolean }
  /** A profile's usage-limit resets changed; null when it has none. */
  | { type: "resets"; profile: string; resets: ProfileResets | null }
  /** The profiles the user paused changed; here they all are. */
  | { type: "paused"; profiles: string[] }
  | { type: "claims"; summary: ClaimsSummary }
  | { type: "checkout"; checkout: CheckoutReport | null }
  | { type: "cli"; cli: CliAlert[] }
  /** The overviews of these sessions changed: each named, and those above. */
  | { type: "overview"; sessionIds: string[] }
  | { type: "templates"; templates: SessionTemplate[] }
  /** The dreams changed; here they all are. */
  | { type: "dreams"; dreams: Dream[] }
  /** The allow rules changed; here they all are. */
  | { type: "allow-rules"; rules: AllowRule[] }
  /** A spare-quota run started, moved on or ended; here are the latest. */
  | { type: "spare-runs"; runs: SpareRun[]; auto: boolean }
  /** Teams changed; here are the live ones. */
  | { type: "teams"; teams: Team[] }
  /** The spare-quota offers changed. */
  | { type: "spare-offers"; offers: SpareOffer[]; never: string[] }
  | { type: "template-suggestions"; suggestions: TemplateSuggestions }
  | { type: "red-ci"; redCi: RedCiStatus }
  | { type: "idle-sweep"; idleSweep: IdleSweepStatus }
  | { type: "quiet"; quiet: QuietStatus }
  | { type: "keep-awake"; keepAwake: KeepAwakeStatus }
  /** This helm's name, mark or colour changed; `{}` for none. */
  | { type: "instance"; instance: InstanceIdentity }
  | { type: "load"; load: LoadStatus }
  | { type: "remote-cpu"; remotes: RemoteCpuStatus[] };

export interface EventPage {
  events: EventRecord[];
  /** Whether events older than the page's first remain. */
  hasMoreBefore: boolean;
}

/** The whole surface the web server may use. */
export interface HostApi {
  describe(): HostDescription;
  /** This helm's name, mark and colour; `{}` for none. */
  instance(): InstanceIdentity;
  listSessions(filter?: SessionFilter): SessionRecord[];
  /** Unified Needs-you items waiting on the human, optionally filtered by workspace. */
  needs(filter?: SessionFilter): NeedItem[];
  execute(command: Command): Promise<Receipt>;
  /**
   * Everything after `afterSeq`, in order. Streaming deltas a later complete
   * message has replaced are not among them: the log deletes them when that
   * message is appended.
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
  /** Every session's open panels. */
  openPanels(): OpenPanel[];
  /**
   * Each repository's home: the open panel a session that is not archived
   * marked as one. At most one per repository.
   */
  homes(filter?: SessionFilter): ProjectHome[];
  /**
   * The html of a panel that is on show: one waiting as a held act, or one
   * open for steering. Undefined once it is answered or closed.
   */
  panelHtml(id: string): string | undefined;
  /**
   * The html to serve for a panel on show. A panel read from a file is read
   * again, and `page` names another page under its root; undefined for a
   * page that may not be served, as for a panel no longer on show.
   */
  panelPage(id: string, page?: string): Promise<string | undefined>;
  /**
   * The user's own view of helm's browser: frames of its tab, and their
   * mouse and keys sent to it. Undefined when this helm has no browser.
   */
  browserView(): BrowserView | undefined;
  limits(): ProfileLimit[];
  /** Where each provider's quota went over the last day (docs/spend.md). */
  burn(): BurnReport;
  /**
   * The status light's key, from the indicator's key command, with what the
   * light shows now (`src/shared/indicator-key.ts`). Throws, saying why.
   */
  indicatorKey(): Promise<IndicatorKey>;
  /**
   * A page came to the front: look at origin's main now, so an update that
   * landed elsewhere shows at once. Throttled; does nothing when off.
   */
  lookUpstream(): void;
  /**
   * What the session's agent showed the user to look at, derived from its
   * log and its panels. Undefined for a session that does not exist.
   */
  artifacts(sessionId: string): SessionArtifacts | undefined;
  /**
   * A panel's page to view again read-only, helm's own page only, with no
   * sends: the one a closed panel last showed, or with `version` a kept
   * version of an open or closed panel's page. Undefined otherwise.
   */
  pastPanelHtml(id: string, version?: number): Promise<string | undefined>;
  /**
   * What the details rail shows beyond the session's record. A recent answer
   * is reused unless `fresh`. Undefined for a session that does not exist.
   */
  sessionDetails(
    sessionId: string,
    fresh?: boolean,
  ): Promise<SessionDetails | undefined>;
  /**
   * The session at a glance, with its family below it. Undefined for a
   * session that does not exist. A change is announced by an `overview`
   * notification naming the sessions whose overviews it touches.
   */
  sessionOverview(sessionId: string): SessionOverview | undefined;
  /**
   * A page of the session's past answers, the newest `limit` older than the
   * turn end `before` (or the newest of all). Undefined for a session that
   * does not exist.
   */
  answerHistory(
    sessionId: string,
    before?: number,
    limit?: number,
  ): AnswerPage | undefined;
  /**
   * Where the session and its family stand in git, looked up now. A recent
   * answer is reused unless `fresh`.
   */
  familyLanding(
    sessionId: string,
    fresh?: boolean,
  ): Promise<FamilyLanding | undefined>;
  /** What a page shows of claims before it is asked to show them all. */
  claimsSummary(): ClaimsSummary;
  /**
   * The claims, their links, questions and instructions. With a claim's id,
   * that claim's whole record as well.
   */
  claims(claimId?: string): ClaimsSnapshot;
  /**
   * What the new-session form shows for a directory typed in. Undefined
   * when it is not a directory.
   */
  directoryInfo(dir: string): DirectoryInfo | undefined;
  /**
   * Folders a directory being typed in the new-session form could mean: what
   * is under it, or near matches for one that is not there.
   */
  folderSuggestions(typed: string): string[];
  /**
   * Opens the Mac's own folder dialog, at `near` when that is a folder, and
   * gives the folder the user chose, or null. Only for a page on this Mac,
   * and only when the user asks: the dialog opens on this Mac's screen.
   */
  chooseFolder(near?: string): Promise<string | null>;
  /**
   * An image attached to a message, by the `ref` its prompt event gives, for
   * the page to show. Undefined for anything else.
   */
  attachedImage(
    ref: string,
  ): { data: Uint8Array<ArrayBuffer>; type: string } | undefined;
  /**
   * An image an agent's message names by its absolute path, for the page to
   * show: only from a directory the session, its repository or a child of it
   * works in, or helm's attachments. Undefined for anything else.
   */
  localImage(
    sessionId: string,
    path: string,
  ): { data: Uint8Array<ArrayBuffer>; type: string } | undefined;
  /**
   * A file for an HTML page an agent's message names, or the page itself,
   * by absolute path: by the rule in `local-files.ts`. Undefined otherwise.
   */
  localFile(
    sessionId: string,
    path: string,
  ): Promise<{ data: Uint8Array<ArrayBuffer>; type: string } | undefined>;
  /**
   * A media file a panel's page shows by path, opened: only for a panel on
   * show, from where its session works or its repository, and only media by
   * its own bytes (`panel-media.ts`). The caller closes it. Undefined
   * otherwise, whatever the reason.
   */
  panelMedia(
    panelId: string,
    path: string,
  ): Promise<PanelMediaFile | undefined>;
  /**
   * A file a panel's page reads by path, opened: only for a panel on show,
   * only under what its agent declared for it, inside where its session
   * works, and only a kind on the list (`panel-files.ts`). The caller closes
   * it. Undefined otherwise, whatever the reason.
   */
  panelFile(
    panelId: string,
    path: string,
  ): Promise<PanelMediaFile | undefined>;
  /** Whether a panel on show has files declared for its page to read. */
  panelReads(panelId: string): boolean;
  /**
   * Why a panel on show's page could not show the media `path` names, in
   * words (`mediaRefusalText`), or undefined where it would be served or
   * the panel is not on show. Said only to that panel's own page, and kept
   * to tell its agent once, with what is next sent from the panel.
   */
  panelMediaMissing(panelId: string, path: string): Promise<string | undefined>;
  /**
   * The directory, whole, of a live panel's page (`page` under its root,
   * else its entry): where a plain relative `<img src>` in it is taken
   * from. Undefined for a page given inline.
   */
  panelPageDir(panelId: string, page?: string): string | undefined;
  /**
   * A model, or a file it names beside it, for helm's own viewer of a model
   * a session's message names (`model-paths.ts`): under `directory`, inside
   * where the session works, models and textures only. Undefined otherwise.
   */
  modelFile(
    sessionId: string,
    path: string,
    directory: string,
  ): Promise<PanelMediaFile | undefined>;
  subscribe(listener: (notification: HostNotification) => void): () => void;
  stop(): Promise<void>;
}

/**
 * Why helm holds what would start a session's next turn (`Bus.heldReason`):
 * an Update when idle draining, quiet mode, the family's turns spent or the
 * burn watch, spending usage credits, or something above it archived.
 */
export type HeldReason =
  | "draining"
  | "quiet"
  | "parked"
  | "overage"
  | "archived";

/** A hold as the page says it: a short label, and a sentence on what clears it. */
export const HELD_WHY: Record<HeldReason, { short: string; text: string }> = {
  draining: {
    short: "Held for update",
    text: "Held: helm restarts onto an update once running turns finish, " +
      "and starts no new work until then; this starts after the restart, " +
      "or now if you send it a message.",
  },
  quiet: {
    short: "Held for quiet",
    text: "Held: quiet mode holds new work; this starts when it ends, " +
      "or now if you send it a message.",
  },
  parked: {
    short: "Held: turns spent",
    text: "Held: this family has spent its turns without you, or helm's " +
      "burn watch paused it; it starts once you look in and let it go.",
  },
  overage: {
    short: "Held: usage credits",
    text: "Held: stopped for spending usage credits; it starts when you " +
      "answer.",
  },
  archived: {
    short: "Held: above archived",
    text: "Held: a session above it was archived, so its message waits.",
  },
};
