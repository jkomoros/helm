/**
 * Incremental derived-state folds over the append-only event log
 * (docs/design/derived-folds.md).
 *
 * Each fold builds lazily on first read from the log (using the existing SQL
 * query as its oracle), then updates in memory as matching events commit.
 * Deltas are never folded. With `HELM_CHECK_FOLDS=1` (or `check: true`),
 * every read compares the incremental view against a fresh `fromLog` read.
 */

import { spokenText } from "./dialect.ts";
import { DELTA_KIND } from "./normalize.ts";
import type {
  ApprovalAsk,
  BrowserHandOver,
  EventRecord,
  SendDraft,
  StandingApproval,
} from "./types.ts";

/** Mirrors `Store`'s attention projection (defined here to avoid cycles). */
export interface FoldAttentionState {
  seenSeq: number;
  doneSeq: number;
  lastWords: { seq: number; text: string } | null;
  lastPromptSeq: number;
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
  answeredSeq?: number;
  /** See `AttentionState.approvals`. */
  approvals?: StandingApproval[];
  marked?: {
    seq: number;
    label: string;
    byAgent: boolean;
    dismissed?: boolean;
  } | null;
  decidedSeq?: number;
  lifecycle?:
    | {
      seq: number;
      text: string;
      stage: string;
      failed: boolean;
      cleared?: boolean;
    }
    | null;
}

export interface BurnFoldState {
  parked: EventRecord | undefined;
  refilled: EventRecord | undefined;
  burn: EventRecord | undefined;
  burnOk: EventRecord | undefined;
}

/** One stateful fold for a single session. */
export interface Fold<T> {
  readonly kinds: ReadonlySet<string>;
  /** Folds one appended record in; returns true if `view()` changed. */
  apply(record: EventRecord): boolean;
  view(): T;
}

/** How to build a fold from the log when first read. */
export interface FoldDef<T, L> {
  readonly name: string;
  readonly kinds: ReadonlySet<string>;
  fromLog(log: L, sessionId: string): Fold<T>;
}

/** Narrow read-only surface `Store` provides to build folds from SQL. */
export interface FoldLog {
  attentionFromLog(sessionId: string): FoldAttentionState | undefined;
  busVetsFromLog(sessionId: string): {
    vets: (string | null)[];
    answered: Set<string | null>;
  };
  undeliveredBusFromLog(sessionId: string): {
    received: EventRecord[];
    delivered: Set<string | null>;
    declined: Set<string | null>;
  };
  burnFromLog(sessionId: string): BurnFoldState;
}

export class Folds<L> {
  #log: L;
  #defs = new Map<string, FoldDef<unknown, L>>();
  #built = new Map<string, Map<string, Fold<unknown>>>();
  #check: boolean;

  constructor(
    log: L,
    defs: readonly FoldDef<unknown, L>[],
    options: { check?: boolean } = {},
  ) {
    this.#log = log;
    this.#check = options.check ?? (Deno.env.get("HELM_CHECK_FOLDS") === "1");
    for (const def of defs) {
      if (def.kinds.has(DELTA_KIND)) {
        throw new Error(
          `Fold "${def.name}" must not subscribe to "${DELTA_KIND}" events.`,
        );
      }
      this.#defs.set(def.name, def);
    }
  }

  /** Reads a fold's view, building it lazily on first access. */
  of<T>(def: FoldDef<T, L>, sessionId: string): T {
    let session = this.#built.get(sessionId);
    let fold = session?.get(def.name) as Fold<T> | undefined;
    if (!fold) {
      fold = def.fromLog(this.#log, sessionId);
      if (!session) {
        session = new Map();
        this.#built.set(sessionId, session);
      }
      session.set(def.name, fold as Fold<unknown>);
      return fold.view();
    }
    const view = fold.view();
    if (this.#check) {
      const oracle = def.fromLog(this.#log, sessionId).view();
      const got = canonical(view);
      const want = canonical(oracle);
      if (got !== want) {
        throw new Error(
          `Fold "${def.name}" drifted on session ${sessionId}:\n` +
            `  fold:   ${got}\n` +
            `  oracle: ${want}`,
        );
      }
    }
    return view;
  }

  /** Returns an already-built fold instance without building a missing one. */
  peek<T, F extends Fold<T>>(
    def: FoldDef<T, L>,
    sessionId: string,
  ): F | undefined {
    return this.#built.get(sessionId)?.get(def.name) as F | undefined;
  }

  /** Feeds a committed event into every already-built matching fold. */
  apply(record: EventRecord): Set<string> {
    const changed = new Set<string>();
    if (record.kind === DELTA_KIND) return changed;
    const session = this.#built.get(record.sessionId);
    if (!session) return changed;
    for (const [name, fold] of session) {
      if (fold.kinds.has(record.kind) && fold.apply(record)) {
        changed.add(name);
      }
    }
    return changed;
  }

  /** Drops all cached folds for a session. */
  drop(sessionId: string): void {
    this.#built.delete(sessionId);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Stable JSON serialization with sorted keys, for check-mode comparisons. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (!isRecord(item)) return item;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(item).sort()) {
      if (item[key] !== undefined) sorted[key] = item[key];
    }
    return sorted;
  });
}

/** Matches `nativeField` / promoted `message_id` column in `store.ts`. */
function messageIdOf(native: unknown): string | null {
  if (!isRecord(native)) return null;
  return typeof native.messageId === "string" ? native.messageId : null;
}

/**
 * Matches SQLite's `NOT json_extract(native, '$.allow')`: NULL (absent or
 * null) is not true; booleans, numbers and strings follow SQLite's numeric
 * coercion where 0/false/non-numeric-text are falsy (`NOT` -> true).
 */
function sqliteNotAllow(native: unknown): boolean {
  if (!isRecord(native)) return false;
  const allow = native.allow;
  if (allow === undefined || allow === null) return false;
  if (typeof allow === "boolean") return !allow;
  if (typeof allow === "number") return allow === 0;
  if (typeof allow === "string") {
    const match = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(allow);
    return !match || Number(match[0]) === 0;
  }
  // Objects and arrays serialize as JSON strings starting with `{` or `[`.
  return true;
}

// 1. Attention fold

/**
 * An Approve card the agent asked for with `request_approval`: not a
 * hand-off, a model or a config change, whose cards have answers of their
 * own, and not a guess from its words.
 */
export function isStandingAsk(ask: ApprovalAsk | undefined): boolean {
  return !!ask && !ask.guessed && !ask.step && !ask.handoff && !ask.model &&
    !ask.config;
}

/**
 * The standing Approve cards after one more event: a card asked adds
 * itself, replacing one of the same act; an answer from its card
 * (`helm.prompt`'s `answers`) takes that one down; a withdrawal takes all.
 * A `helm.waiting-on-user` written before cards stacked (no `stacks`)
 * replaced whatever card stood, and is read so. Null when nothing changed.
 */
export function foldApprovals(
  cards: readonly StandingApproval[],
  record: Pick<EventRecord, "kind" | "seq" | "native">,
): StandingApproval[] | null {
  const native = isRecord(record.native) ? record.native : null;
  if (record.kind === "helm.prompt") {
    const answers = native?.answers;
    if (typeof answers !== "number") return null;
    // A paged card of several decisions answers them all at once.
    const all = new Set([
      answers,
      ...(Array.isArray(native?.answersAlso)
        ? native.answersAlso.filter((seq): seq is number =>
          typeof seq === "number"
        )
        : []),
    ]);
    return cards.some((each) => all.has(each.seq))
      ? cards.filter((each) => !all.has(each.seq))
      : null;
  }
  if (record.kind !== "helm.waiting-on-user") return null;
  if (native?.withdrawn) {
    // One decision taken back by its id leaves the other cards standing.
    if (typeof native.withdraws === "string") {
      const kept = cards.filter((each) => each.approve.id !== native.withdraws);
      return kept.length === cards.length ? null : kept;
    }
    return cards.length ? [] : null;
  }
  const approve = native && isRecord(native.approve)
    ? (native.approve as unknown as ApprovalAsk)
    : undefined;
  const kept = native?.stacks === true ? [...cards] : [];
  if (!isStandingAsk(approve)) {
    return kept.length === cards.length ? null : kept;
  }
  return [
    // A decision is the same card by its id, however it is now worded.
    ...kept.filter((each) =>
      each.approve.act !== approve!.act &&
      (approve!.id === undefined || each.approve.id !== approve!.id)
    ),
    { seq: record.seq, approve: approve! },
  ];
}

const ATTENTION_KINDS = new Set([
  "assistant",
  "helm.prompt",
  "helm.waiting-on-user",
  "helm.mark",
  "helm.mark.dismissed",
  "helm.decided",
  "helm.lifecycle.changed",
]);

export class AttentionFold implements Fold<FoldAttentionState | undefined> {
  readonly kinds = ATTENTION_KINDS;
  #state: FoldAttentionState | undefined;
  #dismissed = new Map<number, boolean>();

  constructor(initial: FoldAttentionState | undefined) {
    this.#state = initial;
    if (initial?.marked?.dismissed) {
      this.#dismissed.set(initial.marked.seq, true);
    }
  }

  setSeen(seen: { seenSeq?: number; doneSeq?: number }): void {
    if (!this.#state) return;
    if (seen.seenSeq !== undefined) this.#state.seenSeq = seen.seenSeq;
    if (seen.doneSeq !== undefined) this.#state.doneSeq = seen.doneSeq;
  }

  apply(record: EventRecord): boolean {
    const state = this.#state;
    if (!state) return false;
    switch (record.kind) {
      case "assistant": {
        if (
          record.source !== "provider" ||
          record.parentToolUseId !== null ||
          record.text === null ||
          record.text === ""
        ) {
          return false;
        }
        const whole = spokenText(record.native) || record.text;
        state.lastWords = { seq: record.seq, text: whole };
        return true;
      }
      case "helm.prompt": {
        state.lastPromptSeq = record.seq;
        const answers = isRecord(record.native)
          ? record.native.answers
          : undefined;
        if (typeof answers === "number") {
          state.answeredSeq = Math.max(state.answeredSeq ?? 0, answers);
        }
        const cards = foldApprovals(state.approvals ?? [], record);
        if (cards) state.approvals = cards;
        return true;
      }
      case "helm.waiting-on-user": {
        const native = isRecord(record.native) ? record.native : null;
        const send = native && isRecord(native.send)
          ? (native.send as unknown as SendDraft)
          : undefined;
        const approve = native && isRecord(native.approve)
          ? (native.approve as unknown as ApprovalAsk)
          : undefined;
        const dream = native && typeof native.dream === "string"
          ? native.dream
          : undefined;
        const cards = foldApprovals(state.approvals ?? [], record);
        if (cards) state.approvals = cards;
        // One decision card taken back: what else it waits on stands.
        if (typeof native?.withdraws === "string") return true;
        state.waiting = {
          seq: record.seq,
          action: String(native?.action ?? ""),
          ...(send ? { send } : {}),
          ...(approve ? { approve } : {}),
          ...(dream !== undefined ? { dream } : {}),
          ...(native && typeof native.panel === "string"
            ? { panel: native.panel }
            : {}),
          ...(native?.withdrawn ? { withdrawn: true } : {}),
          ...(native && isRecord(native.browser)
            ? { browser: native.browser as unknown as BrowserHandOver }
            : {}),
        };
        return true;
      }
      case "helm.mark": {
        const native = isRecord(record.native) ? record.native : null;
        if (!native) return false;
        if (native.label !== "pitch" && native.label !== "plan") return false;
        if (native.op === "mark") {
          const originKind = isRecord(native.origin)
            ? native.origin.kind
            : undefined;
          const dis = this.#dismissed.get(record.seq) === true;
          state.marked = {
            seq: record.seq,
            label: native.label,
            byAgent: originKind === "agent",
            ...(dis ? { dismissed: true } : {}),
          };
        } else {
          state.marked = null;
        }
        return true;
      }
      case "helm.mark.dismissed": {
        const native = isRecord(record.native) ? record.native : null;
        if (!native || typeof native.mark !== "number") return false;
        const dis = Boolean(native.dismissed);
        this.#dismissed.set(native.mark, dis);
        if (state.marked && state.marked.seq === native.mark) {
          if (dis) {
            state.marked = { ...state.marked, dismissed: true };
          } else {
            const { dismissed: _d, ...rest } = state.marked;
            state.marked = rest;
          }
          return true;
        }
        return false;
      }
      case "helm.decided":
        state.decidedSeq = record.seq;
        return true;
      case "helm.lifecycle.changed": {
        const native = isRecord(record.native) ? record.native : null;
        state.lifecycle = {
          seq: record.seq,
          text: String(record.text ?? ""),
          stage: String(native?.stage ?? ""),
          failed: native?.to === "failed",
          ...(native?.cleared ? { cleared: true } : {}),
        };
        return true;
      }
      default:
        return false;
    }
  }

  view(): FoldAttentionState | undefined {
    return this.#state ? { ...this.#state } : undefined;
  }
}

export const ATTENTION_FOLD: FoldDef<FoldAttentionState | undefined, FoldLog> =
  {
    name: "attention",
    kinds: ATTENTION_KINDS,
    fromLog: (log, sessionId) =>
      new AttentionFold(log.attentionFromLog(sessionId)),
  };

// 2. Bus open vets fold

const BUS_VETS_KINDS = new Set([
  "helm.bus.vet",
  "helm.bus.vetted",
  "helm.bus.delivered",
]);

class BusVetsFold implements Fold<number> {
  readonly kinds = BUS_VETS_KINDS;
  #vets: (string | null)[];
  #answered: Set<string | null>;

  constructor(initial: {
    vets: (string | null)[];
    answered: Set<string | null>;
  }) {
    this.#vets = initial.vets;
    this.#answered = initial.answered;
  }

  apply(record: EventRecord): boolean {
    const id = messageIdOf(record.native);
    if (record.kind === "helm.bus.vet") {
      this.#vets.push(id);
      return !this.#answered.has(id);
    }
    if (
      record.kind === "helm.bus.vetted" || record.kind === "helm.bus.delivered"
    ) {
      if (this.#answered.has(id)) return false;
      this.#answered.add(id);
      return this.#vets.includes(id);
    }
    return false;
  }

  view(): number {
    let open = 0;
    for (const id of this.#vets) {
      if (!this.#answered.has(id)) open++;
    }
    return open;
  }
}

export const BUS_VETS_FOLD: FoldDef<number, FoldLog> = {
  name: "busVets",
  kinds: BUS_VETS_KINDS,
  fromLog: (log, sessionId) => new BusVetsFold(log.busVetsFromLog(sessionId)),
};

// 3. Undelivered bus fold

const UNDELIVERED_BUS_KINDS = new Set([
  "helm.bus.received",
  "helm.bus.delivered",
  "helm.bus.vetted",
]);

class UndeliveredBusFold implements Fold<EventRecord[]> {
  readonly kinds = UNDELIVERED_BUS_KINDS;
  #received: EventRecord[];
  #delivered: Set<string | null>;
  #declined: Set<string | null>;

  constructor(initial: {
    received: EventRecord[];
    delivered: Set<string | null>;
    declined: Set<string | null>;
  }) {
    this.#received = initial.received;
    this.#delivered = initial.delivered;
    this.#declined = initial.declined;
  }

  apply(record: EventRecord): boolean {
    if (record.kind === "helm.bus.delivered") {
      const id = messageIdOf(record.native);
      this.#delivered.add(id);
      const before = this.#received.length;
      this.#received = this.#received.filter((event) =>
        (event.native as { messageId?: unknown })?.messageId !== id
      );
      return this.#received.length !== before;
    }
    if (record.kind === "helm.bus.vetted") {
      if (!sqliteNotAllow(record.native)) return false;
      const id = messageIdOf(record.native);
      this.#declined.add(id);
      const before = this.#received.length;
      this.#received = this.#received.filter((event) =>
        (event.native as { messageId?: unknown })?.messageId !== id
      );
      return this.#received.length !== before;
    }
    if (record.kind === "helm.bus.received") {
      const native = isRecord(record.native) ? record.native : null;
      if (
        !native ||
        (native.delivery !== "prompt" && native.delivery !== "logged")
      ) {
        return false;
      }
      const id = native.messageId as string | null;
      if (this.#delivered.has(id) || this.#declined.has(id)) return false;
      this.#received.push(record);
      return true;
    }
    return false;
  }

  view(): EventRecord[] {
    return this.#received.slice();
  }
}

export const UNDELIVERED_BUS_FOLD: FoldDef<EventRecord[], FoldLog> = {
  name: "undeliveredBus",
  kinds: UNDELIVERED_BUS_KINDS,
  fromLog: (log, sessionId) =>
    new UndeliveredBusFold(log.undeliveredBusFromLog(sessionId)),
};

// 4. Burn fold

const BURN_KINDS = new Set([
  "helm.bus.parked",
  "helm.bus.refilled",
  "helm.bus.burn",
  "helm.bus.burn-ok",
]);

class BurnFold implements Fold<BurnFoldState> {
  readonly kinds = BURN_KINDS;
  #state: BurnFoldState;

  constructor(initial: BurnFoldState) {
    this.#state = initial;
  }

  apply(record: EventRecord): boolean {
    switch (record.kind) {
      case "helm.bus.parked":
        this.#state.parked = record;
        return true;
      case "helm.bus.refilled":
        this.#state.refilled = record;
        return true;
      case "helm.bus.burn":
        this.#state.burn = record;
        return true;
      case "helm.bus.burn-ok":
        this.#state.burnOk = record;
        return true;
      default:
        return false;
    }
  }

  view(): BurnFoldState {
    return { ...this.#state };
  }
}

export const BURN_FOLD: FoldDef<BurnFoldState, FoldLog> = {
  name: "burn",
  kinds: BURN_KINDS,
  fromLog: (log, sessionId) => new BurnFold(log.burnFromLog(sessionId)),
};

export const STORE_FOLDS: readonly FoldDef<unknown, FoldLog>[] = [
  ATTENTION_FOLD as FoldDef<unknown, FoldLog>,
  BUS_VETS_FOLD as FoldDef<unknown, FoldLog>,
  UNDELIVERED_BUS_FOLD as FoldDef<unknown, FoldLog>,
  BURN_FOLD as FoldDef<unknown, FoldLog>,
];
