/**
 * Dreams: the standing backlog of work worth doing when quota would
 * otherwise go unused at a reset (docs/spare-quota.md). The user adds and
 * ranks them; agents propose them. A run may work on any of them, but only
 * one the user accepted (added it, or tapped Accept) may land: the rest
 * stop at an open pull request.
 */

export type DreamKind = "build" | "think" | "review";
export type DreamSize = "S" | "M" | "L";
export type DreamRisk = "safe" | "ask";
export type DreamStatus =
  | "proposed"
  | "open"
  | "running"
  | "ready"
  | "done"
  | "dropped";

export const DREAM_KINDS: readonly DreamKind[] = ["build", "think", "review"];
export const DREAM_SIZES: readonly DreamSize[] = ["S", "M", "L"];
export const DREAM_RISKS: readonly DreamRisk[] = ["safe", "ask"];
export const DREAM_STATUSES: readonly DreamStatus[] = [
  "proposed",
  "open",
  "running",
  "ready",
  "done",
  "dropped",
];

/** What a dream says, as the user or an agent writes it. */
export interface DreamFields {
  title: string;
  body: string;
  /** The directory it is done in. */
  repo: string;
  kind: DreamKind;
  size: DreamSize;
  /** `safe`: a run may build it to a ready PR. `ask`: only design it. */
  risk: DreamRisk;
}

export interface Dream extends DreamFields {
  id: string;
  status: DreamStatus;
  /** Lower comes first. */
  rank: number;
  /** `user`, `agent:<session>`, `doc:<path>`. */
  source: string;
  /** A pull request or branch a run left it at. */
  pr: string | null;
  /**
   * The user added it or tapped Accept, so a run may land it. Left out on
   * older rows: see `isAccepted`.
   */
  accepted?: boolean;
  /** Where a run got to, in a line or two. */
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export const MAX_DREAM_TITLE = 160;
export const MAX_DREAM_BODY = 4000;
export const MAX_DREAM_NOTE = 1000;

export class DreamError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T {
  if (
    typeof value === "string" && (allowed as readonly string[]).includes(value)
  ) {
    return value as T;
  }
  throw new DreamError(
    "bad-field",
    `${name} must be one of ${allowed.join(", ")}.`,
  );
}

function words(value: unknown, name: string, max: number, empty = false) {
  if (typeof value !== "string") {
    throw new DreamError("bad-field", `${name} must be text.`);
  }
  const trimmed = value.trim();
  if (!empty && trimmed === "") {
    throw new DreamError("bad-field", `${name} must not be empty.`);
  }
  if (trimmed.length > max) {
    throw new DreamError(
      "bad-field",
      `${name} is ${trimmed.length} characters; at most ${max}.`,
    );
  }
  return trimmed;
}

/**
 * A dream's fields checked, each falling back to `base` when left out (so
 * an edit may name only what changes). `repo` falls back to `repo`.
 */
export function dreamFields(
  raw: Record<string, unknown>,
  base: Partial<DreamFields> & { repo: string },
): DreamFields {
  const pick = (key: keyof DreamFields) =>
    raw[key] === undefined ? base[key] : raw[key];
  return {
    title: words(pick("title"), "title", MAX_DREAM_TITLE),
    body: words(pick("body") ?? "", "body", MAX_DREAM_BODY, true),
    repo: words(pick("repo"), "repo", 1000),
    kind: oneOf(pick("kind") ?? "build", DREAM_KINDS, "kind"),
    size: oneOf(pick("size") ?? "M", DREAM_SIZES, "size"),
    risk: oneOf(pick("risk") ?? "ask", DREAM_RISKS, "risk"),
  };
}

/** Words too common to tell two titles apart. */
const COMMON = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "to",
  "in",
  "on",
  "for",
  "with",
  "by",
  "at",
  "from",
  "as",
  "is",
  "it",
  "its",
  "into",
]);

function titleWords(title: string): Set<string> {
  return new Set(
    title.toLowerCase().split(/[^a-z0-9]+/).filter((word) =>
      word !== "" && !COMMON.has(word)
    ),
  );
}

/**
 * Whether two titles name the same work: the same words, ignoring case,
 * punctuation and small words, or nearly (Jaccard at least 0.6). Cheap and
 * coarse on purpose: it keeps one agent's repeats, and two agents seeing
 * the same thing, from flooding the list.
 */
export function similarTitles(a: string, b: string): boolean {
  const left = titleWords(a);
  const right = titleWords(b);
  if (left.size === 0 || right.size === 0) {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  const shared = [...left].filter((word) => right.has(word)).length;
  return shared / (left.size + right.size - shared) >= 0.6;
}

/**
 * The newest `max` of `dreams` (by when each was made), in their given
 * order, and a line saying what was left out ("the newest 40 of 140"), or
 * null if none was. The backlog has no cap, so whatever must fit it in a
 * bounded space (a prompt, a tool result) takes it through this.
 */
export function newestOf(
  dreams: readonly Dream[],
  max: number,
): { kept: Dream[]; note: string | null } {
  if (dreams.length <= max) return { kept: [...dreams], note: null };
  const keep = new Set(
    [...dreams].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, max).map((dream) => dream.id),
  );
  return {
    kept: dreams.filter((dream) => keep.has(dream.id)),
    note: `the newest ${max} of ${dreams.length}`,
  };
}

/** Whether the user accepted a dream, so a run may land it. */
export function isAccepted(dream: Dream): boolean {
  return dream.accepted ?? dream.source === "user";
}

/** Where dreams are kept: one row each (`dreams` in `store.ts`). */
export interface DreamStore {
  dreams(): Dream[];
  putDream(dream: Dream): void;
}

/** The order the page shows: by status, then rank. */
export function sortDreams(dreams: readonly Dream[]): Dream[] {
  // The ranked list first, then what waits on the user, then the past.
  const shown: DreamStatus[] = [
    "running",
    "ready",
    "open",
    "proposed",
    "done",
    "dropped",
  ];
  const order = (status: DreamStatus) => shown.indexOf(status);
  return [...dreams].sort((a, b) =>
    order(a.status) - order(b.status) || a.rank - b.rank ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

/** The dreams, kept: what the user and agents do to them, checked. */
export class DreamBook {
  constructor(
    private readonly store: DreamStore,
    private readonly newId: () => string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(): Dream[] {
    return sortDreams(this.store.dreams());
  }

  get(id: string): Dream | undefined {
    return this.store.dreams().find((dream) => dream.id === id);
  }

  #last(): number {
    // A loop, not Math.max(...): spreading a long backlog overflows the stack.
    let last = 0;
    for (const dream of this.store.dreams()) last = Math.max(last, dream.rank);
    return last;
  }

  #add(
    fields: DreamFields,
    status: DreamStatus,
    source: string,
    accepted = false,
  ): Dream {
    const at = this.now().toISOString();
    const dream: Dream = {
      ...fields,
      id: this.newId(),
      status,
      rank: this.#last() + 1,
      source,
      pr: null,
      note: null,
      accepted,
      createdAt: at,
      updatedAt: at,
    };
    this.store.putDream(dream);
    return dream;
  }

  /** An agent's proposal: it waits for the user's tap. */
  propose(
    raw: Record<string, unknown>,
    sessionId: string,
    repo: string,
  ): Dream {
    // No cap on how many wait: an agent's follow-up is never lost. Where
    // the backlog must fit a bounded space, `newestOf` takes the newest.
    const fields = dreamFields(raw, { repo });
    // Done items are left out: the same work may be worth doing again.
    const twin = this.store.dreams().find((dream) =>
      dream.status !== "done" && dream.repo === fields.repo &&
      similarTitles(dream.title, fields.title)
    );
    if (twin) {
      throw new DreamError(
        "duplicate",
        `Already in the user's Dreams as "${twin.title}" (${twin.status}); ` +
          "not proposed again.",
      );
    }
    return this.#add(
      fields,
      "proposed",
      `agent:${sessionId}`,
    );
  }

  /**
   * An agent's correction of its own proposal, while it still waits for
   * the user: new fields over the old, or, with `withdraw`, dropped. Once
   * the user has accepted or dropped it, it is theirs.
   */
  revise(id: string, raw: Record<string, unknown>, sessionId: string): Dream {
    const before = this.get(id);
    if (!before) throw new DreamError("unknown-dream", `No dream ${id}.`);
    if (before.source !== `agent:${sessionId}`) {
      throw new DreamError(
        "not-yours",
        `"${before.title}" was not proposed by you.`,
      );
    }
    if (before.status !== "proposed") {
      throw new DreamError(
        "not-waiting",
        `"${before.title}" is ${before.status}: the user has looked at it.`,
      );
    }
    if (raw.withdraw === true) {
      const after: Dream = {
        ...before,
        status: "dropped",
        updatedAt: this.now().toISOString(),
      };
      this.store.putDream(after);
      return after;
    }
    const fields = dreamFields(raw, before);
    const twin = this.store.dreams().find((dream) =>
      dream.id !== id && dream.status !== "done" &&
      dream.repo === fields.repo && similarTitles(dream.title, fields.title)
    );
    if (twin) {
      throw new DreamError(
        "duplicate",
        `Already in the user's Dreams as "${twin.title}" (${twin.status}).`,
      );
    }
    const after: Dream = {
      ...before,
      ...fields,
      updatedAt: this.now().toISOString(),
    };
    this.store.putDream(after);
    return after;
  }

  /**
   * The user's word: a new dream (open at once, at the bottom, accepted),
   * or an edit of one, which may also set its status. Setting it open,
   * running or ready accepts it (Accept on a proposal is `open`; on one a
   * run has under way, its own status), so a run may land it.
   */
  save(
    id: string | undefined,
    raw: Record<string, unknown>,
    repo: string,
    status?: DreamStatus,
  ): Dream {
    if (status !== undefined) oneOf(status, DREAM_STATUSES, "status");
    if (id === undefined) {
      return this.#add(
        dreamFields(raw, { repo }),
        status ?? "open",
        "user",
        true,
      );
    }
    const before = this.get(id);
    if (!before) throw new DreamError("unknown-dream", `No dream ${id}.`);
    const after: Dream = {
      ...before,
      ...dreamFields(raw, before),
      ...(status ? { status } : {}),
      ...(status && ["open", "running", "ready"].includes(status)
        ? { accepted: true }
        : {}),
      ...(raw.note !== undefined
        ? { note: words(raw.note, "note", MAX_DREAM_NOTE, true) || null }
        : {}),
      ...(raw.pr !== undefined
        ? { pr: words(raw.pr, "pr", 500, true) || null }
        : {}),
      updatedAt: this.now().toISOString(),
    };
    this.store.putDream(after);
    return after;
  }

  /**
   * A spare-quota run's word on an item it took: running, ready (at a pull
   * request) or back to open, with where it got to. One the user never
   * accepted goes back to proposed, not open. Never done, dropped or
   * accepted: those are the user's.
   */
  runUpdate(id: string, raw: Record<string, unknown>): Dream {
    const before = this.get(id);
    if (!before) throw new DreamError("unknown-dream", `No dream ${id}.`);
    if (!["proposed", "open", "running", "ready"].includes(before.status)) {
      throw new DreamError(
        "not-yours",
        `"${before.title}" is ${before.status}; a run takes only open or ` +
          "proposed items.",
      );
    }
    const said = raw.status === undefined
      ? before.status
      : oneOf(raw.status, ["open", "running", "ready"] as const, "status");
    const status = said === "open" && !isAccepted(before) ? "proposed" : said;
    const after: Dream = {
      ...before,
      status,
      ...(raw.note !== undefined
        ? { note: words(raw.note, "note", MAX_DREAM_NOTE, true) || null }
        : {}),
      ...(raw.pr !== undefined
        ? { pr: words(raw.pr, "pr", 500, true) || null }
        : {}),
      updatedAt: this.now().toISOString(),
    };
    this.store.putDream(after);
    return after;
  }

  /** The user's order: the ids given come first, in that order. */
  rank(order: readonly string[]): void {
    const all = this.store.dreams();
    const known = new Map(all.map((dream) => [dream.id, dream]));
    const named = order.filter((id) => known.has(id));
    const rest = all.filter((dream) => !named.includes(dream.id))
      .sort((a, b) => a.rank - b.rank).map((dream) => dream.id);
    [...named, ...rest].forEach((id, index) => {
      const dream = known.get(id)!;
      if (dream.rank !== index + 1) {
        this.store.putDream({ ...dream, rank: index + 1 });
      }
    });
  }

  /** The seed list, once, into a book that has never had a dream. */
  seed(repo: string): void {
    if (this.store.dreams().length > 0) return;
    for (const fields of SEED_DREAMS) {
      this.#add({ ...fields, repo }, "open", fields.source);
    }
  }
}

/** helm's own seed list (docs/spare-quota.md, "Seed list"). */
export const SEED_DREAMS: (Omit<DreamFields, "repo"> & { source: string })[] = [
  {
    title: "Split event bodies out of the events table",
    body:
      "Move `native` into `event_bodies (session_id, seq, native)`, or at " +
      "least promote the json_extract filter fields (messageId, delivery, " +
      "allow, $.type) to columns filled on append. docs/perf.md #1.",
    kind: "build",
    size: "M",
    risk: "ask",
    source: "doc:docs/perf.md",
  },
  {
    title: "Fold derived state on append (the derived-state rework)",
    body: "Attention, burn and the bus's undelivered and vet-open sets as " +
      "incremental folds updated by #append, so listSessions() and each " +
      "session notification cost no I/O. docs/perf.md #2.",
    kind: "build",
    size: "L",
    risk: "ask",
    source: "doc:docs/perf.md",
  },
  {
    title: "Send overview diffs over the WebSocket",
    body: "Send sections keyed by id instead of the whole overview (about " +
      "40 KB for the orchestrator) on every change. docs/perf.md #3.",
    kind: "build",
    size: "M",
    risk: "safe",
    source: "doc:docs/perf.md",
  },
  {
    title: "Split host.ts, bus.ts and app.ts along their seams",
    body: "A folds layer with one apply(record), the bus's delivery queue, " +
      "and periodic watches that own their timers and test with a fake " +
      "clock. docs/perf.md #5 and the Gemini review.",
    kind: "build",
    size: "L",
    risk: "ask",
    source: "doc:docs/perf.md",
  },
  {
    title: "Perf budget for a family and a page, and checks on CI",
    body: "Extend test/perf_budget_test.ts to an orchestrator with children " +
      "and bus traffic, and a page through the server (docs/perf.md #6). " +
      "Propose a GitHub Actions run of deno task check and test, but ask " +
      "before wiring it to the ruleset.",
    kind: "build",
    size: "M",
    risk: "safe",
    source: "doc:docs/perf.md",
  },
  {
    title: "Self-update rollback",
    body: "If the new .deploy fails its health check after a restart, go " +
      "back to the last good commit and say so. Gemini review.",
    kind: "build",
    size: "M",
    risk: "ask",
    source: "doc:docs/spare-quota.md",
  },
  {
    title: "Claims in their own SQLite file",
    body: "Keep the claims tables' writes and backups off the event log's " +
      "database. Gemini review.",
    kind: "build",
    size: "M",
    risk: "ask",
    source: "doc:docs/spare-quota.md",
  },
  {
    title: "Schema-checked protocol parsing",
    body: "zod, or a small hand-rolled checker, at the WebSocket and " +
      "tool-socket boundaries in place of field-by-field picking. Gemini " +
      "review.",
    kind: "build",
    size: "M",
    risk: "safe",
    source: "doc:docs/spare-quota.md",
  },
  {
    title: "Layering as a test",
    body: "A test that src/web and src/client never import the store or a " +
      "driver (CLAUDE.md), with shared types moved where both may import " +
      "them. Gemini review.",
    kind: "build",
    size: "S",
    risk: "safe",
    source: "doc:docs/spare-quota.md",
  },
  {
    title: "Fold less at startup",
    body: "Skip archived sessions' activity folds at host.start (about 290 " +
      "ms for 160 sessions). docs/perf.md #4.",
    kind: "build",
    size: "S",
    risk: "safe",
    source: "doc:docs/perf.md",
  },
  {
    title: "Quiet mode for Codex and Antigravity commands",
    body: "Their turns have no per-command hook, so a heavy command already " +
      "running in a demo goes ahead. Work out what each provider offers " +
      "and propose a design. docs/quiet.md, Known gaps.",
    kind: "think",
    size: "S",
    risk: "safe",
    source: "doc:docs/quiet.md",
  },
  {
    title: "Checkout guard: see inside $(...) and variables",
    body: "The PreToolUse hook does not read commands inside $(...), " +
      "variables or scripts. Harden it, with a test per bypass. README, " +
      "Permissions debt.",
    kind: "build",
    size: "M",
    risk: "safe",
    source: "doc:README.md",
  },
  {
    title: "Tool-pipe key out of the environment",
    body: "An agent of the same user can read a sibling's key from its " +
      "environment. Options, e.g. an inherited file descriptor, with " +
      "trade-offs. README, Permissions debt.",
    kind: "think",
    size: "S",
    risk: "safe",
    source: "doc:README.md",
  },
  {
    title: "agy's time limit on long helm tool calls",
    body: "Is a long wait_for_session or an open panel cut off under " +
      "Antigravity? A test plan and findings. README, Permissions debt.",
    kind: "think",
    size: "S",
    risk: "safe",
    source: "doc:README.md",
  },
  {
    title: "Cross-model review of recently merged PRs",
    body: "A standing filler: review the last few merged PRs with another " +
      "model family, and propose what it finds as dreams.",
    kind: "review",
    size: "S",
    risk: "safe",
    source: "doc:docs/spare-quota.md",
  },
];
