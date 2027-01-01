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
 *     agent asks the same act again or takes its cards back
 *     (`standingApprovals`). A message about something else leaves it.
 *     Cards stack: each act asked is a card of its own;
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

import { isStandingAsk } from "./folds.ts";
import type { AttentionState } from "./store.ts";
import type {
  Awaits,
  LifecycleNotice,
  StandingApproval,
  StoredSession,
} from "./types.ts";

export interface Attention {
  unread: boolean;
  asks: boolean;
  awaits?: Awaits;
  /** Its standing Approve cards not said done, oldest first. */
  approvals?: StandingApproval[];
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
  // Each standing Approve card waits on the user on its own, whatever else
  // they have said since, until answered from it or said done.
  const approvals = cardsOf(state).filter((each) => each.seq > state.doneSeq);
  const cards = approvals.length ? { approvals } : {};
  if (
    waiting && !waiting.withdrawn && !isStanding(waiting) && open(waiting.seq)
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
      ...cards,
    };
  }
  const newest = approvals.at(-1);
  if (newest) {
    // A card may stand for days: a pitch, plan or question that came after
    // it waits on the user beside it, not hidden behind it.
    // A question counts only from a later turn than the newest card: the
    // words that close the turn that raised a card are about that card.
    const beside = besideCards(
      session,
      state,
      parentIdle,
      unread,
      open,
      state.lastPromptSeq > newest.seq,
    );
    if (beside) return { ...beside, approvals };
    return {
      unread,
      asks: true,
      awaits: {
        kind: "action",
        action: `${
          newest.approve.options ? "Decide" : "Approve"
        }: ${newest.approve.act}`,
        approve: newest.approve,
      },
      approvals,
    };
  }
  return besideCards(session, state, parentIdle, unread, open, true) ??
    wordsAlone(state, unread, open, working);
}

/**
 * What it waits on the user for that can stand beside its cards: a pitch
 * or plan it marked, or the question its last words ended on. Null for
 * neither.
 */
function besideCards(
  session: Pick<StoredSession, "status" | "parentId">,
  state: AttentionState,
  parentIdle: boolean,
  unread: boolean,
  open: (seq: number) => boolean,
  /** Whether its last words may ask: see the caller. */
  mayAsk: boolean,
): Attention | null {
  const words = state.lastWords;
  const working = session.status === "working";
  const marked = state.marked;
  // The user took it off their overview: done with it, as Mark as done is,
  // question and all.
  // Only the agent's own mark, of its newest words: one the user made of an
  // older message says nothing of a question asked since.
  if (
    marked?.dismissed && marked.byAgent && marked.seq > (words?.seq ?? 0)
  ) {
    return null;
  }
  // A pitch or plan waits on a decision from its card, and nothing else
  // the user says decides it: it stands across their replies, as an Approve
  // card does, until decided, dismissed or said done. Only a question the
  // agent asked since comes first, as the newer thing it waits on.
  const pitch = marked && marked.byAgent && marked.seq > state.doneSeq &&
      marked.seq > (state.decidedSeq ?? 0) &&
      (marked.label === "pitch" || marked.label === "plan")
    ? { kind: marked.label as "pitch" | "plan", mark: marked.seq }
    : null;
  if (pitch && open(pitch.mark)) return { unread, asks: true, awaits: pitch };
  const question = words && !working && mayAsk &&
      (session.parentId === null || parentIdle) && open(words.seq)
    ? askingSentence(words.text)
    : null;
  if (question !== null) return { unread, asks: true, question };
  if (pitch) return { unread, asks: true, awaits: pitch };
  return null;
}

/** A go or a step helm guesses from its last words, with no card asked. */
function wordsAlone(
  state: AttentionState,
  unread: boolean,
  open: (seq: number) => boolean,
  working: boolean,
): Attention {
  const words = state.lastWords;
  const marked = state.marked;
  if (
    marked?.dismissed && marked.byAgent && marked.seq > (words?.seq ?? 0)
  ) {
    return { unread, asks: false };
  }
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

function isStanding(waiting: Waiting): boolean {
  return isStandingAsk(waiting.approve);
}

/**
 * Its standing Approve cards, Done or not. A state from before cards
 * stacked has none of its own: its one card is `waiting`, unless answered.
 */
function cardsOf(state: AttentionState): StandingApproval[] {
  if (state.approvals) return state.approvals;
  const waiting = state.waiting;
  return waiting && !waiting.withdrawn && isStanding(waiting) &&
      waiting.seq > (state.answeredSeq ?? 0)
    ? [{ seq: waiting.seq, approve: waiting.approve! }]
    : [];
}

/** A standing Approve card, and how it stands (`standingApprovals`). */
export interface CardStanding {
  seq: number;
  act: string;
  state: "open" | "dismissed";
  /** A decision among options (`ask_decision`), not a go on an act. */
  decision?: true;
}

/**
 * The session's Approve cards (`request_approval`), oldest first, and how
 * each stands: "open", still waiting on the human, whatever else they have
 * said since; "dismissed", taken down by the human's Done without an
 * answer, so the agent must ask again if it still needs the go. One
 * answered from its card, taken back, or replaced by the same act asked
 * again is not listed.
 */
export function standingApprovals(
  state: AttentionState | undefined,
): CardStanding[] {
  if (!state) return [];
  return cardsOf(state).map((each) => ({
    seq: each.seq,
    act: each.approve.act,
    state: each.seq > state.doneSeq ? "open" : "dismissed",
    ...(each.approve.options ? { decision: true as const } : {}),
  }));
}

/**
 * "You have N Approve cards standing: …", for a tool result or a reply,
 * from the cards open now; else that none stands.
 */
export function cardsLine(state: AttentionState | undefined): string {
  const open = standingApprovals(state).filter((each) => each.state === "open");
  // Approve cards by name, as agents know them; with a decision, cards.
  const card = open.some((each) => each.decision) ? "card" : "Approve card";
  if (!open.length) return "You have no Approve cards standing.";
  const acts = open.map((each) => `“${each.act}”`).join(", ");
  return open.length === 1
    ? `You have 1 ${card} standing: ${acts}.`
    : `You have ${open.length} ${card}s standing, each answered on its ` +
      `own: ${acts}.`;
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
