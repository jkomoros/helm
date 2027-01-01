/**
 * The agent host's durable state, in one SQLite file: sessions, each
 * session's append-only event log, the commands the human issued, the receipt
 * for each command, held acts, and the newest usage limits per profile.
 */

import { basename } from "node:path";
import type { AllowRule } from "./allow-rules.ts";
import type { Dream } from "./dreams.ts";
import { copyDatabase } from "./store-copy.ts";
import {
  backup,
  DatabaseSync,
  type SQLInputValue,
  type StatementSync,
} from "node:sqlite";
import {
  ACP_USAGE_KIND,
  CLAUDE_COMPACT_KIND,
  CLAUDE_USAGE_KIND,
  CLAUDE_WINDOW_KIND,
  CODEX_ITEM_KIND,
  CODEX_USAGE_KIND,
} from "./context.ts";
import {
  ATTENTION_FOLD,
  type AttentionFold,
  BURN_FOLD,
  type BurnFoldState,
  BUS_VETS_FOLD,
  foldApprovals,
  type FoldLog,
  Folds,
  STORE_FOLDS,
  UNDELIVERED_BUS_FOLD,
} from "./folds.ts";
import { DELTA_KIND, DELTA_SUPERSEDING_KINDS } from "./normalize.ts";
import { spokenText } from "./dialect.ts";
import type { WatchEntry } from "./lifecycle-watch.ts";
import {
  type ApprovalAsk,
  type ArchiveRequest,
  type ArtifactVersionRow,
  type BrowserHandOver,
  type Command,
  DEFAULT_WORKSPACE,
  type EventPage,
  type EventRecord,
  type HeldAct,
  type HeldActStatus,
  type LimitSample,
  MOVED_KIND,
  type OpenPanel,
  PANEL_SENDS_KEPT,
  type PanelHome,
  type PanelSend,
  type PanelSource,
  type ProfileLimit,
  type Receipt,
  type ReceiptStatus,
  type ResetSpend,
  type SendDraft,
  type SessionDeadline,
  type SessionFilter,
  type SessionPin,
  type SessionRole,
  type SessionStatus,
  type SessionTemplate,
  type StandingApproval,
  type StoredSession,
  type TemplateFields,
  type TemplateSuggestion,
} from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  title TEXT NOT NULL,
  cwd TEXT NOT NULL,
  repo_root TEXT NOT NULL,
  profile TEXT NOT NULL,
  mode TEXT NOT NULL,
  sandbox INTEGER NOT NULL,
  status TEXT NOT NULL,
  status_detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  last_seq INTEGER NOT NULL DEFAULT 0,
  -- Whether the provider has reported the session, so it can be resumed.
  provider_started INTEGER NOT NULL DEFAULT 0,
  sandbox_write_paths TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  role TEXT,
  -- The provider's id for the session where it is not helm's: one the
  -- provider chose (a Codex thread id), or one helm chose for a session moved
  -- to Claude. Null for a Claude session that was never moved, which goes by
  -- helm's id.
  provider_session_id TEXT,
  -- The session that spawned this one over the bus.
  parent_id TEXT,
  -- The group a human chose to list the session under in place of
  -- repo_root. Null for its own.
  group_root TEXT,
  -- Usage credits: 'held' (stopped for spending them, unapproved),
  -- 'allowed' (the human let it), or null.
  overage TEXT,
  -- The session's open request to be archived, as JSON, or null. The
  -- requests themselves are in the log (helm.archive.request).
  archive_request TEXT,
  -- What the human has seen of it: its log up to seen_seq (the blue dot),
  -- and any question it asked up to done_seq (the amber one). See
  -- attention.ts.
  seen_seq INTEGER NOT NULL DEFAULT 0,
  done_seq INTEGER NOT NULL DEFAULT 0,
  -- What the human added to the agent's system prompt at its start.
  instructions TEXT,
  -- 1: started to make session templates, with the tools that save them.
  makes_templates INTEGER NOT NULL DEFAULT 0,
  -- The user keeps it from other sessions: see docs/agent-bus.md.
  private INTEGER NOT NULL DEFAULT 0,
  -- When the human last visited it (visit_at), and when the visit before
  -- that one began (visit_from): "since you last looked" (the intentions
  -- experiment, docs/intentions.md). Null until visited.
  visit_at TEXT,
  visit_from TEXT,
  -- 1: the user parked it ("not now"). The changes are in the log
  -- (helm.parked).
  parked INTEGER NOT NULL DEFAULT 0,
  -- When a park for a while ends (ISO); null for "until something new".
  parked_until TEXT,
  -- The template it was started from, if any.
  template_id TEXT,
  -- It stays on one account until a time, as JSON (SessionPin), or null.
  pin TEXT,
  -- When it is wrapped up and held, as JSON (SessionDeadline), or null.
  deadline TEXT,
  -- The team it is listed and acted on with (session_teams), or null.
  team_id TEXT,
  -- The workspace namespace this session belongs to ('default' for helm's UI).
  workspace TEXT NOT NULL DEFAULT 'default'
);
CREATE TABLE IF NOT EXISTS events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT,
  tool_name TEXT,
  tool_use_id TEXT,
  parent_tool_use_id TEXT,
  -- Two fields of the body that queries filter on, copied out on append so
  -- finding rows never reads bodies (docs/design/event-bodies.md).
  native_type TEXT,
  message_id TEXT,
  -- The row of event_bodies that holds this event's native, verbatim.
  body INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS events_by_kind ON events (session_id, kind, seq);
-- Each event's provider payload, kept out of the way of walks over events:
-- a rowid table, so a body is one seek and mostly on one page.
CREATE TABLE IF NOT EXISTS event_bodies (
  id INTEGER PRIMARY KEY,
  native TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commands (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  issued_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts (
  command_id TEXT PRIMARY KEY,
  session_id TEXT,
  status TEXT NOT NULL,
  result TEXT,
  error TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS held_acts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  input TEXT NOT NULL,
  digest TEXT NOT NULL,
  tool_use_id TEXT,
  agent_id TEXT,
  reason TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS held_acts_by_status ON held_acts (status, session_id);
CREATE TABLE IF NOT EXISTS profile_limits (
  profile TEXT NOT NULL,
  window TEXT NOT NULL,
  status TEXT NOT NULL,
  utilization REAL,
  resets_at INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile, window)
);
-- Usage figures over time, for the quota forecast. Pruned after 8 days.
-- See docs/quota-forecast.md.
CREATE TABLE IF NOT EXISTS limit_samples (
  profile TEXT NOT NULL,
  window TEXT NOT NULL,
  utilization REAL NOT NULL,
  resets_at INTEGER,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS limit_samples_by_window
  ON limit_samples (profile, window, at);
-- The forecast reads a window across every profile.
CREATE INDEX IF NOT EXISTS limit_samples_by_window_at
  ON limit_samples (window, at);
-- Dreams: the backlog spare quota is spent on (docs/spare-quota.md). The
-- row is the dream as JSON; status and rank are columns to order by.
CREATE TABLE IF NOT EXISTS dreams (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  rank REAL NOT NULL,
  dream TEXT NOT NULL
);
-- The user's allow-list for Codex and Antigravity shell commands
-- (allow-rules.ts). The row is the rule as JSON.
CREATE TABLE IF NOT EXISTS allow_rules (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  rule TEXT NOT NULL
);
-- Accounts (profiles) the user paused: nothing new goes there unasked.
CREATE TABLE IF NOT EXISTS paused_profiles (
  profile TEXT PRIMARY KEY,
  paused_at TEXT NOT NULL,
  paused_by TEXT NOT NULL
);
-- The email each profile was last seen signed in to, as its provider
-- reported it, so a sign-in prompt can name it after the login is gone.
CREATE TABLE IF NOT EXISTS profile_emails (
  profile TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  seen_at TEXT NOT NULL
);
-- Whether a new session in a repository starts in a new linked worktree by
-- default, as the user set it on the new-session form. Keyed by the primary
-- checkout.
CREATE TABLE IF NOT EXISTS repo_worktree (
  repo_root TEXT PRIMARY KEY,
  worktree INTEGER NOT NULL,
  set_at TEXT NOT NULL,
  set_by TEXT NOT NULL
);
-- What a repository holds, as the user set it on the page: "code" or
-- "notes". Keyed by the primary checkout.
CREATE TABLE IF NOT EXISTS repo_kind (
  repo_root TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  set_at TEXT NOT NULL,
  set_by TEXT NOT NULL
);
-- Sub-agents a human cleared from the sidebar. Their events stay in the log.
CREATE TABLE IF NOT EXISTS cleared_subagents (
  session_id TEXT NOT NULL,
  subagent_id TEXT NOT NULL,
  cleared_at TEXT NOT NULL,
  PRIMARY KEY (session_id, subagent_id)
) WITHOUT ROWID;
-- Panels an agent left open for steering. See docs/agent-panels.md.
CREATE TABLE IF NOT EXISTS panels (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  revision INTEGER NOT NULL,
  data TEXT,
  data_seq INTEGER NOT NULL,
  sends TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  -- When the agent last wrote to it; null in a row made before this was kept.
  updated_at TEXT,
  -- JSON (PanelHome) when it is a repository's home, else null.
  home TEXT,
  -- JSON (PanelSource) when its page or data is read from a file, else null.
  source TEXT,
  -- JSON: the whole paths the agent declared its page may read, else null.
  files TEXT
);
CREATE INDEX IF NOT EXISTS panels_by_status ON panels (status, session_id);
-- The versions of a session's artifacts: bytes helm snapshotted, kept by
-- content hash in the data directory (docs/artifacts.md). An index of what
-- was seen when; what the agent meant is in the log (helm.artifact.published).
CREATE TABLE IF NOT EXISTS artifact_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  -- "a<n>" for one the agent published, else "path:<path>" or "panel:<id>".
  artifact TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  path TEXT,
  panel_id TEXT,
  title TEXT NOT NULL,
  note TEXT,
  -- The log's place of what brought it: the message, the call, the panel.
  seq INTEGER NOT NULL,
  -- published | named | panel | seen
  origin TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  type TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS artifact_versions_by_session
  ON artifact_versions (session_id, artifact, version);
CREATE INDEX IF NOT EXISTS artifact_versions_by_hash
  ON artifact_versions (sha256);
-- The linked machines a human lets a session run commands on.
CREATE TABLE IF NOT EXISTS session_machines (
  session_id TEXT NOT NULL,
  machine TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  PRIMARY KEY (session_id, machine)
) WITHOUT ROWID;
-- The sessions a human lets use helm's browser.
CREATE TABLE IF NOT EXISTS session_browser (
  session_id TEXT PRIMARY KEY,
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  -- A JSON list of the sites it is kept to; null is every site.
  sites TEXT
) WITHOUT ROWID;
-- Saved starts for a new session. A null field is the form's own default.
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cwd TEXT,
  provider TEXT,
  profile TEXT,
  model TEXT,
  mode TEXT,
  sandbox INTEGER,
  worktree INTEGER,
  instructions TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
-- Templates an agent proposed from how the human starts sessions.
CREATE TABLE IF NOT EXISTS template_suggestions (
  id TEXT PRIMARY KEY,
  -- TemplateFields, as JSON.
  template TEXT NOT NULL,
  reason TEXT NOT NULL,
  -- 'pending', 'accepted' or 'dismissed'.
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  -- The template accepting it saved.
  template_id TEXT
);
-- The changes in flight the lifecycle watch looks at, with what it last saw
-- of each (lifecycle-watch.ts). Not the log: a working list, kept so a
-- restart tells only what really changed.
CREATE TABLE IF NOT EXISTS lifecycle_watch (
  session_id TEXT PRIMARY KEY,
  -- A WatchEntry, as JSON.
  entry TEXT NOT NULL
) WITHOUT ROWID;
-- Each account's queue of sessions a usage limit paused (resume-rank.ts):
-- the user's order, the ranker's, and those let go. Not the log: a working
-- state, kept so a restart keeps the order.
CREATE TABLE IF NOT EXISTS resume_queues (
  profile TEXT PRIMARY KEY,
  -- A ResumeQueueState, as JSON.
  state TEXT NOT NULL
) WITHOUT ROWID;
-- Each attempt to spend an account's usage-limit reset
-- (docs/limit-resets.md): append-only, never changed.
CREATE TABLE IF NOT EXISTS reset_spends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  profile TEXT NOT NULL,
  -- The offer's id and label as the provider gave them; null when it gave none.
  offer TEXT,
  label TEXT,
  -- The attempt's idempotency key.
  key TEXT NOT NULL,
  -- The provider's word (reset, nothingToReset, noCredit, alreadyRedeemed),
  -- or unknown when it did not answer.
  outcome TEXT NOT NULL,
  -- Who asked: the command's issuer.
  issued_by TEXT NOT NULL,
  -- The account's windows before and after, as JSON.
  usage_before TEXT NOT NULL,
  usage_after TEXT NOT NULL
);
-- Each look an agent took for patterns, ended or not.
CREATE TABLE IF NOT EXISTS template_looks (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  error TEXT,
  -- The session the call ran as, if one was started.
  session_id TEXT
);
`;

type Row = Record<string, unknown>;

export interface NewSession {
  id: string;
  provider: StoredSession["provider"];
  title: string;
  cwd: string;
  repoRoot: string;
  profile: string;
  mode: string;
  /** Left out, the provider chooses and reports it once it starts. */
  model?: string | null;
  sandbox: boolean;
  sandboxWritePaths: string[];
  role?: SessionRole | null;
  parentId?: string | null;
  instructions?: string | null;
  makesTemplates?: boolean;
  templateId?: string | null;
  pin?: SessionPin | null;
  deadline?: SessionDeadline | null;
  teamId?: string | null;
  workspace?: string;
}

/** See `Store.attention`. */
export interface AttentionState {
  seenSeq: number;
  doneSeq: number;
  /** The newest text the session's own agent wrote, not a sub-agent's. */
  lastWords: { seq: number; text: string } | null;
  /** The newest input it was given, by anyone; 0 for none. */
  lastPromptSeq: number;
  /** Its agent's newest `waiting_on_user` call. */
  waiting?:
    | {
      seq: number;
      action: string;
      send?: SendDraft;
      approve?: ApprovalAsk;
      dream?: string;
      panel?: string;
      withdrawn?: boolean;
      browser?: BrowserHandOver;
    }
    | null;
  /**
   * The `waiting` seq the newest prompt that answered an Approve card
   * answered (`PromptCommand.answersApproval`); 0 for none. Only such an
   * answer, Done, or the agent's newer card or withdrawal takes one down.
   */
  answeredSeq?: number;
  /**
   * Its standing Approve cards, oldest first (`foldApprovals`), Done or
   * not: one at or before `doneSeq` the user took down unanswered. Left out
   * by an older caller, which `waiting` and `answeredSeq` then stand for.
   */
  approvals?: StandingApproval[];
  /**
   * The newest mark of a pitch or a plan, and the newest decision on any
   * mark: a pitch or plan its agent marked waits on the user until either
   * is answered. One the user dismissed from their overview waits on them
   * no more, nor does the question its message ended on.
   */
  marked?: {
    seq: number;
    label: string;
    byAgent: boolean;
    dismissed?: boolean;
  } | null;
  decidedSeq?: number;
  /** The newest `helm.lifecycle.changed`: a change shipped or CI broke. */
  lifecycle?:
    | {
      seq: number;
      text: string;
      stage: string;
      failed: boolean;
      /** A failure after landing taken back: no notice. */
      cleared?: boolean;
    }
    | null;
}

export type NewEvent = Omit<EventRecord, "seq" | "ts" | "sessionId">;

/** An event as the burn view reads it: its native cut to what it meters. */
export interface BurnEvent {
  seq: number;
  kind: string;
  text: string | null;
  native: Record<string, unknown>;
}

export interface NewHeldAct {
  id: string;
  sessionId: string;
  toolName: string;
  input: Record<string, unknown>;
  digest: string;
  toolUseId: string | null;
  agentId: string | null;
  reason: string | null;
}

function sourceFromRow(row: Row): PanelSource | undefined {
  return typeof row.source === "string"
    ? JSON.parse(row.source) as PanelSource
    : undefined;
}

function versionFromRow(row: Row): ArtifactVersionRow {
  return {
    id: row.id as number,
    sessionId: row.session_id as string,
    artifact: row.artifact as string,
    version: row.version as number,
    kind: row.kind as ArtifactVersionRow["kind"],
    ...(row.path === null ? {} : { path: row.path as string }),
    ...(row.panel_id === null ? {} : { panelId: row.panel_id as string }),
    title: row.title as string,
    ...(row.note === null ? {} : { note: row.note as string }),
    seq: row.seq as number,
    origin: row.origin as ArtifactVersionRow["origin"],
    sha256: row.sha256 as string,
    size: row.size as number,
    type: row.type as string,
    createdAt: row.created_at as string,
  };
}

function panelFromRow(row: Row): OpenPanel {
  const source = sourceFromRow(row);
  return {
    id: row.id as string,
    sessionId: row.session_id as string,
    title: row.title as string,
    revision: row.revision as number,
    ...(row.data === null ? {} : { data: row.data as string }),
    dataSeq: row.data_seq as number,
    sends: JSON.parse(row.sends as string) as PanelSend[],
    createdAt: row.created_at as string,
    updatedAt: (row.updated_at ?? row.created_at) as string,
    ...(row.home === null
      ? {}
      : { home: JSON.parse(row.home as string) as PanelHome }),
    ...(source?.htmlPath || source?.dataPath
      ? {
        live: {
          ...(source.htmlPath ? { entry: basename(source.htmlPath) } : {}),
          ...(source.htmlStale || source.dataStale
            ? {
              stale: [source.htmlStale, source.dataStale].filter(Boolean)
                .join(" "),
            }
            : {}),
        },
      }
      : {}),
  };
}

function eventFromRow(row: Row): EventRecord {
  return {
    sessionId: row.session_id as string,
    seq: row.seq as number,
    ts: row.ts as string,
    source: row.source as EventRecord["source"],
    kind: row.kind as string,
    role: row.role as EventRecord["role"],
    text: row.text as string | null,
    toolName: row.tool_name as string | null,
    toolUseId: row.tool_use_id as string | null,
    parentToolUseId: row.parent_tool_use_id as string | null,
    native: JSON.parse(row.native as string),
  };
}

function heldActFromRow(row: Row): HeldAct {
  return {
    id: row.id as string,
    sessionId: row.session_id as string,
    toolName: row.tool_name as string,
    input: JSON.parse(row.input as string),
    digest: row.digest as string,
    toolUseId: row.tool_use_id as string | null,
    agentId: row.agent_id as string | null,
    reason: row.reason as string | null,
    status: row.status as HeldActStatus,
    createdAt: row.created_at as string,
    resolvedAt: row.resolved_at as string | null,
    resolvedBy: row.resolved_by as string | null,
    note: row.note as string | null,
  };
}

function receiptFromRow(row: Row): Receipt {
  return {
    commandId: row.command_id as string,
    sessionId: row.session_id as string | null,
    status: row.status as ReceiptStatus,
    ...(row.result ? { result: JSON.parse(row.result as string) } : {}),
    ...(row.error ? { error: JSON.parse(row.error as string) } : {}),
    updatedAt: row.updated_at as string,
  };
}

/** Looks at a session closer together than this are one visit. */
export const VISIT_GAP_MS = 30 * 60_000;

const SESSION_COLUMNS = `s.*, (
  SELECT count(*) FROM held_acts h
  WHERE h.session_id = s.id AND h.status = 'pending'
) AS held_count`;

function sessionFromRow(row: Row): StoredSession {
  return {
    id: row.id as string,
    provider: row.provider as StoredSession["provider"],
    title: row.title as string,
    cwd: row.cwd as string,
    repoRoot: row.repo_root as string,
    groupRoot: row.group_root as string | null,
    overage: (row.overage ?? null) as StoredSession["overage"],
    archiveRequest: row.archive_request
      ? JSON.parse(row.archive_request as string) as ArchiveRequest
      : null,
    profile: row.profile as string,
    mode: row.mode as string,
    model: row.model as string | null,
    sandbox: row.sandbox === 1,
    status: row.status as SessionStatus,
    statusDetail: row.status_detail as string | null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    archived: row.archived === 1,
    lastSeq: row.last_seq as number,
    heldCount: row.held_count as number,
    role: row.role as SessionRole | null,
    parentId: (row.parent_id as string | null) ?? null,
    instructions: (row.instructions as string | null) ?? null,
    makesTemplates: row.makes_templates === 1,
    templateId: (row.template_id as string | null) ?? null,
    parked: row.parked === 1,
    parkedUntil: (row.parked_until as string | null) ?? null,
    ...(row.private === 1 ? { private: true } : {}),
    visitAt: (row.visit_at as string | null) ?? null,
    visitFrom: (row.visit_from as string | null) ?? null,
    ...(row.pin ? { pin: JSON.parse(row.pin as string) as SessionPin } : {}),
    ...(row.deadline
      ? { deadline: JSON.parse(row.deadline as string) as SessionDeadline }
      : {}),
    ...(row.team_id ? { teamId: row.team_id as string } : {}),
    workspace: (row.workspace as string | null) || DEFAULT_WORKSPACE,
  };
}

function flag(value: unknown): boolean | null {
  return value === null || value === undefined ? null : value === 1;
}

function suggestionFromRow(row: Row): TemplateSuggestion {
  return {
    id: row.id as string,
    template: JSON.parse(row.template as string),
    reason: row.reason as string,
    status: row.status as TemplateSuggestion["status"],
    createdAt: row.created_at as string,
  };
}

function templateFromRow(row: Row): SessionTemplate {
  return {
    id: row.id as string,
    name: row.name as string,
    description: row.description as string,
    cwd: row.cwd as string | null,
    provider: row.provider as SessionTemplate["provider"],
    profile: row.profile as string | null,
    model: row.model as string | null,
    mode: row.mode as string | null,
    sandbox: flag(row.sandbox),
    worktree: flag(row.worktree),
    instructions: row.instructions as string,
    prompt: row.prompt as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    updatedBy: row.updated_by as string,
  };
}

/** A figure is kept at least this often while it is being reported. */
const SAMPLE_EVERY_MS = 5 * 60_000;
/** And for this long: past a week, so a day's look back always has a start. */
const SAMPLES_KEPT_MS = 8 * 24 * 3_600_000;

const SUPERSEDING = new Set<string>(DELTA_SUPERSEDING_KINDS);

/** For tests: a point to fail the event-bodies migration at. */
export const splitFaults = { afterBodies: (): void => {} };

/**
 * Events with their bodies, for a query that returns records or reads
 * `native`. Its unqualified columns read as they did when `native` was a
 * column of `events`; one that only finds rows reads `events` alone.
 */
const EVENTS = "events JOIN event_bodies ON event_bodies.id = events.body";

/** A string field of a native object, else null. */
function nativeField(native: unknown, key: string): string | null {
  if (native === null || typeof native !== "object" || Array.isArray(native)) {
    return null;
  }
  const value = (native as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

export class Store {
  #db: DatabaseSync;
  #path: string;
  #now: () => Date;
  #statements = new Map<string, StatementSync>();
  #folds: Folds<FoldLog>;

  constructor(
    path: string,
    now: () => Date = () => new Date(),
    options?: { checkFolds?: boolean },
  ) {
    this.#path = path;
    this.#db = new DatabaseSync(path);
    this.#now = now;
    this.#folds = new Folds(this.#foldLog(), STORE_FOLDS, {
      check: options?.checkFolds,
    });
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.#db.exec(SCHEMA);
    this.#migrate();
    // Without statistics SQLite reads `session_id = ? AND kind = ?` through
    // the primary key, walking the session's whole log (and its megabytes of
    // tool output) to find one kind, instead of through `events_by_kind`:
    // 60 ms a lookup on a long session, many per event (docs/perf.md).
    // `optimize` analyses what has none or has grown tenfold since, once
    // (about a second on a few hundred megabytes), and is a few milliseconds
    // after. A larger page cache keeps the hot pages out of `pread`.
    this.#db.exec(`PRAGMA cache_size = -65536;
      PRAGMA analysis_limit = 1000; PRAGMA optimize = 0x10002;`);
    // A new file, or one too small yet for `optimize` to analyse, has none:
    // statistics of a long log, until real ones replace them, keep it on the
    // index as it grows past a restart's notice.
    this.#db.exec("ANALYZE sqlite_schema");
    if (
      !this.#db.prepare(
        "SELECT 1 FROM sqlite_stat1 WHERE idx = 'events_by_kind'",
      ).get()
    ) {
      this.#db.exec(`INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES
        ('events', 'events_by_kind', '1000000 1000 30 1'),
        ('events', 'events', '1000000 1000 1');
        ANALYZE sqlite_schema;`);
    }
  }

  /** How SQLite would run `sql`: for tests that pin a query to an index. */
  queryPlan(sql: string, ...params: SQLInputValue[]): string[] {
    return this.#db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params)
      .map((row) => String(row.detail));
  }

  /** Brings a file made by an earlier helm up to `SCHEMA`. */
  #migrate(): void {
    // First, so every step below sees one layout of the log.
    this.#splitEventBodies();
    const columns = new Set(
      this.#db.prepare("PRAGMA table_info(sessions)").all()
        .map((column) => column.name),
    );
    if (!columns.has("model")) {
      this.#transaction(() => {
        this.#db.exec("ALTER TABLE sessions ADD COLUMN model TEXT");
        // The log already says which model each session last ran.
        this.#db.exec(`UPDATE sessions SET model = (
          SELECT json_extract(b.native, '$.model') FROM events e
            JOIN event_bodies b ON b.id = e.body
          WHERE e.session_id = sessions.id AND e.kind = 'system.init'
          ORDER BY e.seq DESC LIMIT 1
        )`);
      });
    }
    if (!columns.has("role")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN role TEXT");
    }
    // Every session before it was Claude's, which has no id of its own.
    if (!columns.has("provider_session_id")) {
      this.#db.exec(
        "ALTER TABLE sessions ADD COLUMN provider_session_id TEXT",
      );
    }
    if (!columns.has("parent_id")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN parent_id TEXT");
    }
    if (!columns.has("group_root")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN group_root TEXT");
    }
    if (!columns.has("overage")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN overage TEXT");
    }
    if (!columns.has("archive_request")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN archive_request TEXT");
    }
    // Every session from before counts as seen, and nothing in it as asked:
    // the sidebar does not light up all at once.
    if (!columns.has("seen_seq")) {
      this.#transaction(() => {
        this.#db.exec(
          "ALTER TABLE sessions ADD COLUMN seen_seq INTEGER NOT NULL DEFAULT 0",
        );
        this.#db.exec(
          "ALTER TABLE sessions ADD COLUMN done_seq INTEGER NOT NULL DEFAULT 0",
        );
        this.#db.exec(
          "UPDATE sessions SET seen_seq = last_seq, done_seq = last_seq",
        );
      });
    }
    // How far the user has read what a session said unprompted (see
    // `readSeq`). Every session from before counts as read.
    if (!columns.has("read_seq")) {
      this.#transaction(() => {
        this.#db.exec(
          "ALTER TABLE sessions ADD COLUMN read_seq INTEGER NOT NULL DEFAULT 0",
        );
        this.#db.exec("UPDATE sessions SET read_seq = last_seq");
      });
    }
    if (!columns.has("instructions")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN instructions TEXT");
    }
    if (!columns.has("parked")) {
      this.#db.exec(
        "ALTER TABLE sessions ADD COLUMN parked INTEGER NOT NULL DEFAULT 0",
      );
    }
    if (!columns.has("parked_until")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN parked_until TEXT");
    }
    if (!columns.has("visit_at")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN visit_at TEXT");
      this.#db.exec("ALTER TABLE sessions ADD COLUMN visit_from TEXT");
    }
    if (!columns.has("template_id")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN template_id TEXT");
    }
    if (!columns.has("pin")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN pin TEXT");
    }
    if (!columns.has("deadline")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN deadline TEXT");
    }
    if (!columns.has("team_id")) {
      this.#db.exec("ALTER TABLE sessions ADD COLUMN team_id TEXT");
    }
    if (!columns.has("private")) {
      this.#db.exec(
        "ALTER TABLE sessions ADD COLUMN private INTEGER NOT NULL DEFAULT 0",
      );
    }
    if (!columns.has("makes_templates")) {
      this.#db.exec(
        "ALTER TABLE sessions ADD COLUMN makes_templates " +
          "INTEGER NOT NULL DEFAULT 0",
      );
    }
    if (!columns.has("workspace")) {
      this.#db.exec(
        "ALTER TABLE sessions ADD COLUMN workspace TEXT NOT NULL DEFAULT 'default'",
      );
    }
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS sessions_by_workspace " +
        "ON sessions (workspace, updated_at DESC)",
    );
    const panels = new Set(
      this.#db.prepare("PRAGMA table_info(panels)").all()
        .map((column) => column.name),
    );
    if (!panels.has("updated_at")) {
      this.#db.exec("ALTER TABLE panels ADD COLUMN updated_at TEXT");
    }
    if (!panels.has("home")) {
      this.#db.exec("ALTER TABLE panels ADD COLUMN home TEXT");
    }
    if (!panels.has("source")) {
      this.#db.exec("ALTER TABLE panels ADD COLUMN source TEXT");
    }
    if (!panels.has("files")) {
      this.#db.exec("ALTER TABLE panels ADD COLUMN files TEXT");
    }
    const browser = this.#db.prepare("PRAGMA table_info(session_browser)")
      .all().map((column) => column.name);
    if (!browser.includes("sites")) {
      this.#db.exec("ALTER TABLE session_browser ADD COLUMN sites TEXT");
    }
  }

  /**
   * Moves each event's native out of `events` into `event_bodies`, for a file
   * made before they were split (docs/design/event-bodies.md). One
   * transaction: a crash leaves the old layout, and the next start does it
   * again. Every native is moved byte for byte; only where it is kept
   * changes. About a minute on a gigabyte, once.
   */
  #splitEventBodies(): void {
    const columns = this.#db.prepare("PRAGMA table_info(events)").all()
      .map((column) => column.name);
    if (!columns.includes("native")) return;
    console.error(
      "helm: moving event bodies to their own table, once (about a minute " +
        "a gigabyte)",
    );
    const started = performance.now();
    // A string field of a native object, else null: as nativeField.
    const field = (path: string) =>
      `CASE WHEN json_valid(native) AND json_type(native) = 'object'
         AND json_type(native, '${path}') = 'text'
       THEN json_extract(native, '${path}') END`;
    this.#transaction(() => {
      // SCHEMA made event_bodies empty beside the old events.
      this.#db.exec("DELETE FROM event_bodies");
      // Into an empty table in this order, the bodies' ids are 1..N in the
      // order row_number() gives the events below.
      this.#db.exec(`INSERT INTO event_bodies (native)
        SELECT native FROM events ORDER BY session_id, seq`);
      splitFaults.afterBodies();
      this.#db.exec(`CREATE TABLE events_split (
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          ts TEXT NOT NULL,
          source TEXT NOT NULL,
          kind TEXT NOT NULL,
          role TEXT NOT NULL,
          text TEXT,
          tool_name TEXT,
          tool_use_id TEXT,
          parent_tool_use_id TEXT,
          native_type TEXT,
          message_id TEXT,
          body INTEGER NOT NULL,
          PRIMARY KEY (session_id, seq)
        ) WITHOUT ROWID;
        INSERT INTO events_split SELECT session_id, seq, ts, source, kind,
          role, text, tool_name, tool_use_id, parent_tool_use_id,
          ${field("$.type")}, ${field("$.messageId")},
          row_number() OVER (ORDER BY session_id, seq)
        FROM events ORDER BY session_id, seq;`);
      // Each event must point at its own body: the ids and the row numbers
      // came out in one order, so every count agrees, or nothing is moved.
      const counts = this.#get(`SELECT
          (SELECT count(*) FROM events) AS old,
          (SELECT count(*) FROM events_split) AS split,
          (SELECT count(*) FROM event_bodies) AS bodies,
          (SELECT coalesce(max(id), 0) FROM event_bodies) AS top,
          (SELECT count(*) FROM events o JOIN events_split n
             USING (session_id, seq) JOIN event_bodies b ON b.id = n.body
           WHERE length(b.native) IS NOT length(o.native)) AS astray`)!;
      if (
        counts.split !== counts.old || counts.bodies !== counts.old ||
        counts.top !== counts.old || counts.astray !== 0
      ) {
        throw new Error(
          `helm: moving event bodies did not add up: ${JSON.stringify(counts)}`,
        );
      }
      this.#db.exec(`DROP TABLE events;
        ALTER TABLE events_split RENAME TO events;
        CREATE INDEX events_by_kind ON events (session_id, kind, seq);`);
    });
    const moved = performance.now();
    // The old table's pages are free now: give them back to the disk. If
    // that fails (say there is no room for the copy VACUUM makes), the file
    // stays large and later appends reuse the free pages.
    try {
      this.#db.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
    } catch (error) {
      console.error("helm: VACUUM after moving event bodies failed", error);
    }
    console.error(
      `helm: event bodies moved in ${Math.round(moved - started)} ms, ` +
        `file compacted in ${Math.round(performance.now() - moved)} ms`,
    );
  }

  /**
   * The open database, for a part of the host that keeps its own tables in
   * the same file (claims).
   */
  get database(): DatabaseSync {
    return this.#db;
  }

  close(): void {
    this.#db.close();
  }

  /** Writes a consistent copy of the whole database to a new file. */
  async copyTo(path: string): Promise<void> {
    // A file is copied on a thread of its own: `backup` would hold the event
    // loop for the whole copy (`store-copy.ts`). A store in memory has no
    // file to open from there, and is small.
    if (this.#path === ":memory:") await backup(this.#db, path);
    else await copyDatabase(this.#path, path);
  }

  #timestamp(): string {
    return this.#now().toISOString();
  }

  /** Statements are prepared once: appending an event runs per token. */
  #statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  #all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.#statement(sql).all(...params) as Row[];
  }

  #get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.#statement(sql).get(...params) as Row | undefined;
  }

  #run(sql: string, ...params: SQLInputValue[]): void {
    this.#statement(sql).run(...params);
  }

  #transaction<T>(body: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const value = body();
      this.#db.exec("COMMIT");
      return value;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  // Sessions

  createSession(session: NewSession): StoredSession {
    const now = this.#timestamp();
    this.#run(
      `INSERT INTO sessions (id, provider, title, cwd, repo_root, profile, mode,
         model, sandbox, status, created_at, updated_at, sandbox_write_paths,
         role, parent_id, instructions, makes_templates, template_id, pin,
         deadline, team_id, workspace)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?,
         ?, ?, ?)`,
      session.id,
      session.provider,
      session.title,
      session.cwd,
      session.repoRoot,
      session.profile,
      session.mode,
      session.model ?? null,
      session.sandbox ? 1 : 0,
      now,
      now,
      JSON.stringify(session.sandboxWritePaths),
      session.role ?? null,
      session.parentId ?? null,
      session.instructions || null,
      session.makesTemplates ? 1 : 0,
      session.templateId ?? null,
      session.pin ? JSON.stringify(session.pin) : null,
      session.deadline ? JSON.stringify(session.deadline) : null,
      session.teamId ?? null,
      session.workspace ?? DEFAULT_WORKSPACE,
    );
    this.#folds.drop(session.id);
    return this.session(session.id)!;
  }

  // Template suggestions

  /** Suggestions, newest first; with `status`, only those. */
  suggestions(status?: TemplateSuggestion["status"]): TemplateSuggestion[] {
    return (status
      ? this.#all(
        `SELECT * FROM template_suggestions WHERE status = ?
         ORDER BY created_at DESC, rowid DESC`,
        status,
      )
      : this.#all(
        "SELECT * FROM template_suggestions ORDER BY created_at DESC, rowid DESC",
      )).map(suggestionFromRow);
  }

  suggestion(id: string): TemplateSuggestion | undefined {
    const row = this.#get(
      "SELECT * FROM template_suggestions WHERE id = ?",
      id,
    );
    return row && suggestionFromRow(row);
  }

  addSuggestion(
    id: string,
    template: TemplateFields,
    reason: string,
  ): TemplateSuggestion {
    this.#run(
      `INSERT INTO template_suggestions (id, template, reason, status,
         created_at) VALUES (?, ?, ?, 'pending', ?)`,
      id,
      JSON.stringify(template),
      reason,
      this.#timestamp(),
    );
    return this.suggestion(id)!;
  }

  /** Settles a pending suggestion; false if it was not pending. */
  decideSuggestion(
    id: string,
    status: "accepted" | "dismissed",
    by: string,
    templateId: string | null = null,
  ): boolean {
    const row = this.#get(
      "SELECT status FROM template_suggestions WHERE id = ?",
      id,
    );
    if (row?.status !== "pending") return false;
    this.#run(
      `UPDATE template_suggestions SET status = ?, decided_at = ?,
         decided_by = ?, template_id = ? WHERE id = ?`,
      status,
      this.#timestamp(),
      by,
      templateId,
      id,
    );
    return true;
  }

  startLook(id: string): void {
    this.#run(
      "INSERT INTO template_looks (id, started_at) VALUES (?, ?)",
      id,
      this.#timestamp(),
    );
  }

  endLook(id: string, error: string | null, sessionId: string | null): void {
    this.#run(
      `UPDATE template_looks SET ended_at = ?, error = ?, session_id = ?
       WHERE id = ?`,
      this.#timestamp(),
      error,
      sessionId,
      id,
    );
  }

  /** The newest look, ended or not. */
  lastLook():
    | { startedAt: string; endedAt: string | null; error: string | null }
    | undefined {
    const row = this.#get(
      "SELECT * FROM template_looks ORDER BY started_at DESC, rowid DESC LIMIT 1",
    );
    return row && {
      startedAt: row.started_at as string,
      endedAt: row.ended_at as string | null,
      error: row.error as string | null,
    };
  }

  /**
   * Sessions the human started themselves (not helm's own, not spawned, not
   * made to make templates), newest first; with `since`, only those after.
   */
  humanStarts(limit: number, since?: string): StoredSession[] {
    return this.#all(
      `SELECT ${SESSION_COLUMNS} FROM sessions s
       WHERE s.role IS NULL AND s.parent_id IS NULL
         AND s.makes_templates = 0 AND s.created_at > ?
       ORDER BY s.created_at DESC LIMIT ?`,
      since ?? "",
      limit,
    ).map(sessionFromRow);
  }

  // Templates

  templates(): SessionTemplate[] {
    return this.#all(
      "SELECT * FROM templates ORDER BY name COLLATE NOCASE, created_at",
    ).map(templateFromRow);
  }

  template(id: string): SessionTemplate | undefined {
    const row = this.#get("SELECT * FROM templates WHERE id = ?", id);
    return row && templateFromRow(row);
  }

  /** Writes a template under `id`, over the one there if there is one. */
  saveTemplate(
    id: string,
    fields: TemplateFields,
    by: string,
  ): SessionTemplate {
    const now = this.#timestamp();
    const bit = (value: boolean | null) =>
      value === null ? null : value ? 1 : 0;
    this.#run(
      `INSERT INTO templates (id, name, description, cwd, provider, profile,
         model, mode, sandbox, worktree, instructions, prompt, created_at,
         updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name,
         description = excluded.description, cwd = excluded.cwd,
         provider = excluded.provider, profile = excluded.profile,
         model = excluded.model, mode = excluded.mode,
         sandbox = excluded.sandbox, worktree = excluded.worktree,
         instructions = excluded.instructions, prompt = excluded.prompt,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      id,
      fields.name,
      fields.description,
      fields.cwd,
      fields.provider,
      fields.profile,
      fields.model,
      fields.mode,
      bit(fields.sandbox),
      bit(fields.worktree),
      fields.instructions,
      fields.prompt,
      now,
      now,
      by,
    );
    return this.template(id)!;
  }

  /** Whether there was one to delete. */
  deleteTemplate(id: string): boolean {
    const had = this.template(id) !== undefined;
    this.#run("DELETE FROM templates WHERE id = ?", id);
    return had;
  }

  session(id: string): StoredSession | undefined {
    const row = this.#get(
      `SELECT ${SESSION_COLUMNS} FROM sessions s WHERE s.id = ?`,
      id,
    );
    return row && sessionFromRow(row);
  }

  /** The orchestrator session in use, if there is one. */
  orchestrator(): StoredSession | undefined {
    const row = this.#get(
      `SELECT ${SESSION_COLUMNS} FROM sessions s
       WHERE s.role = 'orchestrator' AND s.archived = 0
       ORDER BY s.created_at DESC LIMIT 1`,
    );
    return row && sessionFromRow(row);
  }

  /** The ids of sessions parked for a while that ends at or before `at` (ISO). */
  parkedUntilBy(at: string): string[] {
    return this.#all(
      "SELECT id FROM sessions WHERE parked = 1 AND parked_until IS NOT NULL " +
        "AND parked_until <= ?",
      at,
    ).map((row) => row.id as string);
  }

  listSessions(filter?: SessionFilter): StoredSession[] {
    if (filter?.workspace !== undefined) {
      return this.#all(
        `SELECT ${SESSION_COLUMNS} FROM sessions s
         WHERE s.workspace = ? ORDER BY s.updated_at DESC`,
        filter.workspace,
      ).map(sessionFromRow);
    }
    return this.#all(
      `SELECT ${SESSION_COLUMNS} FROM sessions s ORDER BY s.updated_at DESC`,
    ).map(sessionFromRow);
  }

  /** The sessions a session started, archived or not. */
  childrenOf(parentId: string): StoredSession[] {
    return this.#all(
      `SELECT ${SESSION_COLUMNS} FROM sessions s WHERE s.parent_id = ?`,
      parentId,
    ).map(sessionFromRow);
  }

  /**
   * What the sidebar's unread and question dots are worked out from: how far
   * the human has seen the session and dealt with its questions, the newest
   * thing its own agent said, and the newest input it was given.
   */
  attention(id: string): AttentionState | undefined {
    return this.#folds.of(ATTENTION_FOLD, id);
  }

  /**
   * The newest things the session's own agent said, newest first, each
   * whole: what a question is traced back through (`AskedContext`).
   */
  ownWords(
    id: string,
    limit: number,
  ): { seq: number; at: string; text: string }[] {
    return this.#all(
      `SELECT seq, ts, text, native FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'assistant' AND source = 'provider'
         AND parent_tool_use_id IS NULL AND text IS NOT NULL AND text <> ''
       ORDER BY seq DESC LIMIT ?`,
      id,
      limit,
    ).map((row) => ({
      seq: row.seq as number,
      at: row.ts as string,
      text: wholeText(row),
    }));
  }

  #attentionFromLog(id: string): AttentionState | undefined {
    const row = this.#get(
      "SELECT seen_seq, done_seq FROM sessions WHERE id = ?",
      id,
    );
    if (!row) return undefined;
    const words = this.#get(
      `SELECT seq, text, native FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'assistant' AND source = 'provider'
         AND parent_tool_use_id IS NULL AND text IS NOT NULL AND text <> ''
       ORDER BY seq DESC LIMIT 1`,
      id,
    );
    const prompt = this.#get(
      `SELECT seq FROM events WHERE session_id = ? AND kind = 'helm.prompt'
       ORDER BY seq DESC LIMIT 1`,
      id,
    );
    const waiting = this.#get(
      `SELECT seq, json_extract(native, '$.action') AS action,
         json_extract(native, '$.send') AS send,
         json_extract(native, '$.approve') AS approve,
         json_extract(native, '$.dream') AS dream,
         json_extract(native, '$.panel') AS panel,
         json_extract(native, '$.withdrawn') AS withdrawn,
         json_extract(native, '$.browser') AS browser FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'helm.waiting-on-user'
         AND json_extract(native, '$.withdraws') IS NULL
       ORDER BY seq DESC LIMIT 1`,
      id,
    );
    const answered = this.#get(
      `SELECT MAX(json_extract(native, '$.answers')) AS answers
       FROM ${EVENTS} WHERE session_id = ? AND kind = 'helm.prompt'
         AND json_extract(native, '$.answers') IS NOT NULL`,
      id,
    );
    // Every card asked, answered or taken back, in order: what stands now.
    let approvals: StandingApproval[] = [];
    for (
      const each of this.#all(
        `SELECT seq, kind, native FROM ${EVENTS}
         WHERE session_id = ? AND (kind = 'helm.waiting-on-user' OR
           (kind = 'helm.prompt' AND
             json_extract(native, '$.answers') IS NOT NULL))
         ORDER BY seq`,
        id,
      )
    ) {
      approvals = foldApprovals(approvals, {
        kind: each.kind as string,
        seq: each.seq as number,
        native: typeof each.native === "string"
          ? JSON.parse(each.native)
          : null,
      }) ?? approvals;
    }
    const marked = this.#get(
      `SELECT seq, json_extract(native, '$.label') AS label,
         json_extract(native, '$.op') AS op,
         json_extract(native, '$.origin.kind') AS origin
       FROM ${EVENTS} WHERE session_id = ? AND kind = 'helm.mark'
         AND json_extract(native, '$.label') IN ('pitch', 'plan')
       ORDER BY seq DESC LIMIT 1`,
      id,
    );
    const decided = this.#get(
      `SELECT seq FROM events WHERE session_id = ? AND kind = 'helm.decided'
       ORDER BY seq DESC LIMIT 1`,
      id,
    );
    // A mark the user took off their overview waits on them no more; Undo
    // (the newest word on it) puts it back.
    const dismissed = marked
      ? this.#get(
        `SELECT json_extract(native, '$.dismissed') AS dismissed FROM ${EVENTS}
         WHERE session_id = ? AND kind = 'helm.mark.dismissed'
           AND json_extract(native, '$.mark') = ?
         ORDER BY seq DESC LIMIT 1`,
        id,
        marked.seq as number,
      )
      : undefined;
    const lifecycle = this.#get(
      `SELECT seq, text, json_extract(native, '$.to') AS "to",
         json_extract(native, '$.stage') AS stage,
         json_extract(native, '$.cleared') AS cleared
       FROM ${EVENTS} WHERE session_id = ? AND kind = 'helm.lifecycle.changed'
       ORDER BY seq DESC LIMIT 1`,
      id,
    );
    return {
      seenSeq: row.seen_seq as number,
      doneSeq: row.done_seq as number,
      lifecycle: lifecycle
        ? {
          seq: lifecycle.seq as number,
          text: String(lifecycle.text ?? ""),
          stage: String(lifecycle.stage ?? ""),
          failed: lifecycle.to === "failed",
          ...(lifecycle.cleared ? { cleared: true } : {}),
        }
        : null,
      // The whole message, not the column's 400-character preview: a long
      // report's question is in its last lines.
      lastWords: words
        ? { seq: words.seq as number, text: wholeText(words) }
        : null,
      lastPromptSeq: (prompt?.seq as number | undefined) ?? 0,
      waiting: waiting
        ? {
          seq: waiting.seq as number,
          action: String(waiting.action ?? ""),
          ...(typeof waiting.send === "string"
            ? { send: JSON.parse(waiting.send) as SendDraft }
            : {}),
          ...(typeof waiting.approve === "string"
            ? { approve: JSON.parse(waiting.approve) as ApprovalAsk }
            : {}),
          ...(typeof waiting.dream === "string"
            ? { dream: waiting.dream }
            : {}),
          ...(typeof waiting.panel === "string"
            ? { panel: waiting.panel }
            : {}),
          ...(waiting.withdrawn ? { withdrawn: true } : {}),
          ...(typeof waiting.browser === "string"
            ? { browser: JSON.parse(waiting.browser) as BrowserHandOver }
            : {}),
        }
        : null,
      answeredSeq: (answered?.answers as number | null | undefined) ?? 0,
      approvals,
      marked: marked && marked.op === "mark"
        ? {
          seq: marked.seq as number,
          label: marked.label as string,
          byAgent: marked.origin === "agent",
          ...(dismissed?.dismissed ? { dismissed: true } : {}),
        }
        : null,
      decidedSeq: (decided?.seq as number | undefined) ?? 0,
    };
  }

  /**
   * Records that the human is looking at a session now. Looks less than
   * `VISIT_GAP_MS` apart are one visit, so `visitFrom` stays where the
   * visit before this one ended until the human has been away a while.
   */
  recordVisit(id: string, at: string): void {
    const row = this.#statement(
      "SELECT visit_at FROM sessions WHERE id = ?",
    ).get(id) as { visit_at: string | null } | undefined;
    if (!row) return;
    const last = row.visit_at;
    if (last && Date.parse(at) - Date.parse(last) < VISIT_GAP_MS) {
      this.#run("UPDATE sessions SET visit_at = ? WHERE id = ?", at, id);
    } else {
      this.#run(
        "UPDATE sessions SET visit_from = visit_at, visit_at = ? WHERE id = ?",
        at,
        id,
      );
    }
  }

  /**
   * How far the user has read what the session said in turns they did not
   * prompt: its log up to this seq has been on their screen, or they said
   * Got it. The overview keeps what is after it (`host.ts`, `#saidOf`).
   * Unlike `seen_seq`, opening the session does not move it.
   */
  readSeq(id: string): number {
    const row = this.#get("SELECT read_seq FROM sessions WHERE id = ?", id);
    return (row?.read_seq as number | undefined) ?? 0;
  }

  /** Moves `readSeq` forward; never back. */
  setReadSeq(id: string, seq: number): void {
    this.#run(
      "UPDATE sessions SET read_seq = ? WHERE id = ? AND read_seq < ?",
      seq,
      id,
      seq,
    );
  }

  /** Records how far the human has seen a session and dealt with it. */
  setSeen(id: string, seen: { seenSeq?: number; doneSeq?: number }): void {
    if (seen.seenSeq !== undefined) {
      this.#run(
        "UPDATE sessions SET seen_seq = ? WHERE id = ?",
        seen.seenSeq,
        id,
      );
    }
    if (seen.doneSeq !== undefined) {
      this.#run(
        "UPDATE sessions SET done_seq = ? WHERE id = ?",
        seen.doneSeq,
        id,
      );
    }
    this.#folds.peek<AttentionState | undefined, AttentionFold>(
      ATTENTION_FOLD,
      id,
    )?.setSeen(seen);
  }

  /** What the driver needs to resume a session that `StoredSession` omits. */
  sessionResumeState(
    id: string,
  ):
    | {
      providerStarted: boolean;
      sandboxWritePaths: string[];
      providerSessionId: string | null;
    }
    | undefined {
    const row = this.#get(
      `SELECT provider_started, sandbox_write_paths, provider_session_id
       FROM sessions WHERE id = ?`,
      id,
    );
    return row && {
      providerStarted: row.provider_started === 1,
      sandboxWritePaths: JSON.parse(row.sandbox_write_paths as string),
      providerSessionId: row.provider_session_id as string | null,
    };
  }

  updateSession(
    id: string,
    changes: Partial<
      Pick<
        StoredSession,
        | "title"
        | "mode"
        | "model"
        | "status"
        | "statusDetail"
        | "archived"
        | "parked"
        | "parkedUntil"
        | "private"
        | "pin"
        | "deadline"
        | "teamId"
        | "provider"
        | "profile"
        | "sandbox"
        | "cwd"
        | "repoRoot"
        | "groupRoot"
        | "parentId"
        | "overage"
        | "archiveRequest"
      > & {
        providerStarted: boolean;
        providerSessionId: string | null;
        sandboxWritePaths: string[];
      }
    >,
    { touch = true } = {},
  ): StoredSession | undefined {
    const columns: [string, SQLInputValue][] = [];
    if (changes.title !== undefined) columns.push(["title", changes.title]);
    if (changes.mode !== undefined) columns.push(["mode", changes.mode]);
    if (changes.model !== undefined) columns.push(["model", changes.model]);
    if (changes.status !== undefined) columns.push(["status", changes.status]);
    if (changes.statusDetail !== undefined) {
      columns.push(["status_detail", changes.statusDetail]);
    }
    if (changes.archived !== undefined) {
      columns.push(["archived", changes.archived ? 1 : 0]);
    }
    if (changes.parked !== undefined) {
      columns.push(["parked", changes.parked ? 1 : 0]);
    }
    if (changes.parkedUntil !== undefined) {
      columns.push(["parked_until", changes.parkedUntil]);
    }
    if (changes.private !== undefined) {
      columns.push(["private", changes.private ? 1 : 0]);
    }
    if (changes.pin !== undefined) {
      columns.push(["pin", changes.pin ? JSON.stringify(changes.pin) : null]);
    }
    if (changes.deadline !== undefined) {
      columns.push([
        "deadline",
        changes.deadline ? JSON.stringify(changes.deadline) : null,
      ]);
    }
    if (changes.teamId !== undefined) columns.push(["team_id", changes.teamId]);
    if (changes.provider !== undefined) {
      columns.push(["provider", changes.provider]);
    }
    if (changes.profile !== undefined) {
      columns.push(["profile", changes.profile]);
    }
    if (changes.sandbox !== undefined) {
      columns.push(["sandbox", changes.sandbox ? 1 : 0]);
    }
    if (changes.providerStarted !== undefined) {
      columns.push(["provider_started", changes.providerStarted ? 1 : 0]);
    }
    if (changes.providerSessionId !== undefined) {
      columns.push(["provider_session_id", changes.providerSessionId]);
    }
    if (changes.cwd !== undefined) columns.push(["cwd", changes.cwd]);
    if (changes.repoRoot !== undefined) {
      columns.push(["repo_root", changes.repoRoot]);
    }
    if (changes.groupRoot !== undefined) {
      columns.push(["group_root", changes.groupRoot]);
    }
    if (changes.parentId !== undefined) {
      columns.push(["parent_id", changes.parentId]);
    }
    if (changes.overage !== undefined) {
      columns.push(["overage", changes.overage]);
    }
    if (changes.archiveRequest !== undefined) {
      columns.push([
        "archive_request",
        changes.archiveRequest && JSON.stringify(changes.archiveRequest),
      ]);
    }
    if (changes.sandboxWritePaths !== undefined) {
      columns.push([
        "sandbox_write_paths",
        JSON.stringify(changes.sandboxWritePaths),
      ]);
    }
    if (touch) columns.push(["updated_at", this.#timestamp()]);
    if (columns.length > 0) {
      this.#run(
        `UPDATE sessions SET ${
          columns.map(([name]) => `${name} = ?`).join(", ")
        } WHERE id = ?`,
        ...columns.map(([, value]) => value),
        id,
      );
    }
    return this.session(id);
  }

  /**
   * Whether a session of this provider has run in this repository. Each
   * provider loads its own things from a directory, so trusting one with it
   * says nothing about the other.
   */
  repoKnown(repoRoot: string, provider: StoredSession["provider"]): boolean {
    if (
      this.#get(
        // A child that never started does not count: one an agent proposed
        // there and the user has not said yes to, or said no to.
        `SELECT 1 FROM sessions WHERE repo_root = ? AND provider = ?
           AND (parent_id IS NULL OR provider_started = 1) LIMIT 1`,
        repoRoot,
        provider,
      )
    ) return true;
    // A session that has since moved to another provider, or to another
    // directory, ran here too. A move recorded before sessions could change
    // directory does not name its repository: it was the one the next move
    // that does name one left, else the session's now.
    return this.#get(
      `SELECT 1 FROM sessions s JOIN events e ON e.session_id = s.id
         JOIN event_bodies eb ON eb.id = e.body
       WHERE e.kind = ? AND json_extract(eb.native, '$.from.provider') = ?
         AND coalesce(
           json_extract(eb.native, '$.from.repoRoot'),
           (SELECT json_extract(lb.native, '$.from.repoRoot') FROM events l
              JOIN event_bodies lb ON lb.id = l.body
            WHERE l.session_id = s.id AND l.kind = e.kind AND l.seq > e.seq
              AND json_extract(lb.native, '$.from.repoRoot') IS NOT NULL
            ORDER BY l.seq LIMIT 1),
           s.repo_root
         ) = ?
       LIMIT 1`,
      MOVED_KIND,
      provider,
      repoRoot,
    ) !== undefined;
  }

  /**
   * The repositories sessions have run in, most recently used first: each
   * session's primary checkout, never the linked worktree it worked in, and
   * a directory outside git as it is.
   */
  recentRepoRoots(): string[] {
    return this.#all(
      `SELECT repo_root FROM sessions WHERE role IS NOT 'claims'
       GROUP BY repo_root ORDER BY max(updated_at) DESC`,
    ).map((row) => row.repo_root as string);
  }

  // Events

  /**
   * Appends one event, giving it the session's next sequence number. The
   * number and the row are written in one transaction, so the log never has
   * a gap or a repeat.
   */
  appendEvent(sessionId: string, event: NewEvent): EventRecord {
    const record = this.#transaction(() => this.#appendEvent(sessionId, event));
    this.#folds.apply(record);
    return record;
  }

  /**
   * Appends events to several logs, all or none: the two ends of a bus
   * message are one fact.
   */
  appendEvents(entries: [sessionId: string, event: NewEvent][]): EventRecord[] {
    const records = this.#transaction(() =>
      entries.map(([sessionId, event]) => this.#appendEvent(sessionId, event))
    );
    for (const record of records) this.#folds.apply(record);
    return records;
  }

  #appendEvent(sessionId: string, event: NewEvent): EventRecord {
    const next = this.#get(
      `UPDATE sessions SET last_seq = last_seq + 1 WHERE id = ?
       RETURNING last_seq`,
      sessionId,
    );
    if (!next) throw new Error(`No session ${sessionId}`);
    const record: EventRecord = {
      ...event,
      sessionId,
      seq: next.last_seq as number,
      ts: this.#timestamp(),
    };
    const body = this.#get(
      "INSERT INTO event_bodies (native) VALUES (?) RETURNING id",
      JSON.stringify(record.native ?? null),
    )!.id as number;
    this.#run(
      `INSERT INTO events (session_id, seq, ts, source, kind, role, text,
         tool_name, tool_use_id, parent_tool_use_id, native_type, message_id,
         body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sessionId,
      record.seq,
      record.ts,
      record.source,
      record.kind,
      record.role,
      record.text,
      record.toolName,
      record.toolUseId,
      record.parentToolUseId,
      nativeField(record.native, "type"),
      nativeField(record.native, "messageId"),
      body,
    );
    // The complete message replaces the streaming deltas that built it.
    // They are drafts no reader is sent again, so they go, rather than
    // keep every token of every session forever. Only its own thread's:
    // a sub-agent finishing a message must not take the start of the
    // message the main thread is still streaming, or a page opening now
    // would get that message's deltas without the block they belong to.
    if (SUPERSEDING.has(record.kind)) {
      const gone = this.#all(
        `DELETE FROM events WHERE session_id = ? AND kind = ? AND seq < ?
           AND parent_tool_use_id IS ? RETURNING body`,
        sessionId,
        DELTA_KIND,
        record.seq,
        record.parentToolUseId,
      );
      for (const row of gone) {
        this.#run("DELETE FROM event_bodies WHERE id = ?", row.body as number);
      }
    }
    return record;
  }

  /** The newest event of a kind, optionally of one `native.type`. */
  lastEventOfKind(
    sessionId: string,
    kind: string,
    type?: string,
  ): EventRecord | undefined {
    const row = type === undefined
      ? this.#get(
        `SELECT * FROM ${EVENTS} WHERE session_id = ? AND kind = ?
         ORDER BY seq DESC LIMIT 1`,
        sessionId,
        kind,
      )
      : this.#get(
        `SELECT * FROM ${EVENTS} WHERE session_id = ? AND kind = ?
           AND native_type = ?
         ORDER BY seq DESC LIMIT 1`,
        sessionId,
        kind,
        type,
      );
    return row && eventFromRow(row);
  }

  /** The newest prompt the human typed into a session, if any. */
  lastHumanPrompt(sessionId: string): EventRecord | undefined {
    const row = this.#get(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND kind = 'helm.prompt'
         AND json_extract(native, '$.origin.kind') = 'human'
       ORDER BY seq DESC LIMIT 1`,
      sessionId,
    );
    return row && eventFromRow(row);
  }

  /**
   * The text of a session's own messages that contain `needle`, newest
   * first: what an HTML page it named is looked for in (`local-files.ts`).
   */
  messagesContaining(sessionId: string, needle: string, limit = 50): string[] {
    return this.#all(
      `SELECT text FROM events
       WHERE session_id = ? AND kind = 'assistant' AND text IS NOT NULL
         AND instr(text, ?) > 0
       ORDER BY seq DESC LIMIT ?`,
      sessionId,
      needle,
      limit,
    ).map((row) => row.text as string);
  }

  /**
   * A session's agent messages that hold an absolute path, the newest
   * `limit`, with their place and time: what its artifacts are read from.
   */
  messagesWithPaths(
    sessionId: string,
    limit = 2000,
  ): { seq: number; ts: string; text: string }[] {
    return this.#all(
      `SELECT seq, ts, text FROM events
       WHERE session_id = ? AND kind = 'assistant' AND text IS NOT NULL
         AND instr(text, '/') > 0 AND instr(text, '.') > 0
       ORDER BY seq DESC LIMIT ?`,
      sessionId,
      limit,
    ).map((row) => ({
      seq: row.seq as number,
      ts: row.ts as string,
      text: row.text as string,
    }));
  }

  /** How many events of a kind a session has after `afterSeq`. */
  countEventsOfKind(sessionId: string, kind: string, afterSeq: number): number {
    return this.#get(
      `SELECT count(*) AS n FROM events
       WHERE session_id = ? AND kind = ? AND seq > ?`,
      sessionId,
      kind,
      afterSeq,
    )!.n as number;
  }

  /** One event of a session's log. */
  event(sessionId: string, seq: number): EventRecord | undefined {
    const row = this.#get(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND seq = ?`,
      sessionId,
      seq,
    );
    return row && eventFromRow(row);
  }

  /** Events of the kinds given with `seq` in (`after`, `before`), oldest first. */
  eventsOfKinds(
    sessionId: string,
    kinds: string[],
    after: number,
    before = Number.MAX_SAFE_INTEGER,
    limit = 1000,
  ): EventRecord[] {
    return this.#all(
      `SELECT * FROM ${EVENTS}
       WHERE session_id = ? AND kind IN (${kinds.map(() => "?").join(", ")})
         AND seq > ? AND seq < ?
       ORDER BY seq LIMIT ?`,
      sessionId,
      ...kinds,
      after,
      before,
      limit,
    ).map(eventFromRow);
  }

  /**
   * The names of the tools a session's log shows called with `seq` in
   * (`after`, `before`).
   */
  toolsCalled(sessionId: string, after: number, before: number): string[] {
    return this.#all(
      `SELECT DISTINCT tool_name FROM events
       WHERE session_id = ? AND seq > ? AND seq < ? AND tool_name IS NOT NULL`,
      sessionId,
      after,
      before,
    ).map((row) => String(row.tool_name));
  }

  /** The newest events of the kinds given, newest first. */
  newestOfKinds(
    sessionId: string,
    kinds: string[],
    before: number,
    limit: number,
  ): EventRecord[] {
    return this.#all(
      `SELECT * FROM ${EVENTS}
       WHERE session_id = ? AND kind IN (${kinds.map(() => "?").join(", ")})
         AND seq < ?
       ORDER BY seq DESC LIMIT ?`,
      sessionId,
      ...kinds,
      before,
      limit,
    ).map(eventFromRow);
  }

  /**
   * Bus messages a session was sent and its agent has not been given: those
   * with no `helm.bus.delivered` beside them, less any the user declined to
   * pass on (`helm.bus.vetted` with `allow` false). Oldest first.
   */
  undeliveredBus(sessionId: string): EventRecord[] {
    return this.#folds.of(UNDELIVERED_BUS_FOLD, sessionId);
  }

  #undeliveredBusFromLog(sessionId: string): {
    received: EventRecord[];
    delivered: Set<string | null>;
    declined: Set<string | null>;
  } {
    // Three reads by kind, joined here: a correlated NOT EXISTS over
    // json_extract was quadratic in the session's bus traffic, and this runs
    // on every status change (docs/perf.md).
    const delivered = this.#messageIds(sessionId, ["helm.bus.delivered"]);
    const declined = new Set(
      this.#all(
        `SELECT message_id AS id FROM ${EVENTS}
         WHERE session_id = ? AND kind = 'helm.bus.vetted'
           AND NOT json_extract(native, '$.allow')`,
        sessionId,
      ).map((row) => (row.id as string | null) ?? null),
    );
    const received = this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND kind = 'helm.bus.received'
         AND json_extract(native, '$.delivery') IN ('prompt', 'logged')
       ORDER BY seq`,
      sessionId,
    ).map(eventFromRow).filter((event) => {
      const id = (event.native as { messageId?: unknown })?.messageId as
        | string
        | null;
      return !delivered.has(id) && !declined.has(id);
    });
    return { received, delivered, declined };
  }

  /** The `native.messageId`s of a session's events of these kinds. */
  #messageIds(sessionId: string, kinds: string[]): Set<string | null> {
    return new Set(
      this.#all(
        `SELECT message_id AS id FROM events
         WHERE session_id = ? AND kind IN (${kinds.map(() => "?").join(", ")})`,
        sessionId,
        ...kinds,
      ).map((row) => (row.id as string | null) ?? null),
    );
  }

  /**
   * How many turns of the bus's allowance these sessions have ever spent:
   * each message one of their agents was given, and each one of them sent
   * outside its family.
   */
  busDeliveries(sessionIds: string[]): number {
    if (sessionIds.length === 0) return 0;
    return this.#get(
      `SELECT count(*) AS n FROM events
       WHERE session_id IN (${sessionIds.map(() => "?").join(", ")})
         AND kind IN ('helm.bus.delivered', 'helm.bus.spent')`,
      ...sessionIds,
    )!.n as number;
  }

  /** A session's record of one message it was sent, by the message's id. */
  busReceived(sessionId: string, messageId: string): EventRecord | undefined {
    const row = this.#get(
      `SELECT * FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'helm.bus.received'
         AND message_id = ?
       ORDER BY seq DESC LIMIT 1`,
      sessionId,
      messageId,
    );
    return row && eventFromRow(row);
  }

  /** The user's answer to a message helm held for it, if they gave one. */
  busVetted(sessionId: string, messageId: string): EventRecord | undefined {
    const row = this.#get(
      `SELECT * FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'helm.bus.vetted'
         AND message_id = ?
       ORDER BY seq DESC LIMIT 1`,
      sessionId,
      messageId,
    );
    return row && eventFromRow(row);
  }

  /** How many messages helm holds for the user's yes, still unanswered. */
  busVetsOpen(sessionId: string): number {
    return this.#folds.of(BUS_VETS_FOLD, sessionId);
  }

  #busVetsFromLog(sessionId: string): {
    vets: (string | null)[];
    answered: Set<string | null>;
  } {
    const answered = this.#messageIds(sessionId, [
      "helm.bus.vetted",
      "helm.bus.delivered",
    ]);
    const vets = this.#all(
      `SELECT message_id AS id FROM events
       WHERE session_id = ? AND kind = 'helm.bus.vet'`,
      sessionId,
    ).map((row) => (row.id as string | null) ?? null);
    return { vets, answered };
  }

  /** The newest burn-watch and parking events of a family root. */
  busBurnState(sessionId: string): BurnFoldState {
    return this.#folds.of(BURN_FOLD, sessionId);
  }

  #burnFromLog(sessionId: string): BurnFoldState {
    return {
      parked: this.lastEventOfKind(sessionId, "helm.bus.parked"),
      refilled: this.lastEventOfKind(sessionId, "helm.bus.refilled"),
      burn: this.lastEventOfKind(sessionId, "helm.bus.burn"),
      burnOk: this.lastEventOfKind(sessionId, "helm.bus.burn-ok"),
    };
  }

  #foldLog(): FoldLog {
    return {
      attentionFromLog: (id) => this.#attentionFromLog(id),
      busVetsFromLog: (id) => this.#busVetsFromLog(id),
      undeliveredBusFromLog: (id) => this.#undeliveredBusFromLog(id),
      burnFromLog: (id) => this.#burnFromLog(id),
    };
  }

  /** Whether a session was ever sent a message, not a report, by another. */
  busHeardFrom(sessionId: string, from: string): boolean {
    return this.#get(
      `SELECT 1 AS n FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'helm.bus.received'
         AND native_type = 'message'
         AND json_extract(native, '$.from') = ? LIMIT 1`,
      sessionId,
      from,
    ) !== undefined;
  }

  /** Whether helm has already asked the user about a message it holds. */
  busVetAsked(sessionId: string, messageId: string): boolean {
    return this.#get(
      `SELECT 1 AS n FROM events
       WHERE session_id = ? AND kind = 'helm.bus.vet'
         AND message_id = ? LIMIT 1`,
      sessionId,
      messageId,
    ) !== undefined;
  }

  /** The newest message a session received that carried these words of the user. */
  busRelayReceived(
    sessionId: string,
    of: { sessionId: string; seq: number },
  ): EventRecord | undefined {
    const row = this.#get(
      `SELECT * FROM ${EVENTS}
       WHERE session_id = ? AND kind = 'helm.bus.received'
         AND json_extract(native, '$.relay.of.sessionId') = ?
         AND json_extract(native, '$.relay.of.seq') = ?
       ORDER BY seq DESC LIMIT 1`,
      sessionId,
      of.sessionId,
      of.seq,
    );
    return row && eventFromRow(row);
  }

  /** Events after `afterSeq`, oldest first, at most `limit` of them. */
  eventsAfter(
    sessionId: string,
    afterSeq: number,
    limit = Number.MAX_SAFE_INTEGER,
  ): EventRecord[] {
    return this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND seq > ?
       ORDER BY seq LIMIT ?`,
      sessionId,
      afterSeq,
      limit,
    ).map(eventFromRow);
  }

  /**
   * The newest `limit` events that are not deltas, plus every delta still
   * building a message, however many: a page that cut a streaming message's
   * first deltas off would show it with its beginning missing.
   */
  eventsTail(sessionId: string, limit: number): EventPage {
    const page = this.#page(sessionId, Number.MAX_SAFE_INTEGER, limit);
    const live = this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND kind = ? ORDER BY seq`,
      sessionId,
      DELTA_KIND,
    ).map(eventFromRow);
    if (live.length === 0) return page;
    return {
      events: [...page.events, ...live].sort((a, b) => a.seq - b.seq),
      hasMoreBefore: page.hasMoreBefore,
    };
  }

  /**
   * In order, the events of the given kinds, the calls of the given tools,
   * and the results of those calls: what the host folds to see what a
   * session has running, without reading the rest of its log.
   */
  eventsAbout(
    sessionId: string,
    kinds: string[],
    toolNames: string[],
  ): EventRecord[] {
    const list = (values: string[]) => values.map(() => "?").join(", ");
    return this.#all(
      `WITH calls AS (
         SELECT tool_use_id FROM events
         WHERE session_id = ? AND kind IN ('assistant', 'tool_use')
           AND tool_name IN (${list(toolNames)}) AND tool_use_id IS NOT NULL
       )
       SELECT * FROM ${EVENTS} WHERE session_id = ? AND (
         kind IN (${list(kinds)})
         OR (kind IN ('assistant', 'tool_use')
           AND tool_name IN (${list(toolNames)}))
         OR (kind = 'tool_result' AND tool_use_id IN (SELECT * FROM calls))
       ) ORDER BY seq`,
      sessionId,
      ...toolNames,
      sessionId,
      ...kinds,
      ...toolNames,
    ).map(eventFromRow);
  }

  /**
   * In order, what the host folds to see how full a session's context is:
   * the newest call each provider reports usage on, and every event that
   * says a window, a compaction or a move. Only the session's own thread's.
   */
  contextEvents(sessionId: string): EventRecord[] {
    const newest = (kind: string, condition: string) =>
      `seq = (SELECT seq FROM ${EVENTS} WHERE session_id = ?1
        AND kind = '${kind}'
        AND parent_tool_use_id IS NULL AND ${condition}
        ORDER BY seq DESC LIMIT 1)`;
    return this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ?1 AND (
         kind = '${MOVED_KIND}'
         OR (parent_tool_use_id IS NULL AND (
           kind IN ('${CLAUDE_WINDOW_KIND}', '${CLAUDE_COMPACT_KIND}')
           OR (kind = '${CODEX_ITEM_KIND}'
             AND instr(native, 'contextCompaction') > 0
             AND json_extract(native, '$.params.item.type')
               = 'contextCompaction')))
         OR ${
        newest(
          CLAUDE_USAGE_KIND,
          `json_extract(native, '$.message.model') != '<synthetic>'
           AND coalesce(json_extract(native, '$.message.usage.input_tokens'), 0)
             + coalesce(json_extract(native,
               '$.message.usage.cache_read_input_tokens'), 0)
             + coalesce(json_extract(native,
               '$.message.usage.cache_creation_input_tokens'), 0) > 0`,
        )
      }
         OR ${newest(CODEX_USAGE_KIND, "1")}
         OR ${
        newest(ACP_USAGE_KIND, "json_extract(native, '$.update.used') > 0")
      }
       ) ORDER BY seq`,
      sessionId,
    ).map(eventFromRow);
  }

  /**
   * The agent's messages and the tool results of a session that contain
   * `needle`, newest first, with the tool calls those results answer: how
   * the details rail finds the pull requests a session links to. Only those
   * after `afterSeq`.
   */
  eventsContaining(
    sessionId: string,
    needle: string,
    limit: number,
    afterSeq = 0,
  ): { events: EventRecord[]; calls: Map<string, EventRecord> } {
    const events = this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND seq > ?
         AND kind IN ('assistant', 'tool_result') AND instr(native, ?) > 0
       ORDER BY seq DESC LIMIT ?`,
      sessionId,
      afterSeq,
      needle,
      limit,
    ).map(eventFromRow);
    const ids = [
      ...new Set(
        events.filter((event) => event.kind === "tool_result")
          .map((event) => event.toolUseId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const calls = new Map<string, EventRecord>();
    if (ids.length > 0) {
      const rows = this.#all(
        `SELECT * FROM ${EVENTS} WHERE session_id = ?
           AND kind IN ('assistant', 'tool_use')
           AND tool_use_id IN (${ids.map(() => "?").join(", ")})`,
        sessionId,
        ...ids,
      );
      for (const call of rows.map(eventFromRow)) {
        calls.set(call.toolUseId!, call);
      }
    }
    return { events, calls };
  }

  /**
   * A session's calls of the given tools that name `needle` anywhere in
   * them, newest first: how helm finds who wrote a file it did not expect.
   */
  callsNaming(
    sessionId: string,
    toolNames: string[],
    needle: string,
    limit: number,
  ): EventRecord[] {
    return this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ?
         AND kind IN ('assistant', 'tool_use')
         AND tool_name IN (${toolNames.map(() => "?").join(", ")})
         AND instr(native, ?) > 0
       ORDER BY seq DESC LIMIT ?`,
      sessionId,
      ...toolNames,
      needle,
      limit,
    ).map(eventFromRow);
  }

  eventsBefore(sessionId: string, beforeSeq: number, limit: number): EventPage {
    return this.#page(sessionId, beforeSeq, limit);
  }

  #page(sessionId: string, beforeSeq: number, limit: number): EventPage {
    const rows = this.#all(
      `SELECT * FROM ${EVENTS} WHERE session_id = ? AND seq < ? AND kind != ?
       ORDER BY seq DESC LIMIT ?`,
      sessionId,
      beforeSeq,
      DELTA_KIND,
      limit + 1,
    );
    const hasMoreBefore = rows.length > limit;
    return {
      events: rows.slice(0, limit).reverse().map(eventFromRow),
      hasMoreBefore,
    };
  }

  // Commands and receipts

  /** Records a command. Returns false when its id was already recorded. */
  recordCommand(command: Command, sessionId: string | null): boolean {
    if (this.#get("SELECT 1 FROM commands WHERE id = ?", command.id)) {
      return false;
    }
    const { id, kind, issuedBy, ...payload } = command;
    this.#run(
      `INSERT INTO commands (id, session_id, kind, payload, issued_by,
         created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      sessionId,
      kind,
      JSON.stringify(payload),
      issuedBy,
      this.#timestamp(),
    );
    return true;
  }

  writeReceipt(
    receipt: Omit<Receipt, "updatedAt">,
  ): Receipt {
    const updatedAt = this.#timestamp();
    this.#run(
      `INSERT INTO receipts (command_id, session_id, status, result, error,
         updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (command_id) DO UPDATE SET session_id = excluded.session_id,
         status = excluded.status, result = excluded.result,
         error = excluded.error, updated_at = excluded.updated_at`,
      receipt.commandId,
      receipt.sessionId,
      receipt.status,
      receipt.result ? JSON.stringify(receipt.result) : null,
      receipt.error ? JSON.stringify(receipt.error) : null,
      updatedAt,
    );
    return { ...receipt, updatedAt };
  }

  receipt(commandId: string): Receipt | undefined {
    const row = this.#get(
      "SELECT * FROM receipts WHERE command_id = ?",
      commandId,
    );
    return row && receiptFromRow(row);
  }

  /**
   * Marks receipts a previous process left in flight as unknown: that process
   * is gone, and nothing says whether the provider acted.
   */
  recoverInFlightReceipts(): Receipt[] {
    const rows = this.#all(
      `UPDATE receipts SET status = 'unknown', updated_at = ?
       WHERE status = 'in-flight' RETURNING *`,
      this.#timestamp(),
    );
    return rows.map(receiptFromRow);
  }

  // Held acts

  createHeldAct(act: NewHeldAct): HeldAct {
    this.#run(
      `INSERT INTO held_acts (id, session_id, tool_name, input, digest,
         tool_use_id, agent_id, reason, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      act.id,
      act.sessionId,
      act.toolName,
      JSON.stringify(act.input),
      act.digest,
      act.toolUseId,
      act.agentId,
      act.reason,
      this.#timestamp(),
    );
    return this.heldAct(act.id)!;
  }

  heldAct(id: string): HeldAct | undefined {
    const row = this.#get("SELECT * FROM held_acts WHERE id = ?", id);
    return row && heldActFromRow(row);
  }

  pendingHeldActs(sessionId?: string): HeldAct[] {
    const rows = sessionId === undefined
      ? this.#all(
        "SELECT * FROM held_acts WHERE status = 'pending' ORDER BY created_at",
      )
      : this.#all(
        `SELECT * FROM held_acts WHERE status = 'pending' AND session_id = ?
         ORDER BY created_at`,
        sessionId,
      );
    return rows.map(heldActFromRow);
  }

  /**
   * Moves a pending held act to a final status. Returns undefined when it is
   * not pending, so an act is resolved at most once.
   */
  resolveHeldAct(
    id: string,
    status: Exclude<HeldActStatus, "pending">,
    resolvedBy: string | null,
    note: string | null,
  ): HeldAct | undefined {
    const row = this.#get(
      `UPDATE held_acts SET status = ?, resolved_at = ?, resolved_by = ?,
         note = ? WHERE id = ? AND status = 'pending' RETURNING *`,
      status,
      this.#timestamp(),
      resolvedBy,
      note,
      id,
    );
    return row && heldActFromRow(row);
  }

  // Open panels

  createPanel(panel: {
    id: string;
    sessionId: string;
    title: string;
    html: string;
    home?: PanelHome;
    source?: PanelSource;
    /** What the page may read (`panel-files.ts`). */
    files?: string[];
  }): OpenPanel {
    const now = this.#timestamp();
    this.#run(
      `INSERT INTO panels (id, session_id, title, html, revision, data,
         data_seq, sends, status, created_at, updated_at, home, source, files)
       VALUES (?, ?, ?, ?, 1, NULL, 0, '[]', 'open', ?, ?, ?, ?, ?)`,
      panel.id,
      panel.sessionId,
      panel.title,
      panel.html,
      now,
      now,
      panel.home ? JSON.stringify(panel.home) : null,
      panel.source ? JSON.stringify(panel.source) : null,
      panel.files?.length ? JSON.stringify(panel.files) : null,
    );
    return this.openPanel(panel.id)!;
  }

  /** The open panel that is a repository's home, whoever owns it. */
  homePanel(repo: string): OpenPanel | undefined {
    const row = this.#get(
      `SELECT * FROM panels WHERE status = 'open'
         AND json_extract(home, '$.repo') = ?`,
      repo,
    );
    return row && panelFromRow(row);
  }

  /** An open panel; undefined once it is closed. */
  openPanel(id: string): OpenPanel | undefined {
    const row = this.#get(
      "SELECT * FROM panels WHERE id = ? AND status = 'open'",
      id,
    );
    return row && panelFromRow(row);
  }

  /** A panel's title and whether it is still open; undefined if never made. */
  panelStanding(
    id: string,
  ): { sessionId: string; title: string; open: boolean } | undefined {
    const row = this.#get(
      "SELECT session_id, title, status FROM panels WHERE id = ?",
      id,
    );
    return row && {
      sessionId: row.session_id as string,
      title: row.title as string,
      open: row.status === "open",
    };
  }

  /** The paths an open panel's page may read; empty when none. */
  openPanelFiles(id: string): string[] {
    const row = this.#get(
      "SELECT files FROM panels WHERE id = ? AND status = 'open'",
      id,
    );
    return typeof row?.files === "string"
      ? JSON.parse(row.files) as string[]
      : [];
  }

  openPanelHtml(id: string): string | undefined {
    const row = this.#get(
      "SELECT html FROM panels WHERE id = ? AND status = 'open'",
      id,
    );
    return row ? row.html as string : undefined;
  }

  /** A session's artifact versions, oldest first. */
  artifactVersions(sessionId: string): ArtifactVersionRow[] {
    return this.#all(
      `SELECT * FROM artifact_versions WHERE session_id = ?
       ORDER BY artifact, version`,
      sessionId,
    ).map(versionFromRow);
  }

  /** One version, if it is the session's. */
  artifactVersion(
    sessionId: string,
    id: number,
  ): ArtifactVersionRow | undefined {
    const row = this.#get(
      "SELECT * FROM artifact_versions WHERE id = ? AND session_id = ?",
      id,
      sessionId,
    );
    return row && versionFromRow(row);
  }

  /** An artifact's newest version. */
  latestArtifactVersion(
    sessionId: string,
    artifact: string,
  ): ArtifactVersionRow | undefined {
    const row = this.#get(
      `SELECT * FROM artifact_versions WHERE session_id = ? AND artifact = ?
       ORDER BY version DESC LIMIT 1`,
      sessionId,
      artifact,
    );
    return row && versionFromRow(row);
  }

  /**
   * The artifact the agent published whose newest version is this path or
   * panel, the most lately published first; undefined if none.
   */
  publishedArtifactOf(
    sessionId: string,
    of: { path: string } | { panelId: string },
  ): string | undefined {
    const [column, value] = "path" in of
      ? ["path", of.path]
      : ["panel_id", of.panelId];
    const row = this.#get(
      `SELECT v.artifact FROM artifact_versions v
       WHERE v.session_id = ? AND v.artifact LIKE 'a%' AND v.${column} = ?
         AND v.version = (SELECT max(version) FROM artifact_versions w
           WHERE w.session_id = v.session_id AND w.artifact = v.artifact)
       ORDER BY v.id DESC LIMIT 1`,
      sessionId,
      value,
    );
    return row ? row.artifact as string : undefined;
  }

  /** The paths of the pages a session's agent published, any version. */
  publishedPagePaths(sessionId: string): string[] {
    return this.#all(
      `SELECT DISTINCT path FROM artifact_versions
       WHERE session_id = ? AND origin = 'published' AND kind = 'page'
         AND path IS NOT NULL`,
      sessionId,
    ).map((row) => row.path as string);
  }

  /** How many versions a session's artifacts have. */
  artifactVersionCount(sessionId: string): number {
    return this.#get(
      "SELECT count(*) AS n FROM artifact_versions WHERE session_id = ?",
      sessionId,
    )!.n as number;
  }

  /** The session a panel is of, open or closed. */
  sessionOfPanel(id: string): string | undefined {
    const row = this.#get("SELECT session_id FROM panels WHERE id = ?", id);
    return row ? row.session_id as string : undefined;
  }

  /** How many artifacts a session's agent has published. */
  publishedArtifactCount(sessionId: string): number {
    return this.#get(
      `SELECT count(DISTINCT artifact) AS n FROM artifact_versions
       WHERE session_id = ? AND artifact LIKE 'a%'`,
      sessionId,
    )!.n as number;
  }

  /** Records a version; its number is one past the artifact's newest. */
  addArtifactVersion(
    version: Omit<ArtifactVersionRow, "id" | "version" | "createdAt">,
  ): ArtifactVersionRow {
    const row = this.#get(
      `INSERT INTO artifact_versions (session_id, artifact, version, kind,
         path, panel_id, title, note, seq, origin, sha256, size, type,
         created_at)
       VALUES (?, ?, (SELECT coalesce(max(version), 0) + 1
         FROM artifact_versions WHERE session_id = ? AND artifact = ?),
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING *`,
      version.sessionId,
      version.artifact,
      version.sessionId,
      version.artifact,
      version.kind,
      version.path ?? null,
      version.panelId ?? null,
      version.title,
      version.note ?? null,
      version.seq,
      version.origin,
      version.sha256,
      version.size,
      version.type,
      this.#timestamp(),
    )!;
    return versionFromRow(row);
  }

  /** The bytes every distinct snapshot holds, together. */
  artifactBytes(): number {
    return this.#get(
      `SELECT coalesce(sum(size), 0) AS n FROM (
         SELECT sha256, max(size) AS size FROM artifact_versions
         GROUP BY sha256)`,
    )!.n as number;
  }

  /**
   * Versions that may go to keep within the budget, in the order they go:
   * never an artifact's newest; archived sessions' first, then the oldest.
   */
  prunableArtifactVersions(limit: number): ArtifactVersionRow[] {
    return this.#all(
      `SELECT v.* FROM artifact_versions v
       LEFT JOIN sessions s ON s.id = v.session_id
       WHERE v.version < (SELECT max(version) FROM artifact_versions w
         WHERE w.session_id = v.session_id AND w.artifact = v.artifact)
       ORDER BY coalesce(s.archived, 0) DESC, v.created_at, v.id
       LIMIT ?`,
      limit,
    ).map(versionFromRow);
  }

  /**
   * Drops a version; returns its hash if no version holds those bytes any
   * longer, for the caller to delete them.
   */
  dropArtifactVersion(id: number): string | undefined {
    const row = this.#get(
      "DELETE FROM artifact_versions WHERE id = ? RETURNING sha256",
      id,
    );
    if (!row) return undefined;
    const sha = row.sha256 as string;
    const still = this.#get(
      "SELECT 1 AS n FROM artifact_versions WHERE sha256 = ? LIMIT 1",
      sha,
    );
    return still ? undefined : sha;
  }

  /** A closed panel's last html; undefined unless it is closed. */
  closedPanelHtml(id: string): string | undefined {
    const row = this.#get(
      "SELECT html FROM panels WHERE id = ? AND status = 'closed'",
      id,
    );
    return row ? row.html as string : undefined;
  }

  /** Every panel a session opened, open or closed, oldest first. */
  sessionPanels(sessionId: string): {
    id: string;
    title: string;
    status: "open" | "closed";
    createdAt: string;
    updatedAt: string;
    closedAt?: string;
    home: boolean;
    seq: number;
  }[] {
    // Each panel's newest event in the log, read from the event's body.
    return this.#all(
      `SELECT p.id, p.title, p.status, p.created_at, p.updated_at,
         p.closed_at, p.home, last.seq
       FROM panels p LEFT JOIN (
         SELECT json_extract(b.native, '$.panelId') AS panel_id,
           max(e.seq) AS seq
         FROM events e JOIN event_bodies b ON b.id = e.body
         WHERE e.session_id = ? AND e.kind LIKE 'helm.panel.%'
         GROUP BY panel_id
       ) last ON last.panel_id = p.id
       WHERE p.session_id = ? ORDER BY p.created_at`,
      sessionId,
      sessionId,
    ).map((row) => ({
      id: row.id as string,
      title: row.title as string,
      status: row.status === "open" ? "open" : "closed",
      createdAt: row.created_at as string,
      updatedAt: (row.updated_at ?? row.created_at) as string,
      ...(row.closed_at ? { closedAt: row.closed_at as string } : {}),
      home: row.home !== null,
      seq: (row.seq ?? 0) as number,
    }));
  }

  openPanels(sessionId?: string): OpenPanel[] {
    const rows = sessionId === undefined
      ? this.#all(
        "SELECT * FROM panels WHERE status = 'open' ORDER BY created_at",
      )
      : this.#all(
        `SELECT * FROM panels WHERE status = 'open' AND session_id = ?
         ORDER BY created_at`,
        sessionId,
      );
    return rows.map(panelFromRow);
  }

  /** What an open panel is served from: its files, and what was last read. */
  openPanelContent(id: string):
    | { sessionId: string; html: string; data?: string; source?: PanelSource }
    | undefined {
    const row = this.#get(
      `SELECT session_id, html, data, source FROM panels
       WHERE id = ? AND status = 'open'`,
      id,
    );
    const source = row && sourceFromRow(row);
    return row && {
      sessionId: row.session_id as string,
      html: row.html as string,
      ...(row.data === null ? {} : { data: row.data as string }),
      ...(source ? { source } : {}),
    };
  }

  /**
   * Replaces an open panel's html, its pushed data, or both, by the agent.
   * `source` replaces the files it is read from; null says none. `files`
   * replaces what the page may read.
   */
  updatePanel(
    id: string,
    change: {
      html?: string;
      data?: string;
      source?: PanelSource | null;
      files?: string[];
    },
  ): OpenPanel | undefined {
    const row = this.#get(
      `UPDATE panels SET
         html = COALESCE(?, html),
         revision = revision + (CASE WHEN ? IS NULL THEN 0 ELSE 1 END),
         data = COALESCE(?, data),
         data_seq = data_seq + (CASE WHEN ? IS NULL THEN 0 ELSE 1 END),
         source = CASE WHEN ? THEN ? ELSE source END,
         files = CASE WHEN ? THEN ? ELSE files END,
         updated_at = ?
       WHERE id = ? AND status = 'open' RETURNING *`,
      change.html ?? null,
      change.html ?? null,
      change.data ?? null,
      change.data ?? null,
      change.source === undefined ? 0 : 1,
      change.source ? JSON.stringify(change.source) : null,
      change.files === undefined ? 0 : 1,
      change.files?.length ? JSON.stringify(change.files) : null,
      this.#timestamp(),
      id,
    );
    return row && panelFromRow(row);
  }

  /**
   * Keeps what a panel's files held when its page was served: no new
   * revision, since the page being loaded is the one that has it, and the
   * data counted as pushed, so running pages are given it.
   */
  refreshPanel(
    id: string,
    read: { html?: string; data?: string; source: PanelSource },
  ): OpenPanel | undefined {
    const changed = read.html !== undefined || read.data !== undefined;
    const row = this.#get(
      `UPDATE panels SET
         html = COALESCE(?, html),
         data = COALESCE(?, data),
         data_seq = data_seq + (CASE WHEN ? IS NULL THEN 0 ELSE 1 END),
         source = ?,
         updated_at = CASE WHEN ? THEN ? ELSE updated_at END
       WHERE id = ? AND status = 'open' RETURNING *`,
      read.html ?? null,
      read.data ?? null,
      read.data ?? null,
      JSON.stringify(read.source),
      changed ? 1 : 0,
      this.#timestamp(),
      id,
    );
    return row && panelFromRow(row);
  }

  /** Records a send, keeping the newest `PANEL_SENDS_KEPT`. */
  addPanelSend(id: string, send: PanelSend): OpenPanel | undefined {
    const panel = this.openPanel(id);
    if (!panel) return undefined;
    const sends = [...panel.sends, send].slice(-PANEL_SENDS_KEPT);
    this.#run(
      "UPDATE panels SET sends = ? WHERE id = ? AND status = 'open'",
      JSON.stringify(sends),
      id,
    );
    return this.openPanel(id);
  }

  /** Closes an open panel; undefined if it was not open. */
  closePanel(id: string): OpenPanel | undefined {
    const row = this.#get(
      `UPDATE panels SET status = 'closed', closed_at = ?
       WHERE id = ? AND status = 'open' RETURNING *`,
      this.#timestamp(),
      id,
    );
    return row && panelFromRow(row);
  }

  /** The repository's home closed last, if any was ever closed. */
  lastClosedHome(repo: string): OpenPanel | undefined {
    const row = this.#get(
      `SELECT * FROM panels WHERE status = 'closed'
         AND json_extract(home, '$.repo') = ?
       ORDER BY closed_at DESC, created_at DESC LIMIT 1`,
      repo,
    );
    return row && panelFromRow(row);
  }

  /** Opens a closed panel again, as it was; undefined if it was not closed. */
  reopenPanel(id: string): OpenPanel | undefined {
    const row = this.#get(
      `UPDATE panels SET status = 'open', closed_at = NULL
       WHERE id = ? AND status = 'closed' RETURNING *`,
      id,
    );
    return row && panelFromRow(row);
  }

  // Limits

  writeLimit(limit: Omit<ProfileLimit, "updatedAt">): void {
    this.#run(
      `INSERT INTO profile_limits (profile, window, status, utilization,
         resets_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (profile, window) DO UPDATE SET status = excluded.status,
         utilization = excluded.utilization, resets_at = excluded.resets_at,
         updated_at = excluded.updated_at`,
      limit.profile,
      limit.window,
      limit.status,
      limit.utilization,
      limit.resetsAt,
      this.#timestamp(),
    );
    this.#sampleLimit(limit);
  }

  /**
   * Keeps a figure for the forecast: when it or its reset changed, or the
   * last kept is `SAMPLE_EVERY_MS` old. Prunes what is past `SAMPLES_KEPT_MS`.
   */
  #sampleLimit(limit: Omit<ProfileLimit, "updatedAt">): void {
    if (limit.utilization === null) return;
    const at = this.#now().getTime();
    const last = this.#get(
      `SELECT utilization, resets_at, at FROM limit_samples
       WHERE profile = ? AND window = ? ORDER BY at DESC LIMIT 1`,
      limit.profile,
      limit.window,
    );
    if (
      last && last.utilization === limit.utilization &&
      last.resets_at === limit.resetsAt &&
      at - (last.at as number) < SAMPLE_EVERY_MS
    ) return;
    this.#run(
      `INSERT INTO limit_samples (profile, window, utilization, resets_at, at)
       VALUES (?, ?, ?, ?, ?)`,
      limit.profile,
      limit.window,
      limit.utilization,
      limit.resetsAt,
      at,
    );
    this.#run(
      "DELETE FROM limit_samples WHERE at < ?",
      at - SAMPLES_KEPT_MS,
    );
  }

  /**
   * For the burn view (docs/burn.md): each session updated since `since`
   * (ISO) with its events of these kinds logged since then, oldest first,
   * and the newest of `before` kinds logged before it. Only the fields the
   * meter and the view read are kept of `native`, so a day of a busy log is
   * not parsed whole.
   */
  burnEvents(
    since: string,
    kinds: string[],
    before: string[],
  ): Map<string, { starter: EventRecord | null; events: BurnEvent[] }> {
    const out = new Map<
      string,
      { starter: EventRecord | null; events: BurnEvent[] }
    >();
    const ids = this.#all(
      "SELECT id FROM sessions WHERE updated_at >= ?",
      since,
    ).map((row) => row.id as string);
    for (const id of ids) {
      const events = this.#all(
        `SELECT kind, text, json_object(
           'message', json_object(
             'id', json_extract(native, '$.message.id'),
             'usage', json_extract(native, '$.message.usage')),
           'usage', json_extract(native, '$.usage'),
           'params', json_extract(native, '$.params'),
           'origin', json_extract(native, '$.origin'),
           'issuedBy', json_extract(native, '$.issuedBy'),
           'heldAct', json_object(
             'digest', json_extract(native, '$.heldAct.digest'),
             'toolName', json_extract(native, '$.heldAct.toolName'))
         ) AS slim, seq
         FROM ${EVENTS}
         WHERE session_id = ? AND kind IN (${
          kinds.map(() => "?").join(", ")
        }) AND ts >= ?
         ORDER BY seq`,
        id,
        ...kinds,
        since,
      ).map((row): BurnEvent => ({
        seq: row.seq as number,
        kind: row.kind as string,
        text: row.text as string | null,
        native: JSON.parse(row.slim as string),
      }));
      if (events.length === 0) continue;
      const starter = this.#get(
        `SELECT * FROM ${EVENTS}
         WHERE session_id = ? AND kind IN (${
          before.map(() => "?").join(", ")
        }) AND seq < ?
         ORDER BY seq DESC LIMIT 1`,
        id,
        ...before,
        events[0].seq,
      );
      out.set(id, { starter: starter ? eventFromRow(starter) : null, events });
    }
    return out;
  }

  /** The figures kept for a window since `since` (ms), oldest first. */
  limitSamples(since: number, window: string): LimitSample[] {
    return this.#all(
      `SELECT * FROM limit_samples WHERE window = ? AND at >= ?
       ORDER BY at`,
      window,
      since,
    ).map((row) => ({
      profile: row.profile as string,
      window: row.window as string,
      utilization: row.utilization as number,
      resetsAt: row.resets_at as number | null,
      at: row.at as number,
    }));
  }

  limits(): ProfileLimit[] {
    return this.#all("SELECT * FROM profile_limits ORDER BY profile, window")
      .map((row) => ({
        profile: row.profile as string,
        window: row.window as string,
        status: row.status as string,
        utilization: row.utilization as number | null,
        resetsAt: row.resets_at as number | null,
        updatedAt: row.updated_at as string,
      }));
  }

  /** Clears sub-agents from the sidebar, or puts them back. */
  setSubagentsCleared(
    sessionId: string,
    ids: string[],
    cleared: boolean,
  ): void {
    const at = this.#timestamp();
    this.#transaction(() => {
      for (const id of ids) {
        if (cleared) {
          this.#run(
            `INSERT OR IGNORE INTO cleared_subagents
              (session_id, subagent_id, cleared_at) VALUES (?, ?, ?)`,
            sessionId,
            id,
            at,
          );
        } else {
          this.#run(
            `DELETE FROM cleared_subagents
              WHERE session_id = ? AND subagent_id = ?`,
            sessionId,
            id,
          );
        }
      }
    });
  }

  /** The ids of a session's sub-agents cleared from the sidebar. */
  // Machines

  grantMachine(sessionId: string, machine: string, grantedBy: string): void {
    this.#run(
      "INSERT OR REPLACE INTO session_machines VALUES (?, ?, ?, ?)",
      sessionId,
      machine,
      grantedBy,
      this.#timestamp(),
    );
  }

  revokeMachine(sessionId: string, machine: string): void {
    this.#run(
      "DELETE FROM session_machines WHERE session_id = ? AND machine = ?",
      sessionId,
      machine,
    );
  }

  sessionMachines(
    sessionId: string,
  ): { machine: string; grantedAt: string }[] {
    return this.#all(
      "SELECT machine, granted_at FROM session_machines " +
        "WHERE session_id = ? ORDER BY machine",
      sessionId,
    ).map((row) => ({
      machine: row.machine as string,
      grantedAt: row.granted_at as string,
    }));
  }

  // The browser

  /** Lets a session use the browser, on `sites` or with `null` on any. */
  grantBrowser(
    sessionId: string,
    grantedBy: string,
    sites: readonly string[] | null = null,
  ): void {
    this.#run(
      "INSERT OR REPLACE INTO session_browser VALUES (?, ?, ?, ?)",
      sessionId,
      grantedBy,
      this.#timestamp(),
      sites === null ? null : JSON.stringify(sites),
    );
  }

  revokeBrowser(sessionId: string): void {
    this.#run("DELETE FROM session_browser WHERE session_id = ?", sessionId);
  }

  /**
   * Whether a human lets the session use helm's browser, and on which
   * sites (`null`: any). Undefined when they do not.
   */
  sessionBrowser(
    sessionId: string,
  ): { sites: string[] | null } | undefined {
    const [row] = this.#all(
      "SELECT sites FROM session_browser WHERE session_id = ?",
      sessionId,
    );
    if (!row) return undefined;
    return {
      sites: typeof row.sites === "string"
        ? JSON.parse(row.sites) as string[]
        : null,
    };
  }

  /** The profiles the user paused (see `#setProfilePaused` in host.ts). */
  pausedProfiles(): Set<string> {
    return new Set(
      this.#all("SELECT profile FROM paused_profiles").map((row) =>
        row.profile as string
      ),
    );
  }

  /** The email each profile was last seen signed in to. */
  profileEmails(): Record<string, string> {
    return Object.fromEntries(
      this.#all("SELECT profile, email FROM profile_emails").map((row) => [
        row.profile as string,
        row.email as string,
      ]),
    );
  }

  /** Remembers the email a profile's provider says it is signed in to. */
  rememberProfileEmail(profile: string, email: string): void {
    this.#run(
      "INSERT INTO profile_emails (profile, email, seen_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(profile) DO UPDATE SET email = excluded.email, " +
        "seen_at = excluded.seen_at",
      profile,
      email,
      new Date().toISOString(),
    );
  }

  setProfilePaused(profile: string, paused: boolean, by: string): void {
    if (paused) {
      this.#run(
        "INSERT OR IGNORE INTO paused_profiles (profile, paused_at, " +
          "paused_by) VALUES (?, ?, ?)",
        profile,
        new Date().toISOString(),
        by,
      );
    } else {
      this.#run("DELETE FROM paused_profiles WHERE profile = ?", profile);
    }
  }

  /**
   * Whether the user made a new worktree the default for a repository's new
   * sessions (true) or not (false); undefined when they never said.
   */
  /** What the user said each repository holds, by its primary checkout. */
  repoKinds(): Map<string, "code" | "notes"> {
    return new Map(
      this.#all("SELECT repo_root, kind FROM repo_kind").map((row) => [
        row.repo_root as string,
        row.kind === "notes" ? "notes" : "code",
      ]),
    );
  }

  setRepoKind(repoRoot: string, kind: "code" | "notes", by: string): void {
    this.#run(
      "INSERT INTO repo_kind (repo_root, kind, set_at, set_by) " +
        "VALUES (?, ?, ?, ?) ON CONFLICT (repo_root) DO UPDATE SET " +
        "kind = excluded.kind, set_at = excluded.set_at, " +
        "set_by = excluded.set_by",
      repoRoot,
      kind,
      new Date().toISOString(),
      by,
    );
  }

  repoWorktree(repoRoot: string): boolean | undefined {
    const row = this.#all(
      "SELECT worktree FROM repo_worktree WHERE repo_root = ?",
      repoRoot,
    )[0];
    return row ? row.worktree === 1 : undefined;
  }

  setRepoWorktree(repoRoot: string, worktree: boolean, by: string): void {
    this.#run(
      "INSERT INTO repo_worktree (repo_root, worktree, set_at, set_by) " +
        "VALUES (?, ?, ?, ?) ON CONFLICT (repo_root) DO UPDATE SET " +
        "worktree = excluded.worktree, set_at = excluded.set_at, " +
        "set_by = excluded.set_by",
      repoRoot,
      worktree ? 1 : 0,
      new Date().toISOString(),
      by,
    );
  }

  clearedSubagents(sessionId: string): Set<string> {
    return new Set(
      this.#all(
        "SELECT subagent_id FROM cleared_subagents WHERE session_id = ?",
        sessionId,
      ).map((row) => row.subagent_id as string),
    );
  }

  /** Every dream (`dreams.ts`), in rank order. */
  dreams(): Dream[] {
    return this.#all("SELECT dream FROM dreams ORDER BY rank").flatMap(
      (row) => {
        try {
          return [JSON.parse(row.dream as string) as Dream];
        } catch {
          return [];
        }
      },
    );
  }

  putDream(dream: Dream): void {
    this.#run(
      `INSERT INTO dreams (id, status, rank, dream) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET status = excluded.status,
         rank = excluded.rank, dream = excluded.dream`,
      dream.id,
      dream.status,
      dream.rank,
      JSON.stringify(dream),
    );
  }

  /** The user's allow rules (`allow-rules.ts`), oldest first. */
  allowRules(): AllowRule[] {
    return this.#all("SELECT rule FROM allow_rules ORDER BY created_at, id")
      .flatMap((row) => {
        try {
          return [JSON.parse(row.rule as string) as AllowRule];
        } catch {
          return [];
        }
      });
  }

  putAllowRule(rule: AllowRule): void {
    this.#run(
      `INSERT INTO allow_rules (id, created_at, rule) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET rule = excluded.rule`,
      rule.id,
      rule.createdAt,
      JSON.stringify(rule),
    );
  }

  /** Whether there was such a rule to delete. */
  deleteAllowRule(id: string): boolean {
    const had = this.#get("SELECT id FROM allow_rules WHERE id = ?", id);
    this.#run("DELETE FROM allow_rules WHERE id = ?", id);
    return had !== undefined;
  }

  /** The lifecycle watch's entries (`lifecycle-watch.ts`). */
  lifecycleWatches(): WatchEntry[] {
    return this.#all("SELECT entry FROM lifecycle_watch").flatMap((row) => {
      try {
        return [JSON.parse(row.entry as string) as WatchEntry];
      } catch {
        return [];
      }
    });
  }

  saveLifecycleWatch(entry: WatchEntry): void {
    this.#run(
      `INSERT INTO lifecycle_watch (session_id, entry) VALUES (?, ?)
       ON CONFLICT (session_id) DO UPDATE SET entry = excluded.entry`,
      entry.sessionId,
      JSON.stringify(entry),
    );
  }

  dropLifecycleWatch(sessionId: string): void {
    this.#run("DELETE FROM lifecycle_watch WHERE session_id = ?", sessionId);
  }

  /** Records one attempt to spend an account's usage-limit reset. */
  recordResetSpend(spend: {
    at: string;
    profile: string;
    offer: string | null;
    label: string | null;
    key: string;
    outcome: string;
    issuedBy: string;
    before: unknown;
    after: unknown;
  }): void {
    this.#run(
      `INSERT INTO reset_spends
         (at, profile, offer, label, key, outcome, issued_by, usage_before,
          usage_after)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      spend.at,
      spend.profile,
      spend.offer,
      spend.label,
      spend.key,
      spend.outcome,
      spend.issuedBy,
      JSON.stringify(spend.before),
      JSON.stringify(spend.after),
    );
  }

  /** The newest attempt to spend a reset on an account, if any. */
  lastResetSpend(profile: string): ResetSpend | null {
    const [row] = this.#all(
      `SELECT at, outcome, label FROM reset_spends
       WHERE profile = ? ORDER BY id DESC LIMIT 1`,
      profile,
    );
    return row
      ? {
        at: row.at as string,
        outcome: row.outcome as string,
        label: row.label as string | null,
      }
      : null;
  }

  /** Each account's resume queue state, as JSON read back (unchecked). */
  resumeQueues(): Map<string, unknown> {
    return new Map(
      this.#all("SELECT profile, state FROM resume_queues").flatMap((row) => {
        try {
          return [[row.profile as string, JSON.parse(row.state as string)]];
        } catch {
          return [];
        }
      }),
    );
  }

  /** Keeps an account's resume queue state; null drops it. */
  saveResumeQueue(profile: string, state: unknown | null): void {
    if (state === null) {
      this.#run("DELETE FROM resume_queues WHERE profile = ?", profile);
      return;
    }
    this.#run(
      `INSERT INTO resume_queues (profile, state) VALUES (?, ?)
       ON CONFLICT (profile) DO UPDATE SET state = excluded.state`,
      profile,
      JSON.stringify(state),
    );
  }
}

/** An event's whole spoken text from its native, else its stored preview. */
function wholeText(row: Record<string, unknown>): string {
  try {
    const whole = spokenText(JSON.parse(String(row.native)));
    if (whole) return whole;
  } catch {
    // A native that is not JSON keeps its preview.
  }
  return row.text as string;
}
