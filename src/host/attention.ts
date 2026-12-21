/**
 * Whether a session has something for the human: new words since they last
 * looked (unread, the blue dot), or a question to them they have not answered
 * (the amber dot, the colour of everything else that waits on them).
 *
 * - Unread: its turn has ended and its own agent has written something after
 *   the point the human last had it open. Opening it on a visible page
 *   clears it; "Mark as unread" puts it back.
 * - Asks: its turn has ended waiting on the human, and nobody has given it
 *   anything since. Seeing it does not clear it, as an answer is the task;
 *   replying does, and so does "Mark as done". It waits on them when
 *   - its last words end on a question. A session another one started
 *     asks that one first: its question waits on the human only once its
 *     parent is not working (it took the report and did not answer, as
 *     parents are told never to ask the human again), or with no parent
 *     in view (`parentIdle`). A parent's message to it answers it;
 *   - its agent said, with `waiting_on_user`, that it is blocked on the human
 *     doing something outside helm. Any session may: what it waits on is
 *     the human's to do, not its parent's;
 *   - its agent asked, with `request_approval`, for the human's go on an
 *     act (a `waiting_on_user` with an act to approve). Any session may, as
 *     the go is the human's to give. Unlike the rest, a reply does not
 *     clear it: it stands until the human answers it from its card
 *     (Approve, Don't, or words from its box), says it is done, or the
 *     agent replaces it with a newer card or takes it back
 *     (`standingApproval`). A message about something else leaves it;
 *   - its last words say it waits on the human's go ("that needs your
 *     go"), and it called neither: a guessed approval, for any session;
 *   - its last words hand the human a step to do by hand ("copy this brief
 *     to your agents", "run this on your machine"), and it called no tool:
 *     a guessed step, for any session, dismissed as the guessed go is;
 *   - its agent marked a pitch or plan, which waits on the human's decision.
 *     A decision on it also clears it, and so does dismissing it from the
 *     overview, with any question its message ended on. A sub-agent's too:
 *     the decision is the human's, and its parent is told not to relay it.
 *
 * Neither shows for an archived session or a claims call. While it works
 * (on a message from another session, say), only an action or a pitch or
 * plan it left open still asks: its words are not yet its last.
 *
 * Apart from both, a change of its that shipped or whose CI broke
 * (`helm.lifecycle.changed`, from the lifecycle watch) is a notice for the
 * human, working or not. Good news is told until they open the session; it
 * is a line on its row, not an item of Needs you. A failure is in Needs you
 * with a card on the session's own overview, so opening the session does
 * not clear it: Done on that card does, or the change's next news (CI
 * passing, a stage no longer failing).
 */

import type { AttentionState } from "./store.ts";
import type { Awaits, LifecycleNotice, StoredSession } from "./types.ts";

export interface Attention {
  unread: boolean;
  asks: boolean;
  awaits?: Awaits;
  /** The sentence it asked, when it asks by its last words. */
  question?: string;
  lifecycle?: LifecycleNotice;
}

export function attentionOf(
  session: Pick<StoredSession, "status" | "archived" | "role" | "parentId">,
  state: AttentionState | undefined,
  /**
   * For a session another started: its parent is not working, or is gone,
   * so a question its last words end on is the human's to answer.
   */
  parentIdle = false,
): Attention {
  const notice = lifecycleNotice(session, state);
  const attention = attentionOfWords(session, state, parentIdle);
  return notice ? { ...attention, lifecycle: notice } : attention;
}

/**
 * A change's notice the human has not yet seen (good news) or said is done
 * (a failure, which waits on them with a card until they do).
 */
export function lifecycleNotice(
  session: Pick<StoredSession, "archived" | "role">,
  state: AttentionState | undefined,
): LifecycleNotice | undefined {
  const event = state?.lifecycle;
  if (
    !event || event.cleared || session.archived ||
    session.role === "claims" ||
    (!event.failed && event.seq <= state.seenSeq) ||
    event.seq <= state.doneSeq
  ) return undefined;
  return {
    seq: event.seq,
    text: event.text,
    stage: event.stage,
    failed: event.failed,
  };
}

function attentionOfWords(
  session: Pick<StoredSession, "status" | "archived" | "role" | "parentId">,
  state: AttentionState | undefined,
  parentIdle: boolean,
): Attention {
  const words = state?.lastWords;
  // An action or a mark it left open asks whether or not it has said
  // anything yet: an agent may ask the user to send a message before its
  // first words.
  if (
    !state || session.archived || session.role === "claims"
  ) return { unread: false, asks: false };
  // While it works, its words are not yet its last, so they neither ask nor
  // are new. What it said it waits on, an action or a decision, still does:
  // a message from another session or a background task it hears meanwhile
  // answers neither, and the human, who still owes it, should not see it
  // leave Needs you and come back when that turn ends.
  const working = session.status === "working";
  const unread = !working && !!words && words.seq > state.seenSeq;
  // Since the human last answered it, or said it was done.
  const open = (seq: number) =>
    seq > state.doneSeq && seq > state.lastPromptSeq;
  const waiting = state.waiting;
  if (
    waiting && !waiting.withdrawn &&
    (isStanding(waiting) ? standsOpen(state, waiting.seq) : open(waiting.seq))
  ) {
    return {
      unread,
      asks: true,
      awaits: {
        kind: "action",
        action: waiting.action,
        ...(waiting.send ? { send: waiting.send } : {}),
        ...(waiting.approve ? { approve: waiting.approve } : {}),
        ...(waiting.dream ? { dream: waiting.dream } : {}),
        ...(waiting.panel ? { panel: waiting.panel } : {}),
        ...(waiting.browser ? { browser: waiting.browser } : {}),
      },
    };
  }
  const marked = state.marked;
  // The user took it off their overview: done with it, as Mark as done is,
  // question and all.
  // Only the agent's own mark, of its newest words: one the user made of an
  // older message says nothing of a question asked since.
  if (
    marked?.dismissed && marked.byAgent && marked.seq > (words?.seq ?? 0)
  ) {
    return { unread, asks: false };
  }
  if (
    marked && marked.byAgent && open(marked.seq) &&
    marked.seq > (state.decidedSeq ?? 0) &&
    (marked.label === "pitch" || marked.label === "plan")
  ) {
    return {
      unread,
      asks: true,
      awaits: { kind: marked.label, mark: marked.seq },
    };
  }
  const question = words && !working &&
      (session.parentId === null || parentIdle) && open(words.seq)
    ? askingSentence(words.text)
    : null;
  if (question !== null) return { unread, asks: true, question };
  // Its last words say it waits on the user's go, and it did not call
  // `request_approval`: the go is the user's to give, parent or not.
  const go = words && !working && open(words.seq)
    ? awaitingGo(words.text)
    : null;
  if (go !== null) {
    return {
      unread,
      asks: true,
      awaits: {
        kind: "action",
        action: "Give it your go",
        approve: { act: go, guessed: true },
      },
    };
  }
  // Its words hand the user a step to do by hand ("copy this to…", "run
  // this on your machine"): it waits on them as surely, though it called
  // no tool to say so.
  const step = words && !working && open(words.seq)
    ? awaitingStep(words.text)
    : null;
  return step === null ? { unread, asks: false } : {
    unread,
    asks: true,
    awaits: {
      kind: "action",
      action: "Do the step it gave you",
      approve: { act: step, guessed: true, step: true },
    },
  };
}

type Waiting = NonNullable<AttentionState["waiting"]>;

/**
 * An Approve card the agent asked for with `request_approval`: not a
 * hand-off, a model or a config change, whose cards have answers of their
 * own, and not a guess from its words.
 */
function isStanding(waiting: Waiting): boolean {
  const ask = waiting.approve;
  return !!ask && !ask.guessed && !ask.step && !ask.handoff && !ask.model &&
    !ask.config;
}

/** Not answered from its card, nor said done, since it was asked. */
function standsOpen(state: AttentionState, seq: number): boolean {
  return seq > state.doneSeq && seq > (state.answeredSeq ?? 0);
}

/**
 * The session's Approve card (`request_approval`) and how it stands:
 * "open", still waiting on the human, whatever else they have said since;
 * "dismissed", taken down by the human's Done without an answer, so the
 * agent must ask again if it still needs the go. Null when it has none, it
 * was answered from its card, or the agent replaced or withdrew it.
 */
export function standingApproval(
  state: AttentionState | undefined,
): { seq: number; act: string; state: "open" | "dismissed" } | null {
  const waiting = state?.waiting;
  if (!state || !waiting || waiting.withdrawn || !isStanding(waiting)) {
    return null;
  }
  if (waiting.seq <= (state.answeredSeq ?? 0)) return null;
  return {
    seq: waiting.seq,
    act: waiting.approve!.act,
    state: waiting.seq > state.doneSeq ? "open" : "dismissed",
  };
}

/**
 * Words that say a session waits on the user's go: "needs your go",
 * "waiting for your approval", "awaits your OK". Kept narrow: a wrong
 * reading puts a card in Needs you that the user must dismiss.
 */
const AWAITS_GO = new RegExp(
  String
    .raw`\b(?:needs?|awaits?|awaiting|waits? (?:on|for)|waiting (?:on|for)|` +
    String.raw`requires?|pending|until I have|until I get)\s+` +
    String.raw`(?:your|the user's|the user’s)\s+(?:explicit\s+|final\s+)?` +
    String.raw`(?:go(?:-ahead| ahead)?|approval|OK|okay|sign-?off|say-?so|` +
    String.raw`green light)(?![\w-])`,
  "i",
);

/**
 * The sentence of a message's last paragraph that says it waits on the
 * user's go (see `AWAITS_GO`), or null. Code and quoted lines are not read.
 */
export function awaitingGo(text: string): string | null {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n\n")
    .replace(/^\s*>.*$/gm, "");
  const last = prose.split(/\n\s*\n/).map((each) => each.trim())
    .filter((each) => each.length > 0).at(-1);
  if (last === undefined) return null;
  const sentence = last
    .split(/(?<=[.!?])\s+|\n+/)
    .map((each) => each.trim())
    .find((each) => AWAITS_GO.test(each));
  return sentence === undefined
    ? null
    : sentence.replace(LIST_ITEM, "").replaceAll("**", "");
}

/**
 * Words that hand the user something to do by hand. Not when the agent says
 * it does it itself ("I'll send this to…"). Kept narrow, as `AWAITS_GO` is.
 */
const NOT_MINE = String
  .raw`(?<!\b(?:I|I'll|I’ll|I will|I'd|I’d|I can|we|we'll|we’ll|to|will|helm)\s)`;
const THIS = String
  .raw`(?:it|this|that|these|them|the (?:\w+[ -]){0,2}?(?:brief|prompt|text|message|command|block|snippet))`;
/** Copy or paste a thing somewhere: read in the opening paragraph too. */
const HANDS_OVER = new RegExp(
  String.raw`\b${NOT_MINE}(?:(?:copy|paste|forward)\s+${THIS}\s+` +
    String.raw`(?:[\w-]+\s+){0,3}?(?:to|into|in)|send\s+${THIS}\s+` +
    String.raw`(?:[\w-]+\s+){0,3}?to)\b`,
  "i",
);
const MANUAL_STEP = [
  HANDS_OVER,
  new RegExp(
    String.raw`\b${NOT_MINE}run\b.{0,80}?\b(?:on your (?:machine|mac|laptop|` +
      String.raw`computer)|in your (?:terminal|shell)|locally)\b`,
    "i",
  ),
  /\byou(?:'ll| will|’ll) need to\b/i,
  /\b(?:once|when|after) you(?:'ve| have|’ve)\b.*\b(?:tell me|let me know|ping me)\b/i,
];

/**
 * The sentence that hands the user a step to do by hand ("copy this brief
 * to your agents", "run this on your machine", "once you've signed in, tell
 * me"), or null. Read in the last paragraph, and, for a thing to copy or
 * paste, in the first, which may lead into what is to be copied. Code and
 * quoted lines are not read.
 */
export function awaitingStep(text: string): string | null {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n\n")
    .replace(/^\s*>.*$/gm, "");
  const paragraphs = prose.split(/\n\s*\n/).map((each) => each.trim())
    .filter((each) => each.length > 0);
  const sentences = (paragraph: string | undefined) =>
    (paragraph ?? "").split(/(?<=[.!?])\s+|\n+/).map((each) => each.trim());
  const found = sentences(paragraphs.at(-1))
    .find((each) => MANUAL_STEP.some((pattern) => pattern.test(each))) ??
    (paragraphs.length > 1
      ? sentences(paragraphs[0]).find((each) => HANDS_OVER.test(each))
      : undefined);
  return found === undefined
    ? null
    : found.replace(LIST_ITEM, "").replaceAll("**", "");
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const CLOSERS = `["'”’)\\]*_]*`;
const ENDS_ASKING = new RegExp(`\\?+${CLOSERS}$`);

/**
 * Whether an agent's message ends by asking something: see `askingSentence`.
 */
export function asksUser(text: string): boolean {
  return askingSentence(text) !== null;
}

/**
 * The sentence an agent's message ends by asking, or null: the last
 * sentence of its last paragraph that ends in a question mark. A closing
 * list of choices counts with the paragraph that leads into it. Code,
 * quoted words ("Status?") and quoted lines are not read as asking, but
 * are given back as written in the sentence.
 */
export function askingSentence(text: string): string | null {
  const kept: string[] = [];
  // Each span not read stands in as a mark that holds its place.
  const keep = (span: string) => `${kept.push(span) - 1}`;
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n\n")
    .replace(/^\s*>.*$/gm, "")
    .replace(/`[^`\n]*`/g, keep)
    .replace(/"[^"\n]*"|“[^”\n]*”/g, keep)
    // A single quote opens only after a space or bracket, and closes only
    // before one or punctuation, so "don't" and "it's" are not quotes.
    .replace(
      /(^|[\s([])(['‘][^'‘’\n]*['’])(?=$|[\s.,;:!?)\]])/gm,
      (_, lead: string, span: string) => lead + keep(span),
    );
  const paragraphs = prose.split(/\n\s*\n/).map((each) => each.trim())
    .filter((each) => each.length > 0);
  let last = paragraphs.at(-1);
  if (last === undefined) return null;
  const isList = (paragraph: string) =>
    paragraph.split("\n").every((line) => LIST_ITEM.test(line));
  if (isList(last) && paragraphs.length > 1) {
    last = `${paragraphs.at(-2)}\n${last}`;
  }
  const sentence = last
    .split(new RegExp(`(?<=[.!?]${CLOSERS})\\s+|\\n+`))
    .map((each) => each.trim())
    .filter((each) => ENDS_ASKING.test(each)).at(-1);
  if (sentence === undefined) return null;
  return sentence
    .replace(LIST_ITEM, "")
    .replace(/(\d+)/g, (_, index: string) => kept[Number(index)])
    .replaceAll("**", "");
}

/**
 * Whether it asks only by its last words: a question, or a go it seems to
 * wait for. Not an action, approval or mark it asked for by a tool.
 */
export function byWords(attention: Attention): boolean {
  if (!attention.asks) return false;
  const awaits = attention.awaits;
  return !awaits ||
    (awaits.kind === "action" && awaits.approve?.guessed === true);
}
