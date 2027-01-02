/**
 * How to answer the question a session's last words asked, for its decision
 * card: the choices it offers, Yes and No for a plain yes-or-no question,
 * or, for an open question ("How should…?", "A or B?" it cannot read), no
 * quick answer at all, only the box to write one. Kept simple on purpose,
 * and wary: Yes is offered only where the question plainly takes one.
 */

/** One answer button: what it says, and what it sends. */
export interface QuickAnswer {
  label: string;
  /** The words sent to the agent, beside the quoted question. */
  text: string;
}

export const YES: QuickAnswer = { label: "Yes", text: "Yes." };
export const NO: QuickAnswer = { label: "No", text: "No." };

/** What kind of answer a question takes. */
export type QuestionRead =
  | {
    kind: "choices";
    choices: QuickAnswer[];
    /** It offered "something else" too, or a choice was not read. */
    other: boolean;
  }
  | { kind: "yes-no" }
  /**
   * A list of separate decisions, each with a recommendation of its own
   * ("1. A ceiling on exposure (I recommend adding one)"): not one choice
   * among them. Each is answered on its own.
   */
  | { kind: "decisions"; items: DecisionItem[] }
  | { kind: "open" };

/** One of several decisions a prose ask lists. */
export interface DecisionItem {
  /** The decision, without its recommendation. */
  text: string;
  /** What the agent recommends, in its words: "yes", "adding a simple one". */
  recommend?: string;
}

/** More than this many choices is not a quick answer. */
const MAX_CHOICES = 5;
/** A choice longer than this is not a button's worth. */
const MAX_LABEL = 60;

const NUMBERED = /^\s*(?:\d{1,2}|[A-Za-z])[.)]\s+(.+?)\s*$/;
/** "Should I", "Do you want me to", "Would you prefer"… before the choice. */
const LEAD_IN =
  /^(?:(?:so|then|ok|okay),?\s+)?(?:should|shall|do|would|can|could|will)\s+(?:i|we|you)(?:\s+(?:want|like|prefer|rather))?(?:\s+(?:me|us))?(?:\s+to)?\s+(?:either\s+)?/i;
/** "Is it", "Are these"… before "A or B". */
const IS_LEAD_IN = /^(?:is|are|was|were)\s+(?:it|this|that|these|those)\s+/i;
/** "something else", "anything else", "neither": not a choice of its own. */
const OTHER = /^(?:something|anything)\s+else\b|^(?:neither|other|another)\b/i;
/** A clause before the question proper: "If not, …", "So, …". */
const LEADING_CLAUSE =
  /^(?:(?:if|once|given|since|assuming|otherwise|alternatively|then|so|and|but|ok|okay|also|either\s+way)\b[^,?]*,\s*)+/i;
/** "Still open:", "As before:" before a question asked again. */
const RESTATING =
  /^(?:still|also|again|as before|open|reminder|unchanged)\b[^:?]{0,60}:\s*/i;
/** The words that open an open question. */
const OPEN_WORD = /^(?:how|what|which|where|when|why|who|whom|whose)\b/i;
/** The words that open a question answered yes or no. */
const YES_NO_WORD =
  /^(?:should|shall|do|does|did|would|will|can|could|may|might|must|is|are|was|were|am|have|has|had|want|ok|okay|ready|happy|good|fine|sound|sounds|any|anything|go|agree|mind|ship|land|merge|proceed)\b/i;
/** "…, okay?", "…, right?": a tag that asks for a yes. */
const TAG =
  /,\s*(?:ok|okay|right|yes|alright|all right|sound good|agreed)\s*$/i;

/**
 * Reads a question: its choices, a numbered or lettered list closing
 * `message` around the question, else a list after a colon ("…: A, B, or
 * something else?"), else "A or B" after a lead-in such as "Should I".
 * Failing that, a plain yes-or-no question by its first word; anything
 * else is open.
 */
export function readQuestion(question: string, message = ""): QuestionRead {
  const items = listItems(question, message);
  const decisions = items && separateDecisions(items);
  if (decisions) return { kind: "decisions", items: decisions };
  const choices = (items && listChoices(items)) ?? colonChoices(question) ??
    orChoices(question);
  if (choices) return { kind: "choices", ...choices };
  const body = plain(question).replace(RESTATING, "")
    .replace(LEADING_CLAUSE, "");
  if (OPEN_WORD.test(body)) return { kind: "open" };
  // "A or B" it could not read is no yes-or-no question; "or not" is.
  if (/\bor\b(?!\s+(?:not|no)\b)/i.test(body)) return { kind: "open" };
  if (YES_NO_WORD.test(body) || TAG.test(body)) return { kind: "yes-no" };
  return { kind: "open" };
}

/** The choices a question offers, or null: see `readQuestion`. */
export function choicesOf(
  question: string,
  message = "",
): QuickAnswer[] | null {
  const read = readQuestion(question, message);
  return read.kind === "choices" ? read.choices : null;
}

type Choices = { choices: QuickAnswer[]; other: boolean };

/** The question without markdown emphasis or its closing "?". */
function plain(question: string): string {
  return question.replace(/\*\*/g, "").trim().replace(/\?+\W*$/, "");
}

/**
 * A recommendation an item carries: "(I recommend yes)", "(recommended)",
 * "— I'd say no", "my pick". Its words after the verb are the
 * recommendation.
 */
const RECOMMEND =
  /\s*(?:\(\s*)?[-–—;,:]?\s*\b(?:I(?:'d|’d| would)?\s+(?:recommend|suggest|say|lean(?:\s+toward)?)|recommended|my pick(?: is)?)\b[:,]?\s*([^)]*?)\s*\)?\s*[.;]?\s*$/i;

/**
 * The items, read as separate decisions, when at least two of them carry
 * a recommendation of their own (and at least half do): a list of
 * alternatives has one recommendation, if any, said after it. Null
 * otherwise.
 */
function separateDecisions(items: string[]): DecisionItem[] | null {
  const read = items.map((item) => {
    const found = RECOMMEND.exec(item);
    if (!found || found.index === 0) return { text: item.trim() };
    return {
      text: item.slice(0, found.index).trim().replace(/[.,;:]$/, ""),
      recommend: found[1].trim() || "yes",
    };
  });
  const carried = read.filter((each) => each.recommend !== undefined).length;
  return carried >= 2 && carried * 2 >= read.length ? read : null;
}

function listChoices(items: string[]): Choices {
  return {
    choices: items.map((item, index) => ({
      label: short(`${index + 1}. ${item}`),
      text: `${index + 1}. ${item}`,
    })),
    other: false,
  };
}

/** A list of two to five items, right after the line that asks. */
function listItems(question: string, message: string): string[] | null {
  const lines = message.replace(/\*\*/g, "").split("\n");
  const asked = question.replace(/\*\*/g, "").trim();
  const at = lines.findLastIndex((line) => asked && line.includes(asked));
  // The question may be the lead-in of the list, or a line after it.
  const items: string[] = [];
  const read = (from: number, step: 1 | -1) => {
    for (let index = from; index >= 0 && index < lines.length; index += step) {
      const line = lines[index];
      if (!line.trim()) {
        if (items.length === 0) continue;
        break;
      }
      const found = NUMBERED.exec(line);
      if (!found) break;
      items.push(found[1]);
    }
  };
  if (at >= 0) read(at + 1, 1);
  if (items.length < 2 && at >= 0) {
    items.length = 0;
    read(at - 1, -1);
    items.reverse();
  }
  if (items.length < 2 || items.length > MAX_CHOICES) return null;
  return items;
}

/**
 * "How should agents read it: a flag, a different tool, or something
 * else?": a flag, a different tool, and another answer besides.
 */
function colonChoices(question: string): Choices | null {
  const body = plain(question);
  const colon = body.lastIndexOf(": ");
  if (colon < 0) return null;
  const parts = alternatives(body.slice(colon + 2));
  return parts && toChoices(parts);
}

/** "Should I land it now or wait for CI?": land it now, wait for CI. */
function orChoices(question: string): Choices | null {
  const body = plain(question);
  const lead = LEAD_IN.exec(body) ?? IS_LEAD_IN.exec(body);
  if (!lead) return null;
  const parts = alternatives(body.slice(lead[0].length));
  // After a lead-in, a list of three ("do A, B or C") shares words the
  // buttons would lose: only two are read.
  if (!parts) return null;
  const real = parts.filter((part) => !OTHER.test(part));
  if (real.length !== 2 || real.some((part) => part.includes(","))) {
    return null;
  }
  return toChoices(parts);
}

/**
 * The alternatives in "A, B, or C" or "A or B", or null when the words are
 * not such a list. "or not" leaves it a yes-or-no question.
 */
function alternatives(text: string): string[] | null {
  const trimmed = text.trim();
  if (trimmed.includes(",")) {
    const parts = trimmed.split(/\s*,\s*/);
    const last = parts.length - 1;
    // A list of choices ends "…, or C"; "A, B, C" is not one.
    if (!/^or\s+/i.test(parts[last])) return null;
    parts[last] = parts[last].replace(/^or\s+/i, "");
    // "A or B, or something else" is A, B and something else.
    const spread = parts.length === 2 && !OTHER.test(parts[0])
      ? [...parts[0].split(/\s+or\s+/i), parts[1]]
      : parts;
    return spread.every(Boolean) ? spread : null;
  }
  const parts = trimmed.split(/\s+or\s+/i);
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (/^(?:not|no)\b/i.test(parts[1])) return null;
  return parts;
}

function toChoices(parts: string[]): Choices | null {
  const other = parts.some((part) => OTHER.test(part));
  const real = parts.filter((part) => !OTHER.test(part));
  if (real.length < 2 || real.length > MAX_CHOICES) return null;
  if (real.some((part) => part.length > MAX_LABEL)) return null;
  return {
    choices: real.map((choice) => ({
      label: capital(choice.replace(/`/g, "")),
      text: `${capital(choice)}.`,
    })),
    other,
  };
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function short(text: string): string {
  return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;
}

/** A paragraph this long or shorter is the card's headline whole. */
export const SHORT_PARAGRAPH = 300;

/** How a question card lays out the agent's last words. */
export interface QuestionParts {
  /** The headline: the question's whole paragraph, or the question. */
  ask: string;
  /** The rest of a long paragraph, before the question: shown open. */
  lead: string;
  /** The paragraphs before it: folded behind "more". */
  context: string;
}

/**
 * The question in the paragraph that asks it: so "Shall I do that?" keeps
 * the sentence "that" points to. A paragraph short enough is the headline
 * whole; a longer one keeps the question as headline, its lead-in above.
 * Earlier paragraphs are context. Not found in `message`, the question
 * stands alone.
 */
export function questionParts(
  question: string,
  message: string,
): QuestionParts {
  const asked = question.trim();
  const alone = { ask: asked, lead: "", context: "" };
  if (!asked) return alone;
  // The question is given without markdown emphasis.
  let text = message;
  let at = text.lastIndexOf(asked);
  if (at < 0) {
    text = message.replaceAll("**", "");
    at = text.lastIndexOf(asked);
  }
  if (at < 0) return alone;
  const breaks = [...text.matchAll(/\n[ \t]*\n/g)];
  const before = breaks.filter((each) => each.index! < at).at(-1);
  const after = breaks.find((each) => each.index! >= at + asked.length);
  const start = before ? before.index! + before[0].length : 0;
  const paragraph = text.slice(start, after?.index ?? text.length).trim();
  const context = text.slice(0, before?.index ?? 0).trim();
  if (paragraph.length <= SHORT_PARAGRAPH) {
    return { ask: paragraph, lead: "", context };
  }
  const lead = text.slice(start, at).trim();
  return { ask: asked, lead, context };
}

/**
 * What makes two asks the same question: its words without a "Still
 * open:" before them, case or emphasis. An agent that restates a question
 * at the end of each report asks one thing, not many.
 */
export function askKey(question: string): string {
  return plain(question)
    .replace(RESTATING, "")
    .toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120);
}
