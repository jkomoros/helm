/**
 * What the overview shows, worked out without drawing it: which view a
 * session is in, the status line, a redline between two versions of a mark,
 * and the newest reply as the open transcript holds it, streaming or not.
 * `overview-view.ts` draws it.
 */

import type {
  FamilyLanding,
  MemberLanding,
  SessionOverview,
  SessionStatus,
} from "../host/types.ts";
import { MAIN_SCOPE, type Transcript } from "./model.ts";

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
 * The status line: the session's state and what it is doing, or, while it
 * rests, which session below it is working and on what; then how the family
 * below stands. Made from the overview alone: deterministic, no model.
 */
export function statusLine(overview: SessionOverview): string[] {
  const { status } = overview;
  const parts = [STATE[status.status]];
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
 * The newest thing the user said on the session's own thread, so the
 * overview can show it beside the reply it is waiting for or got.
 */
export function lastSaid(
  transcript: Transcript | null,
): { text: string; seq: number } | null {
  if (!transcript) return null;
  const items = transcript.items(MAIN_SCOPE);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.type === "user") return { text: item.text, seq: item.seq };
  }
  return null;
}

/** The last few lines of a text, for a strip that shows what is newest. */
export function tail(text: string, lines = 4): string {
  const all = text.trimEnd().split("\n");
  return all.length > lines ? `…\n${all.slice(-lines).join("\n")}` : text;
}

const LANDING_LABEL: Record<MemberLanding["state"], string> = {
  uncommitted: "uncommitted changes",
  committed: "committed, not landed",
  landed: "landed",
  nothing: "nothing committed",
  shared: "",
  unknown: "",
};

/** How one session's work stands in git, in a few words; empty for none. */
export function landingLabel(landing: MemberLanding | undefined): string {
  if (!landing) return "";
  const label = LANDING_LABEL[landing.state];
  return landing.state === "committed" && landing.ahead > 0
    ? `${landing.ahead} commit${landing.ahead === 1 ? "" : "s"} not landed`
    : label;
}

/** The family's landing in one line: "2 landed, 1 uncommitted". */
export function landingSummary(landing: FamilyLanding | null): string {
  if (!landing) return "";
  const counts = new Map<string, number>();
  for (const member of landing.members) {
    if (member.state === "shared" || member.state === "unknown") continue;
    const label = LANDING_LABEL[member.state];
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
 * What the composer starts from when the user rejects an assumption: the
 * agent's words quoted, so the reply reads as about them, and room for why.
 */
export function rejectDraft(text: string, draft = ""): string {
  const quote = text.split("\n").map((line) => `> ${line}`).join("\n");
  const start = `${quote}\n\nNo: `;
  // What they had typed already stays, after the quote.
  return draft.trim() ? `${start}${draft}` : start;
}

/** A reject waiting for the message that says why. */
export interface PendingReject {
  sessionId: string;
  assumption: string;
}

/**
 * The record a sent message settles, once helm has it: a reject is the
 * user's own words, so it is recorded only after they went, and never for
 * a send that failed or a message to another session.
 */
export function rejectAfterSend(
  pending: PendingReject | null,
  sessionId: string,
  text: string,
  sent: boolean,
): {
  kind: "settle-assumption";
  sessionId: string;
  assumption: string;
  verdict: "reject";
  note: string;
} | null {
  if (!pending || pending.sessionId !== sessionId || !sent) return null;
  return {
    kind: "settle-assumption",
    sessionId,
    assumption: pending.assumption,
    verdict: "reject",
    note: text,
  };
}
