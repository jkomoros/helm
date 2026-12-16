/**
 * Quick answers to the question a session's last words asked, for the bar
 * under its chat: Yes and No, or, when the question plainly offers a few
 * choices, those choices. Kept simple on purpose: a question it cannot
 * read gets Yes and No, and Reply… is always there for anything else.
 */

/** One answer button: what it says, and what it sends. */
export interface QuickAnswer {
  label: string;
  /** The words sent to the agent, beside the quoted question. */
  text: string;
}

export const YES: QuickAnswer = { label: "Yes, do it", text: "Yes, do it." };
export const NO: QuickAnswer = { label: "No", text: "No." };

/** More than this many choices is not a quick answer. */
const MAX_CHOICES = 5;
/** A choice longer than this is not a button's worth. */
const MAX_LABEL = 60;

const NUMBERED = /^\s*(?:\d{1,2}|[A-Za-z])[.)]\s+(.+?)\s*$/;
/** "Should I", "Do you want me to", "Would you prefer"… before the choice. */
const LEAD_IN =
  /^(?:(?:so|then|ok|okay),?\s+)?(?:should|shall|do|would|can|could|will)\s+(?:i|we|you)(?:\s+(?:want|like|prefer|rather))?(?:\s+(?:me|us))?(?:\s+to)?\s+(?:either\s+)?/i;

/**
 * The choices a question offers, or null for a plain yes-or-no one:
 * a numbered or lettered list closing `message` just after the question,
 * else "A or B" in the question itself, after a lead-in such as "Should I".
 */
export function choicesOf(
  question: string,
  message = "",
): QuickAnswer[] | null {
  return listChoices(question, message) ?? orChoices(question);
}

/** A list of two to five items, right after the line that asks. */
function listChoices(question: string, message: string): QuickAnswer[] | null {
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
  return items.map((item, index) => ({
    label: short(`${index + 1}. ${item}`),
    text: `${index + 1}. ${item}`,
  }));
}

/** "Should I land it now or wait for CI?": land it now, wait for CI. */
function orChoices(question: string): QuickAnswer[] | null {
  const body = question.replace(/\*\*/g, "").trim().replace(/\?+\W*$/, "");
  const lead = LEAD_IN.exec(body);
  if (!lead) return null;
  const rest = body.slice(lead[0].length);
  const parts = rest.split(/,?\s+or\s+/i);
  if (parts.length !== 2) return null;
  const [first, second] = parts.map((part) => part.trim());
  // "or not", "or something else" leave it a yes-or-no question, and a
  // list ("A, B or C") is not read.
  if (
    !first || !second || first.includes(",") ||
    /^(?:not|no|something|anything)\b/i.test(second)
  ) return null;
  if (first.length > MAX_LABEL || second.length > MAX_LABEL) return null;
  return [first, second].map((choice) => ({
    label: capital(choice),
    text: `${capital(choice)}.`,
  }));
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function short(text: string): string {
  return text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text;
}
