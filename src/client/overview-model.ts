/**
 * What the overview shows, worked out without drawing it: which view a
 * session is in, the status line, a redline between two versions of a mark,
 * and the newest reply as the open transcript holds it, streaming or not.
 * `overview-view.ts` draws it.
 */

import type { HeldProposal } from "../host/proposal.ts";
import type {
  FamilyLanding,
  MemberLanding,
  OverviewMark,
  OverviewMember,
  OverviewReply,
  OverviewTurn,
  OverviewWords,
  PullSummary,
  SessionOverview,
  SessionStatus,
} from "../host/types.ts";
import { HELD_WHY, type HeldReason } from "../host/types.ts";
import { markStale } from "../host/mark-stale.ts";
import { DRAFT } from "../host/notes.ts";
import {
  MAIN_SCOPE,
  type PendingMark,
  type SentFile,
  type Transcript,
} from "../shared/model.ts";
import { plainInline } from "./inline-markdown.ts";

export type SessionView = "overview" | "chat";

const VIEW_STORE = "helm.view";

/**
 * Which view each session is shown in, kept in the tab: the overview unless
 * the user chose the chat for that session.
 */
export class ViewChoice {
  #storage: Storage | null;
  #chat = new Set<string>();

  constructor(storage: Storage | null) {
    this.#storage = storage;
    try {
      const saved = JSON.parse(storage?.getItem(VIEW_STORE) ?? "[]");
      if (Array.isArray(saved)) {
        for (const id of saved) if (typeof id === "string") this.#chat.add(id);
      }
    } catch {
      // Unreadable: every session starts on its overview.
    }
  }

  of(sessionId: string): SessionView {
    return this.#chat.has(sessionId) ? "chat" : "overview";
  }

  set(sessionId: string, view: SessionView): void {
    if (view === "chat") this.#chat.add(sessionId);
    else this.#chat.delete(sessionId);
    try {
      this.#storage?.setItem(VIEW_STORE, JSON.stringify([...this.#chat]));
    } catch {
      // Kept for this page only.
    }
  }
}

const STATE: Record<SessionStatus, string> = {
  working: "Working",
  waiting: "Waiting on you",
  listening: "Listening",
  idle: "Idle",
  error: "Stopped with an error",
};

/** "3 turns ago", from turn ends and prompts the user typed. */
export function turnsAgo(turns: number): string {
  if (turns <= 0) return "this turn";
  return turns === 1 ? "1 turn ago" : `${turns} turns ago`;
}

/**
 * The marks in the order the overview draws them: the open ones first, full
 * (the pitch, then the rest newest first), then those folded to one line, in
 * the same order: those the user decided on, and those gone stale
 * (`markStale`), which may no longer hold and must not read as something
 * the user still owes. A new version of a label replaces its card, decided
 * or not, so it opens again.
 */
export function markOrder(
  marks: OverviewMark[],
  now: number = Date.now(),
  /**
   * A notes session: its living draft leads and never ages out, and a pitch
   * its agent has had a turn since folds under "Earlier", as history.
   */
  notes = false,
): {
  mark: OverviewMark;
  settled: boolean;
  stale: ReturnType<typeof markStale>;
}[] {
  const first = notes ? [DRAFT, "pitch"] : ["pitch"];
  const ordered = [
    ...first.flatMap((label) => marks.filter((mark) => mark.label === label)),
    ...marks.filter((mark) => !first.includes(mark.label)),
  ].map((mark) => {
    const stale = notes && mark.label === DRAFT
      ? null
      : notes && mark.label === "pitch" && mark.origin === "agent" &&
          mark.turnsAgo >= 1
      ? "old"
      : markStale(mark, now);
    return { mark, settled: mark.decision !== null || stale !== null, stale };
  });
  return [
    ...ordered.filter((each) => !each.settled),
    ...ordered.filter((each) => each.settled),
  ];
}

/**
 * A mark folded to one line: "pitch v1 · you pushed back · 2 turns ago",
 * "pitch v1 · approved", or, stale and undecided, "report v2 · 35 turns
 * ago", "report v2 · you replied since".
 */
export function settledLine(
  mark: OverviewMark,
  stale: ReturnType<typeof markStale> = null,
): string {
  const name = `${mark.label} v${mark.version}`;
  const decision = mark.decision;
  if (!decision) {
    if (!stale) return name;
    return stale === "replied"
      ? `${name} · you replied since`
      : `${name} · ${turnsAgo(mark.turnsAgo)}`;
  }
  if (decision.verdict === "approve") return `${name} · approved`;
  const turns = decision.turnsAgo ?? 0;
  return `${name} · you pushed back · ${
    turns <= 0 ? "just now" : turnsAgo(turns)
  }`;
}

/** The note over a stale mark opened from its line: it reads as history. */
export function staleNote(mark: OverviewMark): string {
  const when = mark.turnsAgo > 0
    ? `from ${turnsAgo(mark.turnsAgo)}`
    : "earlier";
  return `${when[0].toUpperCase()}${when.slice(1)}, may be out of date`;
}

/**
 * The status line: the session's state and what it is doing, or, while it
 * rests, which session below it is working and on what; then how the family
 * below stands. Made from the overview alone: deterministic, no model.
 */
export function statusLine(
  overview: SessionOverview,
  /** The session's status detail, which says what a listening one awaits. */
  detail: string | null = null,
  /**
   * The pull requests the landing already fetched knows, the session's own
   * first (`landingPulls`): a watch may be on a child's, or another repo's.
   */
  pulls: PullSummary[] = [],
  /** helm holds its next turn: said in place of its state. */
  held?: HeldReason,
): string[] {
  const { status } = overview;
  const waits = status.status === "listening"
    ? withChecks(backgroundWait(detail), pulls)
    : null;
  const parts = held ? [HELD_WHY[held].text] : waits ?? [STATE[status.status]];
  if (status.activity) parts.push(status.activity);
  const [first, ...rest] = status.working;
  if (first) {
    parts.push(
      `${first.title}${
        first.activity ? `: ${first.activity}` : " is working"
      }` +
        (rest.length > 0 ? ` (and ${rest.length} more)` : ""),
    );
  }
  const { counts } = status;
  const below = [
    counts.working && `${counts.working} working`,
    counts.waiting && `${counts.waiting} waiting on you`,
    counts.listening && `${counts.listening} listening`,
    counts.idle && `${counts.idle} done`,
    counts.error && `${counts.error} failed`,
  ].filter(Boolean);
  if (below.length > 0) parts.push(`below: ${below.join(", ")}`);
  return parts;
}

/** A command clipped to its first line and `max` characters. */
function clip(text: string, max: number): string {
  const line = text.split("\n")[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * What a listening session waits on, from the detail the host gives it
 * ("Waiting on a background task: <command>"), in the status line's words:
 * CI on a pull request when the command watches one, else the command,
 * short. Null when the detail says nothing of a background task.
 */
export function backgroundWait(detail: string | null): string[] | null {
  const match = detail
    ? /^Waiting on (?:a background task|(\d+) background tasks): ([\s\S]*)$/
      .exec(detail)
    : null;
  if (!match) return null;
  const many = match[1] ? Number(match[1]) : 1;
  const command = match[2];
  const more = many > 1
    ? [`and ${many - 1} more background task${many > 2 ? "s" : ""}`]
    : [];
  const watch = /\b(?:gh pr checks|prwatch)\s+(\S+)/.exec(command);
  if (watch) {
    const pull = pullRef(watch[1]);
    return pull ? ["Waiting on CI", pull, ...more] : ["Waiting on CI", ...more];
  }
  if (/\bgh run watch\b/.test(command)) return ["Waiting on CI", ...more];
  if (many > 1) return [`Waiting on ${many} background tasks`];
  // The step that matters, not the `cd` before it.
  const step = command.replace(/^\s*cd\s+\S+\s*(?:&&|;)\s*/, "");
  return ["Waiting on a background task", clip(step, 60)];
}

/**
 * A pull request as a watch command names it, in the status line's words:
 * "owner/repo#N" when the command says the repository (a PR's URL, or
 * prwatch's `owner/repo#N`), else "PR #N". Null when it names a branch, or
 * nothing a pull request can be told from.
 */
function pullRef(target: string): string | null {
  const url = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(target);
  if (url) return `${url[1]}#${url[2]}`;
  const qualified = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(target);
  if (qualified) return `${qualified[1]}#${qualified[2]}`;
  const number = /^#?(\d+)$/.exec(target);
  return number ? `PR #${number[1]}` : null;
}

/**
 * The background wait's words, told what the landing knows of the pull
 * request it watches: a watch command that went stale (or a slow one) must
 * not hide a red CI. Failing or passing checks, or a merge, replace
 * "Waiting on CI"; pending checks, or a pull request the landing lacks,
 * leave the words as they were. A watch that names the repository
 * ("acme/app#12") is matched in that repository; "PR #12" in whichever
 * comes first of `pulls`.
 */
export function withChecks(
  waits: string[] | null,
  pulls: PullSummary[],
): string[] | null {
  if (!waits || waits[0] !== "Waiting on CI") return waits;
  const ref = /^(?:PR #|([\w.-]+\/[\w.-]+)#)(\d+)$/.exec(waits[1] ?? "");
  if (!ref) return waits;
  const [, repo, number] = ref;
  const pull = pulls.find((each) =>
    each.number === Number(number) && (!repo || each.repo === repo)
  );
  if (!pull) return waits;
  const said = pull.state === "merged"
    ? "merged"
    : pull.checks === "failing"
    ? "checks failing"
    : pull.checks === "passing"
    ? "checks passing"
    : null;
  if (!said) return waits;
  return ["Listening", `${waits[1]} ${said}`, ...waits.slice(2)];
}

/**
 * What a session listens or waits on, for a tooltip on its status: the
 * background task in short, then the command whole, then what it parked
 * on. Null when it says of neither.
 */
export function waitingOnTitle(
  detail: string | null,
  wait: { summary: string; conditions?: { text: string }[] } | null = null,
): string | null {
  const lines: string[] = [];
  const short = backgroundWait(detail);
  if (short) lines.push(short.join(" · "), detail!);
  else if (detail) lines.push(detail);
  if (wait) {
    lines.push(`Parked until: ${plainInline(wait.summary)}`);
    for (const each of wait.conditions ?? []) lines.push(`· ${each.text}`);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

/**
 * Every pull request the landing knows, the session's own first: what its
 * background watch may name, whichever session of the family opened it.
 */
export function landingPulls(
  landing: FamilyLanding | null,
  sessionId: string,
): PullSummary[] {
  if (!landing) return [];
  const own = landing.members.filter((each) => each.sessionId === sessionId);
  const rest = landing.members.filter((each) => each.sessionId !== sessionId);
  return [...own, ...rest].flatMap((each) => each.pulls);
}

/**
 * The pull requests a session itself has open (or in draft), for rows of
 * their own atop Work: newest-updated first. Its descendants' are on their
 * own rows.
 */
export function openPulls(
  landing: FamilyLanding | null,
  sessionId: string,
): PullSummary[] {
  const own = landing?.members.find((each) => each.sessionId === sessionId);
  return (own?.pulls ?? [])
    .filter((pull) => pull.state === "open" || pull.state === "draft")
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

/**
 * The closed mark kept in view when no mark is open: the newest the agent
 * marked, so where it last stood is never only behind "N earlier". None if
 * the user dismissed a newer one, or one is still open.
 */
export function liftedMark(
  open: OverviewMark[],
  closed: OverviewMark[],
  dismissed: OverviewMark[],
): OverviewMark | null {
  if (open.length > 0 || closed.length === 0) return null;
  const newest = closed.reduce((a, b) => b.seq > a.seq ? b : a);
  return dismissed.some((each) => each.seq > newest.seq) ? null : newest;
}

export interface RedlinePart {
  kind: "same" | "added" | "removed";
  text: string;
}

/**
 * What changed between two versions of a mark, paragraph by paragraph: the
 * longest run of paragraphs the two share stays, the rest is struck out or
 * added.
 */
export function redline(before: string, after: string): RedlinePart[] {
  const split = (text: string) =>
    text.split(/\n\s*\n/).map((each) => each.trim()).filter(Boolean);
  const a = split(before);
  const b = split(after);
  // Longest common subsequence, by paragraph.
  const table = Array.from(
    { length: a.length + 1 },
    () => new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const parts: RedlinePart[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      parts.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (
      j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])
    ) {
      parts.push({ kind: "added", text: b[j++] });
    } else {
      parts.push({ kind: "removed", text: a[i++] });
    }
  }
  return parts;
}

/**
 * The newest thing the agent said in the open session, as the page holds it:
 * the message streaming in, else the newest whole one.
 */
export function newestReply(
  transcript: Transcript | null,
): { text: string; seq: number; streaming: boolean } | null {
  if (!transcript) return null;
  const draft = transcript.draft(MAIN_SCOPE)
    .filter((block) => block.type === "text")
    .map((block) => block.text).join("");
  if (draft.trim()) return { text: draft, seq: 0, streaming: true };
  const items = transcript.items(MAIN_SCOPE);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.type === "text") {
      return { text: item.text, seq: item.seq, streaming: false };
    }
  }
  return null;
}

/**
 * A session held unstarted for the user's yes: a child's brief on a paused
 * account, or a session an agent proposed outside its own repository. What
 * the page needs to ask it anywhere: who asked, where, and the brief.
 */
export interface HeldStart {
  messageId: string;
  from: string;
  fromTitle: string;
  /** The directory it is proposed in, for the user's yes. */
  proposed?: string;
  /** With `proposed`: why it waits on the user. */
  proposal?: HeldProposal;
  /** The paused account it would run on. */
  paused?: string;
  /** The brief it starts with once the user says yes. */
  brief: string;
  /** The user's own words the proposer carried with it, verified by helm. */
  said?: string;
}

/** The open held start in the open session's transcript, if there is one. */
export function heldStart(transcript: Transcript | null): HeldStart | null {
  if (!transcript) return null;
  const items = transcript.items(MAIN_SCOPE);
  for (let index = items.length - 1; index >= 0; index--) {
    const vet = items[index];
    if (
      vet.type !== "bus-vet" || !vet.open || (!vet.proposed && !vet.paused)
    ) continue;
    const brief = items.find((each) =>
      each.type === "bus" && each.direction === "in" &&
      each.messageId === vet.messageId
    );
    return {
      messageId: vet.messageId,
      from: vet.from,
      fromTitle: vet.fromTitle,
      ...(vet.proposed ? { proposed: vet.proposed } : {}),
      ...(vet.proposal ? { proposal: vet.proposal } : {}),
      ...(vet.paused ? { paused: vet.paused } : {}),
      brief: brief?.type === "bus" ? brief.text : "",
      ...(brief?.type === "bus" && brief.relay
        ? { said: brief.relay.text }
        : {}),
    };
  }
  return null;
}

/**
 * The newest thing the user said on the session's own thread, so the
 * overview can show it beside the reply it is waiting for or got.
 */
export function lastSaid(
  transcript: Transcript | null,
): { text: string; seq: number; files?: SentFile[] } | null {
  if (!transcript) return null;
  const items = transcript.items(MAIN_SCOPE);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.type === "user") {
      // Comments sent alone show as what the user wrote of them: never the
      // agent's words they quote, which are not the user's.
      const text = item.text.trim() ||
        (item.comments ?? []).map((each) => each.text).join("\n");
      return {
        text,
        seq: item.seq,
        ...(item.files?.length ? { files: item.files } : {}),
      };
    }
  }
  return null;
}

const LANDING_LABEL: Record<MemberLanding["state"], string> = {
  uncommitted: "uncommitted changes",
  committed: "committed, not landed",
  landed: "landed",
  nothing: "nothing committed",
  shared: "",
  unknown: "",
};

/** The same, after a count: "1 with uncommitted changes". */
const SUMMARY_LABEL: Record<MemberLanding["state"], string> = {
  ...LANDING_LABEL,
  uncommitted: "with uncommitted changes",
};

/** How one session's work stands in git, in a few words; empty for none. */
export function landingLabel(landing: MemberLanding | undefined): string {
  if (!landing) return "";
  const label = LANDING_LABEL[landing.state];
  return landing.state === "committed" && landing.ahead > 0
    ? `${landing.ahead} commit${landing.ahead === 1 ? "" : "s"} not landed`
    : label;
}

/** The family's landing in one line: "2 landed, 1 with uncommitted changes". */
export function landingSummary(landing: FamilyLanding | null): string {
  if (!landing) return "";
  const counts = new Map<string, number>();
  for (const member of landing.members) {
    if (member.state === "shared" || member.state === "unknown") continue;
    const label = SUMMARY_LABEL[member.state];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const open = landing.members.flatMap((member) => member.pulls)
    .filter((pull) => pull.state === "open").length;
  const parts = [...counts].map(([label, n]) => `${n} ${label}`);
  if (open > 0) parts.push(`${open} pull request${open === 1 ? "" : "s"} open`);
  return parts.join(", ");
}

/**
 * Whether the message at `seq` is one a mark already shows: it falls within
 * the turn whose final message was marked.
 */
export function marked(overview: SessionOverview, seq: number): boolean {
  return overview.marks.some((mark) =>
    !!mark.source && seq >= mark.source.from &&
    seq <= (mark.source.turnEnd ?? mark.source.to)
  );
}

/**
 * A passage the user points the agent at, not yet sent: a chip above the
 * composer. `quote` is the words as selected, the agent's or anyone's; only
 * `text`, what the user wrote about it (empty for a bare quote), is theirs.
 */
export interface CommentDraft {
  /** The `helm.mark` the quote is from, if from a mark's card. */
  mark?: number;
  /** The reply's seq, for a comment on the overview's latest reply. */
  reply?: number;
  /** The event the quote was selected in, in the chat. */
  seq?: number;
  /** Who said it, for the chip: helm says so to the agent from its log. */
  who?: string;
  /** When it was said (ISO), for the chip. */
  at?: string;
  quote: string;
  text: string;
}

/**
 * Passages as a `prompt` carries them: where each is from, the quote, the
 * user's words. Who said it is not sent: helm reads that from its log.
 */
export function forHelm(
  comments: CommentDraft[],
): { mark?: number; seq?: number; quote: string; text: string }[] {
  return comments.map(({ mark, reply, seq, quote, text }) => ({
    ...(mark !== undefined ? { mark } : {}),
    ...(mark === undefined && (seq ?? reply) !== undefined
      ? { seq: seq ?? reply }
      : {}),
    quote,
    text,
  }));
}

/**
 * The composer's text with the reference line for chip `number`, "[N] ",
 * put in: on the cursor's line when that line is empty, else on a new line
 * at the end. The chips and the passages helm sends are numbered alike, so
 * the user's lines point at one unambiguously, and line up as a numbered
 * list. Returns the text and where the cursor goes: just after the "[N] ".
 */
export function withReference(
  value: string,
  cursor: number,
  number: number,
): { value: string; cursor: number } {
  const at = Math.max(0, Math.min(cursor, value.length));
  const start = value.lastIndexOf("\n", at - 1) + 1;
  const end = value.indexOf("\n", at);
  const line = value.slice(start, end < 0 ? value.length : end);
  const pointer = `[${number}] `;
  if (line.trim() === "") {
    const before = value.slice(0, start);
    return {
      value: before + pointer + value.slice(start + line.length),
      cursor: before.length + pointer.length,
    };
  }
  const body = value.replace(/\n\s*$/, "");
  const lead = body === "" ? "" : "\n";
  return {
    value: body + lead + pointer,
    cursor: body.length + lead.length + pointer.length,
  };
}

/**
 * The composer's text once chip `removed` (1-based) of `count` is taken
 * away, and the chips after it move up one. A line that starts with
 * "[removed]" and has nothing after it goes; one with words after it keeps
 * them, without the "[removed]", so it points at no chip. A line starting
 * with "[j]", removed < j <= count, becomes "[j-1]". Nothing else changes.
 */
export function withoutReference(
  value: string,
  removed: number,
  count: number,
): string {
  const lines: string[] = [];
  for (const line of value.split("\n")) {
    const match = /^\[(\d+)\]( ?)(.*)$/.exec(line);
    const number = match ? Number(match[1]) : 0;
    if (!match || number < removed || number > count) lines.push(line);
    else if (number > removed) {
      lines.push(`[${number - 1}]${match[2]}${match[3]}`);
    } else if (match[3].trim() !== "") lines.push(match[3]);
  }
  return lines.join("\n");
}

/** The part of the drafts store comments are kept in. */
interface DraftStore {
  get(key: string): string | boolean | undefined;
  set(key: string, value: string): void;
  clear(prefix: string): void;
}

const MAX_QUOTE = 4000;
/** As many as one `prompt` carries. */
const MAX_CHIPS = 50;

/**
 * The passages the user has picked and not sent, per session, in order:
 * kept in the drafts store with the composer's text, so a reload of the
 * page (helm reloads it when it updates) loses none.
 */
export class CommentDrafts {
  #drafts: DraftStore;

  constructor(drafts: DraftStore) {
    this.#drafts = drafts;
  }

  static key(sessionId: string): string {
    return `comments:${sessionId}`;
  }

  list(sessionId: string): CommentDraft[] {
    const raw = this.#drafts.get(CommentDrafts.key(sessionId));
    if (typeof raw !== "string") return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((each) =>
        typeof each?.quote === "string" && typeof each?.text === "string"
      ).map(clean);
    } catch {
      return [];
    }
  }

  /** Adds a passage at the end; false if there are no words to quote. */
  add(sessionId: string, comment: CommentDraft): boolean {
    const quote = comment.quote.trim().slice(0, MAX_QUOTE);
    if (!quote) return false;
    const list = this.list(sessionId);
    if (list.length >= MAX_CHIPS) return false;
    this.#write(sessionId, [
      ...list,
      clean({ ...comment, quote, text: comment.text.trim() }),
    ]);
    return true;
  }

  remove(sessionId: string, index: number): void {
    this.#write(
      sessionId,
      this.list(sessionId).filter((_, each) => each !== index),
    );
  }

  /**
   * Forgets the passages that went with a message, keeping any added while
   * it was on its way.
   */
  sent(sessionId: string, sent: CommentDraft[]): void {
    const left = [...sent];
    this.#write(
      sessionId,
      this.list(sessionId).filter((each) => {
        const at = left.findIndex((one) =>
          one.quote === each.quote && one.text === each.text &&
          one.mark === each.mark && one.seq === each.seq &&
          one.reply === each.reply
        );
        if (at < 0) return true;
        left.splice(at, 1);
        return false;
      }),
    );
  }

  #write(sessionId: string, list: CommentDraft[]): void {
    const key = CommentDrafts.key(sessionId);
    if (list.length === 0) this.#drafts.clear(key);
    else this.#drafts.set(key, JSON.stringify(list));
  }
}

/** A draft with only the fields it should have, of the right types. */
function clean(each: Record<string, unknown> & CommentDraft): CommentDraft {
  const number = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value > 0;
  return {
    ...(number(each.mark) ? { mark: each.mark } : {}),
    ...(number(each.reply) ? { reply: each.reply } : {}),
    ...(number(each.seq) ? { seq: each.seq } : {}),
    ...(typeof each.who === "string" ? { who: each.who } : {}),
    ...(typeof each.at === "string" ? { at: each.at } : {}),
    quote: each.quote,
    text: each.text,
  };
}

/**
 * Where a comment's quote sits in a text: the run of characters that matches
 * it with all whitespace ignored, as [start, end) offsets into `text`, or
 * null. A selection's text and the page's text differ in their whitespace
 * (line breaks between blocks), never in their letters.
 */
export function findQuote(
  text: string,
  quote: string,
): [number, number] | null {
  const wanted = quote.replace(/\s+/g, "");
  if (!wanted) return null;
  const positions: number[] = [];
  let bare = "";
  for (let index = 0; index < text.length; index++) {
    if (/\s/.test(text[index])) continue;
    positions.push(index);
    bare += text[index];
  }
  const at = bare.indexOf(wanted);
  if (at < 0) return null;
  return [positions[at], positions[at + wanted.length - 1] + 1];
}

type Reply = ReturnType<typeof newestReply>;
type Said = ReturnType<typeof lastSaid>;

/**
 * One turn's words as the overview draws them: what the host sent
 * (`SessionOverview.replies`), or the message streaming in now.
 */
export interface ShownReply {
  /** The turn end `ack-answer` names; 0 while its turn runs. */
  end: number;
  seq: number;
  text: string;
  at?: string;
  turnsAgo?: number;
  earlier?: OverviewWords[];
  unread?: boolean;
  running?: boolean;
  reportedTo?: OverviewReply["reportedTo"];
  streaming: boolean;
}

/**
 * A card the agent is writing: it called `mark_message`, so its turn's final
 * message will be this label's next version. The overview draws it as that
 * card at once, in the place the card will settle into, with the words as they
 * stream, so the message is never drawn as a reply and then moved.
 */
export interface WritingMark {
  label: string;
  /** The version it will be. */
  version: number;
  /** The words so far: empty until the agent says something after the call. */
  text: string;
  streaming: boolean;
  request: number;
}

/**
 * The card being written, if any: a pending mark the overview does not show
 * yet. Its words are the newest reply, once that comes after the call.
 */
export function writingMark(
  overview: SessionOverview,
  pending: PendingMark | null,
  reply: Reply,
): WritingMark | null {
  if (!pending) return null;
  const marks = [...overview.marks, ...(overview.dismissed ?? [])]
    .filter((mark) => mark.label === pending.label);
  if (
    pending.settled !== null &&
    marks.some((mark) => mark.seq >= pending.settled!)
  ) {
    return null;
  }
  const current = marks.reduce<OverviewMark | null>(
    (best, mark) => !best || mark.seq > best.seq ? mark : best,
    null,
  );
  const words = reply && (reply.streaming || reply.seq > pending.request)
    ? reply
    : null;
  return {
    label: pending.label,
    version: (current?.version ?? 0) + 1,
    text: words?.text ?? "",
    streaming: words?.streaming ?? false,
    request: pending.request,
  };
}

export type OverviewSection =
  | "marks"
  | "assumptions"
  | "work"
  | "needs"
  | "said"
  | "answer"
  | "reply"
  | "keepers"
  | "progress";

/**
 * The order of an overview, top to bottom: what the agent put to the user
 * (its marks) first, then assumptions, work and needs, and at the bottom,
 * above the composer, the conversation's newest: the answers to the user's
 * messages they have not acknowledged, the user's newest message (only
 * until it is answered), and what else the agent said.
 *
 * Which of the agent's words show is the host's to say (`answers` and
 * `replies`, docs/overview.md "What the agent said"): nothing here drops
 * one. The page adds only what it holds before the host can: the message
 * streaming in. And it draws on the card being written (`writing`) the
 * words that card will hold, not twice. An answer the page keeps on screen
 * after it was seen (and so acknowledged) is a card the host no longer
 * sends, and in its place the host sends that turn as the newest reply: the
 * answer's card draws it, not a reply card as well.
 */
export function overviewLayout(
  overview: SessionOverview,
  reply: Reply,
  said: Said,
  status: SessionStatus,
  pending: PendingMark | null = null,
): {
  sections: OverviewSection[];
  /** What the agent said beside its answers, oldest first. */
  replies: ShownReply[];
  /** The newest of `replies`. */
  reply: ShownReply | null;
  /** The card the agent is writing, drawn among the marks. */
  writing: WritingMark | null;
  /** The user's message has no reply yet, and the agent is at work. */
  waiting: boolean;
  /**
   * The newest finished turn's reply is one the user has read, and a new
   * turn is running: drawn folded, labelled as from the previous turn, so a
   * question the user already answered does not read as asked now. One they
   * have not read stays open.
   */
  previous: boolean;
} {
  const answers = overview.answers ?? [];
  const answering = new Set(answers.map((each) => each.end));
  let replies: ShownReply[] = (overview.replies ?? [])
    .filter((each) => !answering.has(each.end))
    .map((each) => ({ ...each, streaming: false }));
  const known = Math.max(
    0,
    ...replies.map((each) => each.seq),
    ...answers.map((each) => each.seq),
  );
  if (reply?.streaming) {
    // The running turn's whole messages so far go before the one streaming.
    const running = replies.at(-1)?.running ? replies.pop()! : null;
    replies.push({
      end: 0,
      seq: 0,
      text: reply.text,
      running: true,
      streaming: true,
      ...(running
        ? {
          earlier: [...(running.earlier ?? []), {
            seq: running.seq,
            text: running.text,
          }],
        }
        : {}),
    });
  } else if (reply && reply.seq > known && !marked(overview, reply.seq)) {
    // A whole message the page holds before the host's overview has it.
    replies.push({
      end: 0,
      seq: reply.seq,
      text: reply.text,
      running: true,
      streaming: false,
    });
  }
  const writing = writingMark(overview, pending, reply);
  if (writing && pending) {
    replies = replies.filter((each) =>
      !each.streaming && each.seq <= pending.request
    );
  }
  const busy = status === "working" || status === "waiting";
  const sections: OverviewSection[] = [
    ...(busy && overview.turn ? ["progress" as const] : []),
    ...(overview.marks.length > 0 || (overview.dismissed?.length ?? 0) > 0 ||
        writing
      ? ["marks" as const]
      : []),
    ...(overview.keepers?.length ? ["keepers" as const] : []),
    "assumptions",
    "work",
    "needs",
  ];
  const answered = !!said &&
    ((!!reply && (reply.streaming || reply.seq > said.seq)) ||
      known > said.seq);
  const showSaid = !!said && (!answered || busy);
  // The open answers, and the way to past ones once there are any.
  if (answers.length > 0 || (overview.answered ?? 0) > 0) {
    sections.push("answer");
  }
  if (showSaid && answered) sections.push("said");
  if (replies.length > 0 || (overview.earlierUnread ?? 0) > 0) {
    sections.push("reply");
  }
  if (showSaid && !answered) sections.push("said");
  const newest = replies.at(-1) ?? null;
  const ended = replies.findLast((each) => !each.running);
  return {
    sections,
    replies,
    reply: newest,
    writing,
    waiting: showSaid && !answered && busy,
    previous: busy && !!ended && !ended.unread,
  };
}

/**
 * The members that fold behind "N done": archived, with every session below
 * them archived too, so none that still works loses the row it hangs from.
 */
export function foldedMembers(members: OverviewMember[]): Set<string> {
  const folded = new Set<string>();
  members.forEach((member, index) => {
    if (!member.archived) return;
    for (const below of members.slice(index + 1)) {
      if (below.depth <= member.depth) break;
      if (!below.archived) return;
    }
    folded.add(member.sessionId);
  });
  return folded;
}

/** What the user saw of each session's draft: kept for this page's life. */
const draftLooks = new Map<string, { before: number | null; seq: number }>();

/**
 * Whether a notes session's draft has changed since the user last looked at
 * it: a newer version than the one they last had on screen, in this browser.
 * Seeing it records it; the answer holds until the next version comes, so
 * the card says so for as long as they are looking.
 */
export function draftChanged(
  sessionId: string,
  seq: number,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined =
    globalThis.localStorage,
): boolean {
  let look = draftLooks.get(sessionId);
  if (!look || look.seq !== seq) {
    const key = `helm.draft-seen:${sessionId}`;
    let before: number | null = null;
    try {
      const saved = Number(storage?.getItem(key) ?? NaN);
      before = Number.isFinite(saved) ? saved : null;
      storage?.setItem(key, String(seq));
    } catch {
      // Storage refused: the card says nothing of what changed.
    }
    look = { before: look?.seq ?? before, seq };
    draftLooks.set(sessionId, look);
  }
  return look.before !== null && look.before < seq;
}

/**
 * A notes draft cut around its "Open questions" section: the Markdown before
 * and after it, and the section's list items, each a question the user can
 * answer by a tap. The section is a heading (or a line in bold, or ending in
 * a colon) named "Open questions", and runs to the next heading; it is cut
 * out only when it holds nothing but its list, so no words are lost. Null
 * when there is none.
 */
export function draftQuestions(
  text: string,
): { before: string; questions: string[]; after: string } | null {
  const lines = text.split("\n");
  const title =
    /^\s{0,3}(?:#{1,6}\s+|\*\*|__)?\s*open questions\s*(?:\*\*|__)?:?\s*(?:\*\*|__)?\s*#*\s*$/i;
  const start = lines.findIndex((line) => title.test(line));
  if (start < 0) return null;
  const heading = /^\s{0,3}(?:#{1,6}\s|(?:\*\*|__)[^*_].*(?:\*\*|__):?\s*$)/;
  let end = start + 1;
  while (end < lines.length && !heading.test(lines[end])) end++;
  const body = lines.slice(start + 1, end);
  const item = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+(\S.*)$/;
  const questions: string[] = [];
  // The list ends at the first line of prose not under it: that, and what
  // follows, stays in the draft after the chips.
  let tail = body.length;
  for (const [index, line] of body.entries()) {
    if (!line.trim()) continue;
    const found = line.match(item);
    if (found && found[1].length < 2) {
      questions.push(found[2].replace(/^\[[ xX]\]\s+/, "").trim());
    } else if (questions.length > 0 && /^\s+\S/.test(line)) {
      // A nested item or a continued line belongs to the question above.
      questions[questions.length - 1] += ` ${
        line.trim().replace(/^(?:[-*+]|\d{1,9}[.)])\s+/, "")
      }`;
    } else if (questions.length > 0) {
      tail = index;
      break;
    } else {
      // Prose before any question: leave the draft whole.
      return null;
    }
  }
  if (questions.length === 0) return null;
  return {
    before: lines.slice(0, start).join("\n"),
    questions,
    after: [...body.slice(tail), ...lines.slice(end)].join("\n"),
  };
}

/** What a tapped open question sends: the question, then the answer. */
export function questionAnswer(question: string, answer: string): string {
  return `Re: ${question.replace(/\s+/g, " ").trim()} — ${answer.trim()}`;
}

/** "45s", "12m", "1h 05m": how long a turn has run. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * The Progress section's one line of counts for the running turn: how long
 * it has run, then what it committed, changed and opened, those it has.
 */
export function turnStats(turn: OverviewTurn, now = Date.now()): string[] {
  const parts: string[] = [];
  const started = turn.startedAt ? Date.parse(turn.startedAt) : NaN;
  if (Number.isFinite(started)) parts.push(`${elapsed(now - started)} so far`);
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (turn.commits > 0) parts.push(count(turn.commits, "commit"));
  if (turn.files > 0) parts.push(`${count(turn.files, "file")} changed`);
  const merged = new Set(turn.merged);
  const opened = turn.opened.filter((n) => !merged.has(n));
  if (opened.length > 0) {
    parts.push(`opened ${opened.map((n) => `#${n}`).join(", ")}`);
  }
  if (turn.merged.length > 0) {
    parts.push(`merged ${turn.merged.map((n) => `#${n}`).join(", ")}`);
  }
  return parts;
}
