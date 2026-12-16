/**
 * The claims' durable state, in the host's SQLite file beside the event log.
 * A claim's row is its current state; `claim_history` is the append-only
 * record of every change to it and who made it, and sources are only ever
 * added.
 *
 * Two things live here. `ClaimLedger` is the claims themselves, their
 * sources and their links: the part the ACE wants engine has its own store
 * for, kept behind that interface so it can be synced there or replaced by
 * it (`docs/claims.md`, "Glidepath"). The rest is helm's own bookkeeping
 * around them: the queue of typed messages, runs, questions, wordings and
 * the gardener's suggestions.
 */

import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { isActive, REPLY_AGENT, statusOf } from "./policy.ts";
import type {
  AppliedChange,
  Claim,
  ClaimChange,
  ClaimClass,
  ClaimLink,
  ClaimLoad,
  ClaimsRun,
  ContextNote,
  InstructionsVersion,
  Integrity,
  LinkType,
  Proposal,
  Question,
  QuestionAnswer,
  QuestionOption,
  QuestionSide,
  QueuedSteer,
  Reply,
  ReplyOutcome,
  Resolution,
  Scope,
  Source,
  Wording,
} from "./types.ts";

/**
 * A claims table from before status was derived from marks kept it in a
 * `status` column, with no `retracted` or `beside`. This moves such a
 * database over, once, in the caller's transaction: each old status becomes
 * the marks that derive it, and anything the old code left tellable only
 * because of its status (a rejected claim was never held) stays untold. The
 * column goes last, so a move that fails part way is tried again whole.
 */
function migrateStatus(db: DatabaseSync): void {
  const columns = (db.prepare("PRAGMA table_info(claims)").all() as Row[])
    .map((row) => row.name as string);
  if (!columns.includes("status")) return;
  if (!columns.includes("retracted")) {
    db.exec(
      "ALTER TABLE claims ADD COLUMN retracted INTEGER NOT NULL DEFAULT 0",
    );
  }
  if (!columns.includes("beside")) {
    db.exec("ALTER TABLE claims ADD COLUMN beside TEXT");
  }
  db.exec(`
    UPDATE claims SET retracted = 1, held = 1 WHERE status = 'retracted';
    UPDATE claims SET retracted = 1, held = 1, superseded_by = NULL
      WHERE status = 'superseded'
        AND (superseded_by IS NULL OR superseded_by = ''
          OR superseded_by NOT IN (SELECT id FROM claims));
    UPDATE claims SET held = 1 WHERE status = 'superseded';
    UPDATE claims SET superseded_by = NULL
      WHERE status NOT IN ('superseded', 'retracted');
    UPDATE claims SET integrity = 'unscreened', held = 1
      WHERE status = 'uncertain';
    UPDATE claims SET held = 1, beside = (
        SELECT CASE WHEN l.claim_id = claims.id THEN l.target ELSE l.claim_id END
        FROM claim_links l
        WHERE l.type = 'conflictsWith' AND l.state != 'rejected'
          AND (l.claim_id = claims.id OR l.target = claims.id)
        ORDER BY l.id LIMIT 1
      ) WHERE status = 'disputed';
    UPDATE claims SET integrity = 'unscreened'
      WHERE status = 'disputed' AND beside IS NULL;
  `);
  // What an answer changed, kept so it can be taken back, named `status`.
  const answered = db.prepare(
    "SELECT id, answer FROM claim_questions WHERE answer IS NOT NULL",
  ).all() as Row[];
  const save = db.prepare("UPDATE claim_questions SET answer = ? WHERE id = ?");
  for (const row of answered) {
    let answer: { undo?: { before?: Row; after?: Row }[] };
    try {
      answer = JSON.parse(row.answer as string);
    } catch {
      continue;
    }
    let changed = false;
    for (const entry of answer.undo ?? []) {
      const before = entry.before?.status;
      const after = entry.after?.status;
      if (before === undefined && after === undefined) continue;
      changed = true;
      delete entry.before?.status;
      delete entry.after?.status;
      // Withdrawing is the one change of status alone that marks now say.
      if (
        entry.before && entry.after &&
        (before === "retracted") !== (after === "retracted")
      ) {
        entry.before.retracted = before === "retracted";
        entry.after.retracted = after === "retracted";
      }
    }
    if (changed) save.run(JSON.stringify(answer), row.id as string);
  }
  db.exec("ALTER TABLE claims DROP COLUMN status");
}

/**
 * Columns added since a database was made, each with a default that leaves
 * every row what it was: a claim nobody has classed reads as a nudge, and a
 * quote from before repeats were counted was typed to a session not known
 * to have been told its claim.
 */
function addColumns(db: DatabaseSync): void {
  const missing = (table: string, column: string) =>
    !(db.prepare(`PRAGMA table_info(${table})`).all() as Row[])
      .some((row) => row.name === column);
  if (missing("claims", "class")) {
    db.exec(
      "ALTER TABLE claims ADD COLUMN class TEXT NOT NULL DEFAULT 'nudge'",
    );
  }
  if (missing("claims", "class_by")) {
    db.exec("ALTER TABLE claims ADD COLUMN class_by TEXT");
  }
  if (missing("claims", "sent_at")) {
    db.exec("ALTER TABLE claims ADD COLUMN sent_at TEXT");
  }
  if (missing("claim_sources", "told")) {
    db.exec(
      "ALTER TABLE claim_sources ADD COLUMN told INTEGER NOT NULL DEFAULT 0",
    );
  }
  if (missing("claim_replies", "outcome")) {
    db.exec("ALTER TABLE claim_replies ADD COLUMN outcome TEXT");
  }
  // A resolution drafted in answer to a note was stored as the gardener's
  // before replies had an author of their own. The gardener never drafts
  // one about a note, so `about` says which those are.
  db.prepare(
    "UPDATE claim_resolutions SET by = ? WHERE by = 'gardener' AND about IS NOT NULL",
  ).run(REPLY_AGENT);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  load TEXT NOT NULL,
  integrity TEXT NOT NULL,
  author TEXT NOT NULL,
  held INTEGER NOT NULL DEFAULT 1,
  outward INTEGER,
  flagged INTEGER NOT NULL DEFAULT 0,
  confirmed_at TEXT,
  notes TEXT,
  replaces TEXT,
  superseded_by TEXT,
  retracted INTEGER NOT NULL DEFAULT 0,
  beside TEXT,
  stated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  class TEXT NOT NULL DEFAULT 'nudge',
  class_by TEXT,
  sent_at TEXT
);
CREATE TABLE IF NOT EXISTS claim_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL,
  quote TEXT NOT NULL,
  stance TEXT NOT NULL DEFAULT 'for',
  context TEXT,
  kind TEXT NOT NULL,
  session_id TEXT,
  message_ref TEXT,
  repo TEXT,
  stated_at TEXT,
  attached_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  told INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS claim_sources_by_claim ON claim_sources (claim_id);
CREATE TABLE IF NOT EXISTS claim_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL,
  type TEXT NOT NULL,
  target TEXT NOT NULL,
  by TEXT NOT NULL,
  state TEXT NOT NULL,
  why TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (claim_id, type, target)
);
CREATE TABLE IF NOT EXISTS claim_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  before TEXT,
  after TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS claim_history_by_claim ON claim_history (claim_id, seq);
-- What the human typed about a claim, a link or a group of claims.
CREATE TABLE IF NOT EXISTS claim_context (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  text TEXT NOT NULL,
  by TEXT NOT NULL,
  ts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_questions (
  id TEXT PRIMARY KEY,
  rank INTEGER NOT NULL,
  claim_ids TEXT NOT NULL,
  question TEXT NOT NULL,
  options TEXT NOT NULL,
  sides TEXT NOT NULL,
  load TEXT NOT NULL,
  by TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  answered_by TEXT,
  answered_at TEXT,
  created_at TEXT NOT NULL
);
-- Messages the human typed into sessions, waiting to be read for steers.
CREATE TABLE IF NOT EXISTS claim_steers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  context TEXT,
  repo TEXT,
  ts TEXT NOT NULL,
  -- queued, running (in the batch of run_id), done or failed
  state TEXT NOT NULL,
  run_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE (session_id, seq)
);
CREATE INDEX IF NOT EXISTS claim_steers_by_state ON claim_steers (state, id);
CREATE TABLE IF NOT EXISTS claim_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  session_id TEXT,
  state TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT,
  tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS claim_runs_by_start ON claim_runs (started_at);
CREATE TABLE IF NOT EXISTS claim_wordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  line TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  UNIQUE (claim_id, digest, line)
);
CREATE TABLE IF NOT EXISTS claim_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  body TEXT NOT NULL,
  why TEXT NOT NULL,
  by TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  UNIQUE (kind, claim_id, body)
);
-- An agent's draft of how to settle claims that pull apart. It changes
-- nothing until the human applies one of its alternatives.
CREATE TABLE IF NOT EXISTS claim_resolutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_ids TEXT NOT NULL,
  why TEXT NOT NULL,
  alternatives TEXT NOT NULL,
  by TEXT NOT NULL,
  about TEXT,
  state TEXT NOT NULL,
  basis TEXT NOT NULL,
  applied TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);
-- An agent's answer to a note the human typed. Never evidence.
CREATE TABLE IF NOT EXISTS claim_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL UNIQUE,
  state TEXT NOT NULL,
  text TEXT,
  resolution_id INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  ts TEXT NOT NULL,
  outcome TEXT
);
-- Held claims the gardener would affirm next, and why. Raises a card's
-- rank and nothing else.
CREATE TABLE IF NOT EXISTS claim_recommendations (
  claim_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  why TEXT NOT NULL,
  by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_instructions (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  content TEXT NOT NULL,
  claims TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

type Row = Record<string, unknown>;

export interface NewClaim {
  id: string;
  text: string;
  kind: string;
  scope: Scope;
  load: ClaimLoad;
  integrity: Integrity;
  author: string;
  held: boolean;
  outward?: boolean | null;
  flagged?: boolean;
  confirmedAt?: string | null;
  notes?: string | null;
  replaces?: string | null;
  supersededBy?: string | null;
  beside?: string | null;
  class?: ClaimClass;
  classBy?: string | null;
}

export type NewSource =
  & Omit<Source, "id" | "createdAt" | "told">
  & { told?: boolean };

export type NewQuestion = Omit<
  Question,
  "state" | "answer" | "answeredBy" | "answeredAt" | "createdAt"
>;

export type ClaimFields = Partial<
  Pick<
    Claim,
    | "text"
    | "kind"
    | "scope"
    | "load"
    | "integrity"
    | "held"
    | "outward"
    | "flagged"
    | "confirmedAt"
    | "notes"
    | "replaces"
    | "supersededBy"
    | "retracted"
    | "beside"
    | "class"
    | "classBy"
    | "sentAt"
  >
>;

const COLUMN: Record<keyof ClaimFields, string> = {
  text: "text",
  kind: "kind",
  scope: "scope",
  load: "load",
  integrity: "integrity",
  held: "held",
  outward: "outward",
  flagged: "flagged",
  confirmedAt: "confirmed_at",
  notes: "notes",
  replaces: "replaces",
  supersededBy: "superseded_by",
  retracted: "retracted",
  beside: "beside",
  class: "class",
  classBy: "class_by",
  sentAt: "sent_at",
};

/**
 * The claims, their sources and their links: what a claims store has to do
 * for helm, whoever keeps it. The words are the wants engine's (`write`, a
 * claim's `sources` and `links`), and nothing in it is SQLite's.
 */
export interface ClaimLedger {
  claim(id: string): Claim | undefined;
  /** Every claim, oldest first. `sources: false` leaves the quotes out. */
  claims(options?: { sources?: boolean; active?: boolean }): Claim[];
  write(claim: NewClaim, actor: string, note?: string | null): Claim;
  /** Changes fields and records the change. Undefined when there is no such claim. */
  amend(
    id: string,
    changes: ClaimFields,
    actor: string,
    action: string,
    note?: string | null,
  ): Claim | undefined;
  /** Adds a quote under a claim, once. Returns whether it was new. */
  addSource(source: NewSource): boolean;
  links(): ClaimLink[];
  /** Adds a link, once per pair and type. Undefined when it was there. */
  addLink(
    link: Pick<ClaimLink, "from" | "type" | "target" | "by" | "state" | "why">,
  ): ClaimLink | undefined;
  setLinkState(
    id: number,
    state: ClaimLink["state"],
    actor: string,
  ): ClaimLink | undefined;
  history(limit: number, claimId?: string): ClaimChange[];
}

function sourceFromRow(row: Row): Source {
  return {
    id: row.id as number,
    claimId: row.claim_id as string,
    quote: row.quote as string,
    stance: row.stance as Source["stance"],
    context: row.context as string | null,
    kind: row.kind as Source["kind"],
    sessionId: row.session_id as string | null,
    messageRef: row.message_ref as string | null,
    repo: row.repo as string | null,
    told: row.told === 1,
    statedAt: row.stated_at as string | null,
    attachedBy: row.attached_by as string,
    createdAt: row.created_at as string,
  };
}

function claimFromRow(row: Row, sources: Source[]): Claim {
  const marks = {
    id: row.id as string,
    text: row.text as string,
    kind: row.kind as string,
    class: (row.class ?? "nudge") as ClaimClass,
    classBy: (row.class_by ?? null) as string | null,
    sentAt: (row.sent_at ?? null) as string | null,
    scope: JSON.parse(row.scope as string) as Scope,
    load: row.load as ClaimLoad,
    integrity: row.integrity as Integrity,
    author: row.author as string,
    held: row.held === 1,
    outward: row.outward === null ? null : row.outward === 1,
    flagged: row.flagged === 1,
    confirmedAt: row.confirmed_at as string | null,
    notes: row.notes as string | null,
    replaces: row.replaces as string | null,
    supersededBy: row.superseded_by as string | null,
    retracted: row.retracted === 1,
    beside: (row.beside ?? null) as string | null,
    statedAt: row.stated_at as string,
    updatedAt: row.updated_at as string,
    sources,
  };
  const claim = { ...marks, status: statusOf(marks) };
  return { ...claim, active: isActive(claim) };
}

function linkFromRow(row: Row): ClaimLink {
  return {
    id: row.id as number,
    from: row.claim_id as string,
    type: row.type as LinkType,
    target: row.target as string,
    by: row.by as string,
    state: row.state as ClaimLink["state"],
    why: row.why as string | null,
    createdAt: row.created_at as string,
  };
}

function questionFromRow(row: Row): Question {
  return {
    id: row.id as string,
    rank: row.rank as number,
    claimIds: JSON.parse(row.claim_ids as string),
    question: row.question as string,
    options: JSON.parse(row.options as string) as QuestionOption[],
    sides: JSON.parse(row.sides as string) as QuestionSide[],
    load: row.load as ClaimLoad,
    by: row.by as string,
    state: row.state as Question["state"],
    answer: row.answer
      ? JSON.parse(row.answer as string) as QuestionAnswer
      : null,
    answeredBy: row.answered_by as string | null,
    answeredAt: row.answered_at as string | null,
    createdAt: row.created_at as string,
  };
}

function steerFromRow(row: Row): QueuedSteer {
  return {
    id: row.id as number,
    sessionId: row.session_id as string,
    seq: row.seq as number,
    text: row.text as string,
    context: row.context as string | null,
    repo: row.repo as string | null,
    ts: row.ts as string,
    attempts: row.attempts as number,
  };
}

function runFromRow(row: Row): ClaimsRun {
  return {
    id: row.id as string,
    kind: row.kind as ClaimsRun["kind"],
    sessionId: row.session_id as string | null,
    state: row.state as ClaimsRun["state"],
    startedAt: row.started_at as string,
    finishedAt: row.finished_at as string | null,
    outcome: row.outcome as string | null,
    tokens: row.tokens as number,
  };
}

function wordingFromRow(row: Row): Wording {
  return {
    id: row.id as number,
    claimId: row.claim_id as string,
    digest: row.digest as string,
    line: row.line as string,
    state: row.state as Wording["state"],
    createdAt: row.created_at as string,
  };
}

function proposalFromRow(row: Row): Proposal {
  const body = JSON.parse(row.body as string) as Partial<Proposal>;
  return {
    id: row.id as number,
    kind: row.kind as Proposal["kind"],
    claimId: row.claim_id as string,
    class: body.class ?? null,
    into: body.into ?? null,
    scope: body.scope ?? null,
    load: body.load ?? null,
    why: row.why as string,
    by: row.by as string,
    state: row.state as Proposal["state"],
    createdAt: row.created_at as string,
  };
}

function resolutionFromRow(row: Row): Resolution {
  return {
    id: row.id as number,
    claimIds: JSON.parse(row.claim_ids as string),
    why: row.why as string,
    alternatives: JSON.parse(row.alternatives as string),
    by: row.by as string,
    about: row.about ? JSON.parse(row.about as string) : null,
    state: row.state as Resolution["state"],
    basis: JSON.parse(row.basis as string),
    applied: row.applied ? JSON.parse(row.applied as string) : null,
    decidedBy: row.decided_by as string | null,
    decidedAt: row.decided_at as string | null,
    createdAt: row.created_at as string,
  };
}

function replyFromRow(row: Row): Reply {
  return {
    id: row.id as number,
    noteId: row.note_id as number,
    state: row.state as Reply["state"],
    text: row.text as string | null,
    resolutionId: row.resolution_id as number | null,
    outcome: row.outcome ? JSON.parse(row.outcome as string) : null,
    ts: row.ts as string,
  };
}

function instructionsFromRow(row: Row): InstructionsVersion {
  return {
    version: row.version as number,
    ts: row.ts as string,
    content: row.content as string,
    claims: JSON.parse(row.claims as string),
  };
}

// `isActive` in policy.ts, as SQL: standing by its marks, and let go.
const ACTIVE =
  "superseded_by IS NULL AND retracted = 0 AND beside IS NULL AND held = 0 AND integrity != 'unscreened' AND outward IS NOT 1 AND class = 'nudge'";

export class ClaimsStore implements ClaimLedger {
  #db: DatabaseSync;
  #now: () => Date;
  #statements = new Map<string, StatementSync>();

  constructor(db: DatabaseSync, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
    this.#db.exec(SCHEMA);
    this.transaction(() => {
      migrateStatus(this.#db);
      addColumns(this.#db);
    });
  }

  #timestamp(): string {
    return this.#now().toISOString();
  }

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

  #count(sql: string, ...params: SQLInputValue[]): number {
    return this.#get(sql, ...params)!.n as number;
  }

  /** Several writes that happen together or not at all. */
  transaction<T>(body: () => T): T {
    if (this.#db.isTransaction) return body();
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

  // Meta

  meta(key: string): string | undefined {
    return this.#get("SELECT value FROM claim_meta WHERE key = ?", key)
      ?.value as string | undefined;
  }

  setMeta(key: string, value: string): void {
    this.#run(
      `INSERT INTO claim_meta (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }

  /** A number that changes with every write a page could see. */
  revision(): number {
    return Number(this.meta("revision") ?? 0);
  }

  #touch(): void {
    this.setMeta("revision", String(this.revision() + 1));
  }

  // The ledger: claims, sources, links

  #history(
    claimId: string,
    actor: string,
    action: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    note: string | null,
  ): void {
    this.#run(
      `INSERT INTO claim_history (claim_id, ts, actor, action, before, after,
         note) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      claimId,
      this.#timestamp(),
      actor,
      action,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      note,
    );
  }

  /** A line in a claim's record that changes none of its fields. */
  record(claimId: string, actor: string, action: string, note: string | null) {
    this.#history(claimId, actor, action, null, null, note);
    this.#touch();
  }

  write(claim: NewClaim, actor: string, note: string | null = null): Claim {
    return this.transaction(() => {
      const now = this.#timestamp();
      this.#run(
        `INSERT INTO claims (id, text, kind, scope, load, integrity,
           author, held, outward, flagged, confirmed_at, notes, replaces,
           superseded_by, beside, stated_at, updated_at, class, class_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        claim.id,
        claim.text,
        claim.kind,
        JSON.stringify(claim.scope),
        claim.load,
        claim.integrity,
        claim.author,
        claim.held ? 1 : 0,
        claim.outward == null ? null : claim.outward ? 1 : 0,
        claim.flagged ? 1 : 0,
        claim.confirmedAt ?? null,
        claim.notes ?? null,
        claim.replaces ?? null,
        claim.supersededBy ?? null,
        claim.beside ?? null,
        now,
        now,
        claim.class ?? "nudge",
        claim.classBy ?? null,
      );
      const { id: _id, ...fields } = claim;
      this.#history(claim.id, actor, "write", null, fields, note);
      this.#touch();
      return this.claim(claim.id)!;
    });
  }

  amend(
    id: string,
    changes: ClaimFields,
    actor: string,
    action: string,
    note: string | null = null,
  ): Claim | undefined {
    return this.transaction(() => {
      const current = this.claim(id);
      if (!current) return undefined;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const key of Object.keys(changes) as (keyof ClaimFields)[]) {
        const value = changes[key];
        if (
          value === undefined ||
          JSON.stringify(value) === JSON.stringify(current[key])
        ) continue;
        before[key] = current[key];
        after[key] = value;
      }
      const keys = Object.keys(after) as (keyof ClaimFields)[];
      if (keys.length === 0) return current;
      this.#run(
        `UPDATE claims SET ${
          keys.map((key) => `${COLUMN[key]} = ?`).join(", ")
        }, updated_at = ? WHERE id = ?`,
        ...keys.map((key): SQLInputValue => {
          const value = after[key];
          if (typeof value === "boolean") return value ? 1 : 0;
          if (key === "scope") return JSON.stringify(value);
          return value as string | null;
        }),
        this.#timestamp(),
        id,
      );
      this.#history(id, actor, action, before, after, note);
      this.#touch();
      return this.claim(id);
    });
  }

  claim(id: string): Claim | undefined {
    const row = this.#get("SELECT * FROM claims WHERE id = ?", id);
    return row && claimFromRow(
      row,
      this.#all(
        "SELECT * FROM claim_sources WHERE claim_id = ? ORDER BY stated_at, id",
        id,
      ).map(sourceFromRow),
    );
  }

  /** Whether there is a claim with this id, without reading it. */
  has(id: string): boolean {
    return this.#get("SELECT 1 FROM claims WHERE id = ?", id) !== undefined;
  }

  claims(options: { sources?: boolean; active?: boolean } = {}): Claim[] {
    const sources = new Map<string, Source[]>();
    if (options.sources !== false) {
      for (
        const row of this.#all(
          "SELECT * FROM claim_sources ORDER BY stated_at, id",
        )
      ) {
        const item = sourceFromRow(row);
        const list = sources.get(item.claimId);
        if (list) list.push(item);
        else sources.set(item.claimId, [item]);
      }
    }
    return this.#all(
      `SELECT * FROM claims ${
        options.active ? `WHERE ${ACTIVE}` : ""
      } ORDER BY stated_at, id`,
    ).map((row) => claimFromRow(row, sources.get(row.id as string) ?? []));
  }

  /** How many claims are in each state a page shows a number for. */
  counts(): {
    active: number;
    proposed: number;
    held: number;
    unsettled: number;
    aside: number;
  } {
    const here = "superseded_by IS NULL AND retracted = 0";
    // Set aside is in none of the other counts.
    const gone = `${here} AND class = 'nudge'`;
    return {
      active: this.#count(`SELECT count(*) AS n FROM claims WHERE ${ACTIVE}`),
      proposed: this.#count(
        `SELECT count(*) AS n FROM claims WHERE integrity = 'unscreened'
           AND ${gone}`,
      ),
      // On record and settled, and told to no agent: held, or outward.
      held: this.#count(
        `SELECT count(*) AS n FROM claims WHERE NOT (${ACTIVE})
           AND integrity != 'unscreened' AND beside IS NULL AND ${gone}`,
      ),
      unsettled: this.#count(
        `SELECT count(*) AS n FROM claims WHERE beside IS NOT NULL
           AND integrity != 'unscreened' AND ${gone}`,
      ),
      aside: this.#count(
        `SELECT count(*) AS n FROM claims WHERE class != 'nudge' AND ${here}`,
      ),
    };
  }

  addSource(source: NewSource): boolean {
    return this.transaction(() => {
      const existing = this.#get(
        `SELECT 1 FROM claim_sources WHERE claim_id = ? AND quote = ?
           AND coalesce(session_id, '') = ? AND coalesce(message_ref, '') = ?`,
        source.claimId,
        source.quote,
        source.sessionId ?? "",
        source.messageRef ?? "",
      );
      if (existing) return false;
      this.#run(
        `INSERT INTO claim_sources (claim_id, quote, stance, context, kind,
           session_id, message_ref, repo, stated_at, attached_by, created_at,
           told)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        source.claimId,
        source.quote,
        source.stance,
        source.context,
        source.kind,
        source.sessionId,
        source.messageRef,
        source.repo,
        source.statedAt,
        source.attachedBy,
        this.#timestamp(),
        source.told ? 1 : 0,
      );
      this.#history(source.claimId, source.attachedBy, "source", null, {
        quote: source.quote,
        stance: source.stance,
        sessionId: source.sessionId,
        messageRef: source.messageRef,
      }, null);
      this.#touch();
      return true;
    });
  }

  links(): ClaimLink[] {
    return this.#all("SELECT * FROM claim_links ORDER BY id").map(linkFromRow);
  }

  link(id: number): ClaimLink | undefined {
    const row = this.#get("SELECT * FROM claim_links WHERE id = ?", id);
    return row && linkFromRow(row);
  }

  addLink(
    link: Pick<ClaimLink, "from" | "type" | "target" | "by" | "state" | "why">,
  ): ClaimLink | undefined {
    return this.transaction(() => {
      // A clash or a kinship is the same link whichever claim it is put on.
      const mirrored = link.type === "conflictsWith" || link.type === "related";
      const there = this.#get(
        `SELECT 1 FROM claim_links WHERE type = ? AND ((claim_id = ? AND
           target = ?) OR (? = 1 AND claim_id = ? AND target = ?))`,
        link.type,
        link.from,
        link.target,
        mirrored ? 1 : 0,
        link.target,
        link.from,
      );
      if (there) return undefined;
      const row = this.#get(
        `INSERT INTO claim_links (claim_id, type, target, by, state, why,
           created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        link.from,
        link.type,
        link.target,
        link.by,
        link.state,
        link.why,
        this.#timestamp(),
      )!;
      this.#history(link.from, link.by, "link", null, {
        type: link.type,
        target: link.target,
        state: link.state,
      }, link.why);
      this.#touch();
      return linkFromRow(row);
    });
  }

  setLinkState(
    id: number,
    state: ClaimLink["state"],
    actor: string,
  ): ClaimLink | undefined {
    return this.transaction(() => {
      const link = this.link(id);
      if (!link || link.state === state) return link;
      this.#run("UPDATE claim_links SET state = ? WHERE id = ?", state, id);
      this.#history(
        link.from,
        actor,
        "link",
        { type: link.type, target: link.target, state: link.state },
        { type: link.type, target: link.target, state },
        null,
      );
      this.#touch();
      return this.link(id);
    });
  }

  /** The number of the last change to a claim's fields. 0 when none. */
  lastChange(claimId: string): number {
    return this.#count(
      `SELECT coalesce(max(seq), 0) AS n FROM claim_history
       WHERE claim_id = ? AND after IS NOT NULL`,
      claimId,
    );
  }

  history(limit: number, claimId?: string): ClaimChange[] {
    const rows = claimId === undefined
      ? this.#all(
        "SELECT * FROM claim_history ORDER BY seq DESC LIMIT ?",
        limit,
      )
      : this.#all(
        `SELECT * FROM claim_history WHERE claim_id = ? ORDER BY seq DESC
         LIMIT ?`,
        claimId,
        limit,
      );
    return rows.map((row) => ({
      seq: row.seq as number,
      claimId: row.claim_id as string,
      ts: row.ts as string,
      actor: row.actor as string,
      action: row.action as string,
      before: row.before ? JSON.parse(row.before as string) : null,
      after: row.after ? JSON.parse(row.after as string) : null,
      note: row.note as string | null,
    }));
  }

  // Context the human typed

  addContext(note: Omit<ContextNote, "id" | "ts">): ContextNote {
    const row = this.#get(
      `INSERT INTO claim_context (target_kind, target_id, text, by, ts)
       VALUES (?, ?, ?, ?, ?) RETURNING *`,
      note.target.kind,
      note.target.id,
      note.text,
      note.by,
      this.#timestamp(),
    )!;
    this.#touch();
    return this.#contextFromRow(row);
  }

  #contextFromRow(row: Row): ContextNote {
    return {
      id: row.id as number,
      target: {
        kind: row.target_kind as ContextNote["target"]["kind"],
        id: row.target_id as string,
      },
      text: row.text as string,
      by: row.by as string,
      ts: row.ts as string,
    };
  }

  context(): ContextNote[] {
    return this.#all("SELECT * FROM claim_context ORDER BY id")
      .map((row) => this.#contextFromRow(row));
  }

  contextNote(id: number): ContextNote | undefined {
    const row = this.#get("SELECT * FROM claim_context WHERE id = ?", id);
    return row && this.#contextFromRow(row);
  }

  // Questions

  /** Adds a question. One that is already there is left as it is. */
  createQuestion(question: NewQuestion): boolean {
    if (this.question(question.id)) return false;
    this.#run(
      `INSERT INTO claim_questions (id, rank, claim_ids, question, options,
         sides, load, by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      question.id,
      question.rank,
      JSON.stringify(question.claimIds),
      question.question,
      JSON.stringify(question.options),
      JSON.stringify(question.sides),
      question.load,
      question.by,
      this.#timestamp(),
    );
    this.#touch();
    return true;
  }

  question(id: string): Question | undefined {
    const row = this.#get("SELECT * FROM claim_questions WHERE id = ?", id);
    return row && questionFromRow(row);
  }

  questions(): Question[] {
    return this.#all("SELECT * FROM claim_questions ORDER BY rank, created_at")
      .map(questionFromRow);
  }

  openQuestions(): number {
    return this.#count(
      "SELECT count(*) AS n FROM claim_questions WHERE state = 'open'",
    );
  }

  /**
   * Records what one answer to an open question would do, where nobody has
   * said yet. The human still reads it and presses; this fills the form in.
   */
  suggestEffects(
    id: string,
    n: number,
    effects: NonNullable<QuestionOption["effects"]>,
    by: string,
  ): boolean {
    const question = this.question(id);
    const option = question?.options.find((option) => option.n === n);
    if (
      question?.state !== "open" || !option || option.effects?.length ||
      effects.length === 0
    ) return false;
    option.effects = effects;
    option.effectsBy = by;
    this.#run(
      "UPDATE claim_questions SET options = ? WHERE id = ? AND state = 'open'",
      JSON.stringify(question.options),
      id,
    );
    this.#touch();
    return true;
  }

  /** Settles an open question. Returns undefined when it is not open. */
  settleQuestion(
    id: string,
    state: "answered" | "dismissed",
    answer: QuestionAnswer | null,
    by: string,
  ): Question | undefined {
    const row = this.#get(
      `UPDATE claim_questions SET state = ?, answer = ?, answered_by = ?,
         answered_at = ? WHERE id = ? AND state = 'open' RETURNING *`,
      state,
      answer ? JSON.stringify(answer) : null,
      by,
      this.#timestamp(),
      id,
    );
    if (row) this.#touch();
    return row && questionFromRow(row);
  }

  /** Puts a settled question back. What it decided is undone by the caller. */
  reopenQuestion(id: string): void {
    this.#run(
      `UPDATE claim_questions SET state = 'open', answer = NULL,
         answered_by = NULL, answered_at = NULL WHERE id = ?`,
      id,
    );
    this.#touch();
  }

  // Typed messages waiting to be read

  /** Queues a typed message once; a second sight of it changes nothing. */
  queueSteer(steer: Omit<QueuedSteer, "id" | "attempts" | "ts">): void {
    this.#run(
      `INSERT OR IGNORE INTO claim_steers (session_id, seq, text, context,
         repo, ts, state) VALUES (?, ?, ?, ?, ?, ?, 'queued')`,
      steer.sessionId,
      steer.seq,
      steer.text,
      steer.context,
      steer.repo,
      this.#timestamp(),
    );
    this.#touch();
  }

  queuedSteers(limit: number): QueuedSteer[] {
    return this.#all(
      "SELECT * FROM claim_steers WHERE state = 'queued' ORDER BY id LIMIT ?",
      limit,
    ).map(steerFromRow);
  }

  queuedCount(): number {
    return this.#count(
      "SELECT count(*) AS n FROM claim_steers WHERE state = 'queued'",
    );
  }

  /** When the oldest message still waiting was typed. */
  oldestQueued(): string | undefined {
    return this.#get(
      "SELECT min(ts) AS ts FROM claim_steers WHERE state = 'queued'",
    )?.ts as string | undefined ?? undefined;
  }

  markSteers(
    ids: number[],
    state: "running" | "done" | "queued" | "failed",
    runId: string | null,
  ): void {
    this.transaction(() => {
      for (const id of ids) {
        this.#run(
          `UPDATE claim_steers SET state = ?, run_id = ?,
             attempts = attempts + ? WHERE id = ?`,
          state,
          runId,
          state === "running" ? 1 : 0,
          id,
        );
      }
      this.#touch();
    });
  }

  /**
   * Messages a previous process was reading when it ended go back in the
   * queue, unless they have been tried `maxAttempts` times already.
   */
  recoverSteers(maxAttempts: number): void {
    this.#run(
      `UPDATE claim_steers SET state = CASE WHEN attempts >= ? THEN 'failed'
         ELSE 'queued' END, run_id = NULL WHERE state = 'running'`,
      maxAttempts,
    );
  }

  // Runs

  startRun(run: Pick<ClaimsRun, "id" | "kind" | "sessionId">): void {
    this.#run(
      `INSERT INTO claim_runs (id, kind, session_id, state, started_at)
       VALUES (?, ?, ?, 'running', ?)`,
      run.id,
      run.kind,
      run.sessionId,
      this.#timestamp(),
    );
    this.#touch();
  }

  finishRun(
    id: string,
    state: "succeeded" | "failed" | "stopped",
    outcome: string,
    tokens: number,
  ): void {
    this.#run(
      `UPDATE claim_runs SET state = ?, finished_at = ?, outcome = ?,
         tokens = ? WHERE id = ?`,
      state,
      this.#timestamp(),
      outcome,
      tokens,
      id,
    );
    this.#touch();
  }

  /** Runs a previous process left open. That process is gone. */
  recoverRuns(): void {
    this.#run(
      `UPDATE claim_runs SET state = 'failed', finished_at = ?,
         outcome = 'helm restarted during it' WHERE state = 'running'`,
      this.#timestamp(),
    );
  }

  runs(limit: number): ClaimsRun[] {
    return this.#all(
      "SELECT * FROM claim_runs ORDER BY started_at DESC, rowid DESC LIMIT ?",
      limit,
    ).map(runFromRow);
  }

  /** Runs of a kind started at or after `since`, however they ended. */
  runsSince(
    kind: ClaimsRun["kind"],
    since: string,
  ): { runs: number; tokens: number; oldest: string | null } {
    const row = this.#get(
      `SELECT count(*) AS runs, coalesce(sum(tokens), 0) AS tokens,
         min(started_at) AS oldest FROM claim_runs
       WHERE kind = ? AND started_at >= ?`,
      kind,
      since,
    )!;
    return {
      runs: row.runs as number,
      tokens: row.tokens as number,
      oldest: row.oldest as string | null,
    };
  }

  lastRun(kind: ClaimsRun["kind"]): ClaimsRun | undefined {
    const row = this.#get(
      `SELECT * FROM claim_runs WHERE kind = ? ORDER BY started_at DESC,
         rowid DESC LIMIT 1`,
      kind,
    );
    return row && runFromRow(row);
  }

  // Wordings: a model's line for a claim, waiting for the human

  /**
   * Keeps a drafted line. An empty line records that a writer was shown the
   * claim and had nothing better, so it is not shown the same words again.
   */
  addWording(claimId: string, digest: string, line: string): boolean {
    const row = this.#get(
      `INSERT OR IGNORE INTO claim_wordings (claim_id, digest, line, state,
         created_at) VALUES (?, ?, ?, ?, ?) RETURNING id`,
      claimId,
      digest,
      line,
      line ? "proposed" : "rejected",
      this.#timestamp(),
    );
    if (row) this.#touch();
    return row !== undefined;
  }

  wordings(): Wording[] {
    return this.#all("SELECT * FROM claim_wordings ORDER BY id")
      .map(wordingFromRow);
  }

  wording(id: number): Wording | undefined {
    const row = this.#get("SELECT * FROM claim_wordings WHERE id = ?", id);
    return row && wordingFromRow(row);
  }

  /** The approved line for each claim, newest approval winning. */
  approvedWordings(): Map<string, Wording> {
    return new Map(
      this.#all(
        "SELECT * FROM claim_wordings WHERE state = 'approved' ORDER BY id",
      ).map((row) => [row.claim_id as string, wordingFromRow(row)]),
    );
  }

  setWording(id: number, state: Wording["state"], by: string): void {
    this.transaction(() => {
      const wording = this.wording(id);
      if (!wording) return;
      if (state === "approved") {
        // One line per claim: an earlier approval gives way.
        this.#run(
          `UPDATE claim_wordings SET state = 'rejected' WHERE claim_id = ?
             AND state = 'approved'`,
          wording.claimId,
        );
      }
      this.#run(
        "UPDATE claim_wordings SET state = ?, decided_by = ? WHERE id = ?",
        state,
        by,
        id,
      );
      this.#history(wording.claimId, by, `wording-${state}`, null, {
        line: wording.line,
      }, null);
      this.#touch();
    });
  }

  waitingWordings(): number {
    return this.#count(
      "SELECT count(*) AS n FROM claim_wordings WHERE state = 'proposed'",
    );
  }

  // The gardener's suggestions

  addProposal(
    proposal: Pick<
      Proposal,
      "kind" | "claimId" | "into" | "scope" | "load" | "why" | "by" | "class"
    >,
  ): boolean {
    const body = JSON.stringify({
      ...(proposal.class ? { class: proposal.class } : {}),
      into: proposal.into,
      scope: proposal.scope,
      load: proposal.load,
    });
    const row = this.#get(
      `INSERT OR IGNORE INTO claim_proposals (kind, claim_id, body, why, by,
         state, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?) RETURNING id`,
      proposal.kind,
      proposal.claimId,
      body,
      proposal.why,
      proposal.by,
      this.#timestamp(),
    );
    if (row) this.#touch();
    return row !== undefined;
  }

  proposal(id: number): Proposal | undefined {
    const row = this.#get("SELECT * FROM claim_proposals WHERE id = ?", id);
    return row && proposalFromRow(row);
  }

  proposals(): Proposal[] {
    return this.#all("SELECT * FROM claim_proposals ORDER BY id")
      .map(proposalFromRow);
  }

  openProposals(): number {
    return this.#count(
      "SELECT count(*) AS n FROM claim_proposals WHERE state = 'open'",
    ) + this.#count(
      "SELECT count(*) AS n FROM claim_links WHERE state = 'proposed'",
    );
  }

  settleProposal(id: number, state: "accepted" | "rejected", by: string) {
    this.#run(
      "UPDATE claim_proposals SET state = ?, decided_by = ? WHERE id = ?",
      state,
      by,
      id,
    );
    this.#touch();
  }

  // Resolutions: an agent's draft of how to settle claims that pull apart

  addResolution(
    resolution: Pick<
      Resolution,
      "claimIds" | "why" | "alternatives" | "by" | "about" | "basis"
    >,
  ): Resolution {
    const row = this.#get(
      `INSERT INTO claim_resolutions (claim_ids, why, alternatives, by, about,
         state, basis, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)
       RETURNING *`,
      JSON.stringify(resolution.claimIds),
      resolution.why,
      JSON.stringify(resolution.alternatives),
      resolution.by,
      resolution.about ? JSON.stringify(resolution.about) : null,
      JSON.stringify(resolution.basis),
      this.#timestamp(),
    )!;
    this.#touch();
    return resolutionFromRow(row);
  }

  resolution(id: number): Resolution | undefined {
    const row = this.#get("SELECT * FROM claim_resolutions WHERE id = ?", id);
    return row && resolutionFromRow(row);
  }

  resolutions(): Resolution[] {
    return this.#all("SELECT * FROM claim_resolutions ORDER BY id")
      .map(resolutionFromRow);
  }

  /** Settles an open resolution. Undefined when it is not open. */
  settleResolution(
    id: number,
    state: "applied" | "dismissed" | "stale",
    applied: { n: number; changes: AppliedChange[] } | null,
    by: string,
  ): Resolution | undefined {
    const row = this.#get(
      `UPDATE claim_resolutions SET state = ?, applied = ?, decided_by = ?,
         decided_at = ? WHERE id = ? AND state = 'open' RETURNING *`,
      state,
      applied ? JSON.stringify(applied) : null,
      by,
      this.#timestamp(),
      id,
    );
    if (row) this.#touch();
    return row && resolutionFromRow(row);
  }

  // Replies: an agent's answer to a note the human typed

  /** Marks a note as waiting for an answer. */
  awaitReply(noteId: number): void {
    this.#run(
      `INSERT OR IGNORE INTO claim_replies (note_id, state, ts)
       VALUES (?, 'waiting', ?)`,
      noteId,
      this.#timestamp(),
    );
    this.#touch();
  }

  replies(): Reply[] {
    return this.#all("SELECT * FROM claim_replies ORDER BY id")
      .map(replyFromRow);
  }

  /** The oldest note still waiting for an answer, and how often it was tried. */
  waitingReply(): (Reply & { attempts: number }) | undefined {
    const row = this.#get(
      "SELECT * FROM claim_replies WHERE state = 'waiting' ORDER BY id LIMIT 1",
    );
    return row && { ...replyFromRow(row), attempts: row.attempts as number };
  }

  waitingReplies(): number {
    return this.#count(
      "SELECT count(*) AS n FROM claim_replies WHERE state = 'waiting'",
    );
  }

  /** Counts one more try at answering. */
  tryReply(id: number): void {
    this.#run(
      "UPDATE claim_replies SET attempts = attempts + 1 WHERE id = ?",
      id,
    );
  }

  settleReply(
    id: number,
    state: "answered" | "failed",
    text: string | null,
    resolutionId: number | null,
    outcome: ReplyOutcome | null = null,
  ): void {
    this.#run(
      `UPDATE claim_replies SET state = ?, text = ?, resolution_id = ?,
         outcome = ?, ts = ? WHERE id = ?`,
      state,
      text,
      resolutionId,
      outcome ? JSON.stringify(outcome) : null,
      this.#timestamp(),
      id,
    );
    this.#touch();
  }

  // The gardener's word on which held claims to affirm next

  recommend(claimId: string, digest: string, why: string, by: string): void {
    this.#run(
      `INSERT INTO claim_recommendations (claim_id, digest, why, by,
         created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (claim_id) DO UPDATE SET digest = excluded.digest,
         why = excluded.why, by = excluded.by,
         created_at = excluded.created_at`,
      claimId,
      digest,
      why,
      by,
      this.#timestamp(),
    );
    this.#touch();
  }

  recommendations(): { claimId: string; digest: string; why: string }[] {
    return this.#all("SELECT * FROM claim_recommendations").map((row) => ({
      claimId: row.claim_id as string,
      digest: row.digest as string,
      why: row.why as string,
    }));
  }

  // Instructions

  writeInstructions(
    version: Omit<InstructionsVersion, "version" | "ts">,
  ): InstructionsVersion {
    this.#run(
      "INSERT INTO claim_instructions (ts, content, claims) VALUES (?, ?, ?)",
      this.#timestamp(),
      version.content,
      JSON.stringify(version.claims),
    );
    this.#touch();
    return this.instructions()!;
  }

  /** The newest version. */
  instructions(): InstructionsVersion | undefined {
    const row = this.#get(
      "SELECT * FROM claim_instructions ORDER BY version DESC LIMIT 1",
    );
    return row && instructionsFromRow(row);
  }
}
