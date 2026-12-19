/**
 * Saved templates that seem to fit the first prompt being typed in the
 * new-session form, so the human is reminded of them while it still helps.
 *
 * A plain word overlap: each word of the prompt a template also has counts,
 * rarer ones among the templates more, a hit on its name or its folder's
 * name more again. It is scaled by the root of the prompt's words, not by
 * the template's, so a long system prompt is not held against it and a long
 * prompt still finds a template it names.
 *
 * Words are folded into a few shared meanings first ("import", "take over"
 * and "adopt" are one; "thread", "chat" and "session" another), so a prompt
 * finds a template that says the same thing in other words. A template whose
 * name the prompt hits twice or more, and well ahead of the rest, is a
 * strong match: the form offers it first and louder.
 */

import type { SessionTemplate } from "../host/types.ts";

/** The most templates offered at once. */
export const MAX_MATCHES = 2;
/** Words of its own the prompt needs before anything is offered. */
export const MIN_WORDS = 3;
/** The least score that is offered. */
export const THRESHOLD = 0.3;

const SHORT = new Set(["pr", "ci", "ui", "ux", "qa", "db", "ai", "os", "io"]);

const STOP = new Set(
  ("the and for with that this from into have has had but not are was were " +
    "will would should could can you your our their them they its it's " +
    "what when where which who how why all any some there then than also " +
    "just like make made want need about out over only very more most " +
    "please thing things way get got let use using been being does did " +
    "done one two new now see each other such too")
    .split(" "),
);

/**
 * Words that mean much the same when asking for a session, each folded into
 * the group's first. Kept small: intent verbs and the nouns for a session.
 */
const SAME: string[][] = [
  [
    "adopt",
    "import",
    "take",
    "takeover",
    "bring",
    "carry",
    "migrate",
    "transfer",
    "resume",
    "continue",
    "handoff",
  ],
  ["session", "thread", "conversation", "chat", "transcript"],
  ["fix", "debug", "repair", "broken"],
  ["review", "critique", "audit"],
  ["research", "investigate", "explore"],
  ["build", "implement"],
  ["write", "draft", "compose"],
];
const FOLD = new Map<string, string>(
  SAME.flatMap((group) => group.map((word) => [word, group[0]])),
);

/** `word` roughly singular, and folded into its meaning's group. */
function stem(raw: string): string {
  const one = raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss")
    ? raw.slice(0, -1)
    : raw;
  return FOLD.get(raw) ?? FOLD.get(one) ?? one;
}

/** The words of `text` that carry meaning, lower case, roughly singular. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!raw || STOP.has(raw)) continue;
    if (raw.length < 3 && !SHORT.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/** The last part of a path, as words. */
function folderWords(cwd: string | null): string[] {
  return cwd ? words(cwd.split(/[\\/]/).filter(Boolean).pop() ?? "") : [];
}

/** A template that fits, and whether it fits strongly. */
export interface TemplateMatch {
  template: SessionTemplate;
  strong: boolean;
}

/**
 * The templates that fit `prompt`, best first. `cwd` is the form's folder:
 * a template for it ranks a little higher, once there is a prompt at all,
 * but one for another folder is still offered.
 */
export function matchTemplates(
  prompt: string,
  templates: SessionTemplate[],
  cwd: string | null = null,
): SessionTemplate[] {
  return rankTemplates(prompt, templates, cwd).map((each) => each.template);
}

/** As `matchTemplates`, saying which match is strong (only ever the first). */
export function rankTemplates(
  prompt: string,
  templates: SessionTemplate[],
  cwd: string | null = null,
): TemplateMatch[] {
  const asked = new Set(words(prompt));
  if (asked.size < MIN_WORDS || templates.length === 0) return [];
  const docs = templates.map((each) => ({
    template: each,
    all: new Set([
      ...words(
        [each.name, each.description, each.instructions, each.prompt]
          .join(" "),
      ),
      ...folderWords(each.cwd),
    ]),
    strong: new Set([...words(each.name), ...folderWords(each.cwd)]),
    name: new Set(words(each.name)),
  }));
  const n = docs.length;
  const df = new Map<string, number>();
  for (const doc of docs) {
    for (const word of doc.all) df.set(word, (df.get(word) ?? 0) + 1);
  }
  const scored = docs.map((doc) => {
    let score = 0;
    let hits = 0;
    let strong = false;
    let named = 0;
    for (const word of asked) {
      if (!doc.all.has(word)) continue;
      const weight = Math.log(1 + n / df.get(word)!);
      hits++;
      if (doc.strong.has(word)) strong = true;
      if (doc.name.has(word)) named++;
      // A word of the name is worth more than one in the body, and more again
      // when the prompt hits several of its words.
      score += doc.strong.has(word) ? 2 * weight : weight;
    }
    // One stray word in common is no fit.
    if (hits < 2 && !strong) return { template: doc.template, score: 0, named };
    if (named >= 2) score *= 1 + 0.5 * (named - 1);
    score /= Math.sqrt(asked.size);
    if (score > 0 && cwd && doc.template.cwd === cwd) score *= 1.5;
    return { template: doc.template, score, named };
  });
  const kept = scored
    .filter((each) => each.score >= THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES);
  return kept.map((each, i) => ({
    template: each.template,
    strong: i === 0 && each.named >= 2 &&
      (kept.length === 1 || each.score >= 1.5 * kept[1].score),
  }));
}
