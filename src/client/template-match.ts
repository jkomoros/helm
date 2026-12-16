/**
 * Saved templates that seem to fit the first prompt being typed in the
 * new-session form, so the human is reminded of them while it still helps.
 *
 * A plain word overlap: each word of the prompt a template also has counts,
 * rarer ones among the templates more, a hit on its name or its folder's
 * name more again. It is scaled by the root of the prompt's words, not by
 * the template's, so a long system prompt is not held against it and a long
 * prompt still finds a template it names.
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

/** The words of `text` that carry meaning, lower case, roughly singular. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!raw || STOP.has(raw)) continue;
    if (raw.length < 3 && !SHORT.has(raw)) continue;
    out.push(
      raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss")
        ? raw.slice(0, -1)
        : raw,
    );
  }
  return out;
}

/** The last part of a path, as words. */
function folderWords(cwd: string | null): string[] {
  return cwd ? words(cwd.split(/[\\/]/).filter(Boolean).pop() ?? "") : [];
}

/**
 * The templates that fit `prompt`, best first. `cwd` is the form's folder:
 * a template for it ranks a little higher, once there is a prompt at all.
 */
export function matchTemplates(
  prompt: string,
  templates: SessionTemplate[],
  cwd: string | null = null,
): SessionTemplate[] {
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
    for (const word of asked) {
      if (!doc.all.has(word)) continue;
      const weight = Math.log(1 + n / df.get(word)!);
      hits++;
      if (doc.strong.has(word)) strong = true;
      score += doc.strong.has(word) ? 2 * weight : weight;
    }
    // One stray word in common is no fit.
    if (hits < 2 && !strong) return { template: doc.template, score: 0 };
    score /= Math.sqrt(asked.size);
    if (score > 0 && cwd && doc.template.cwd === cwd) score *= 1.5;
    return { template: doc.template, score };
  });
  return scored
    .filter((each) => each.score >= THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES)
    .map((each) => each.template);
}
