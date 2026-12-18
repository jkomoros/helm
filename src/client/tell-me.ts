/**
 * "Tell me when answered": whether the composer's bell starts ticked for
 * what the user is typing, and how that guess learns from them.
 *
 * Why: an answer is listed in Needs you only when the user flagged their
 * message (`docs/overview.md` item 7), since most messages are nudges and a
 * line for each buried the real items. Ticking a bell on every real
 * question is a chore, so the page guesses, and the user corrects it.
 *
 * The loop is lo-fi rules that learn from surprises: a message falls in one
 * readable bucket (an explicit "let me know", a nudge, a question, anything
 * else), each bucket starts from a prior, and every send the user made with
 * the bell in view adds a decayed count of what they chose. The user's own
 * toggle always wins. A send whose choice differs from the guess is a
 * surprise, counted too, so how often the guess is wrong can be read off;
 * the prompt's event keeps `guessed` beside `flagged`, so the log holds
 * every labelled example should better rules be distilled from it later.
 *
 * The counts live in the browser (localStorage): cheap, and enough while
 * one machine does most of the typing.
 */

export type Bucket = "ask" | "nudge" | "question" | "other";

/** How strongly each bucket leans to "tell me", before any choice. */
const PRIOR: Record<Bucket, number> = {
  ask: 0.9,
  nudge: 0.05,
  question: 0.6,
  other: 0.15,
};

/** How many sends the prior weighs as. */
const PRIOR_WEIGHT = 2;

/** A choice counts half as much after this long. */
const HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;

const ASK =
  /\b(let me know|tell me|report back|get back to me|ping me|notify me|when (?:it'?s|you'?re|that'?s) (?:done|ready|finished|in))\b/i;
/** Words that only say go on: a message of nothing else is a nudge. */
const NUDGE_WORDS = new Set(
  ("ok okay k go ahead for it continue carry on keep going proceed yes yep " +
    "yeah y no nope sure thanks thank you ty lgtm ship do sounds good great " +
    "nice cool perfect done approved land merge please now").split(" "),
);
const QUESTION_START =
  /^(?:why|what|how|where|when|which|who|whose|is|are|was|were|can|could|should|would|do|does|did|will|have|has)\b/i;

/** The one bucket a message falls in: the first rule it matches. */
export function bucketOf(text: string): Bucket {
  const words = text.trim();
  if (!words) return "other";
  if (ASK.test(words)) return "ask";
  const plain = words.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/)
    .filter(Boolean);
  if (
    !words.includes("?") && plain.length > 0 && plain.length <= 6 &&
    plain.every((word) => NUDGE_WORDS.has(word))
  ) return "nudge";
  if (words.includes("?") || QUESTION_START.test(words)) return "question";
  return "other";
}

interface Count {
  /** Decayed sends in the bucket that the user flagged. */
  yes: number;
  /** Decayed sends in the bucket. */
  all: number;
  /** When the counts were last decayed (ms). */
  at: number;
}

export interface TellMeModel {
  buckets: Partial<Record<Bucket, Count>>;
  /** Decayed sends whose choice differed from the guess, and all of them. */
  surprises: Count;
}

export function emptyModel(): TellMeModel {
  return { buckets: {}, surprises: { yes: 0, all: 0, at: 0 } };
}

function decayed(count: Count | undefined, now: number): Count {
  if (!count) return { yes: 0, all: 0, at: now };
  const keep = Math.pow(0.5, Math.max(0, now - count.at) / HALF_LIFE_MS);
  return { yes: count.yes * keep, all: count.all * keep, at: now };
}

/** Whether the bell starts ticked for `text`. */
export function guess(
  text: string,
  model: TellMeModel,
  now = Date.now(),
): boolean {
  const bucket = bucketOf(text);
  const count = decayed(model.buckets[bucket], now);
  const rate = (count.yes + PRIOR[bucket] * PRIOR_WEIGHT) /
    (count.all + PRIOR_WEIGHT);
  return rate >= 0.5;
}

/** The model after the user sent `text` with the bell `flagged`. */
export function learn(
  model: TellMeModel,
  text: string,
  flagged: boolean,
  guessed: boolean,
  now = Date.now(),
): TellMeModel {
  const bucket = bucketOf(text);
  const count = decayed(model.buckets[bucket], now);
  const surprises = decayed(model.surprises, now);
  return {
    buckets: {
      ...model.buckets,
      [bucket]: {
        yes: count.yes + (flagged ? 1 : 0),
        all: count.all + 1,
        at: now,
      },
    },
    surprises: {
      yes: surprises.yes + (flagged !== guessed ? 1 : 0),
      all: surprises.all + 1,
      at: now,
    },
  };
}

/** How often the guess was wrong lately, 0..1; null before any sends. */
export function surpriseRate(model: TellMeModel): number | null {
  return model.surprises.all >= 1
    ? model.surprises.yes / model.surprises.all
    : null;
}

const KEY = "helm.tellMe";

export function loadModel(storage: Storage | undefined): TellMeModel {
  try {
    const raw = storage?.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (
      parsed && typeof parsed === "object" && parsed.buckets &&
      parsed.surprises
    ) return parsed as TellMeModel;
  } catch {
    // A broken entry starts over from the priors.
  }
  return emptyModel();
}

export function saveModel(
  storage: Storage | undefined,
  model: TellMeModel,
): void {
  try {
    storage?.setItem(KEY, JSON.stringify(model));
  } catch {
    // Full or blocked storage: the guess just learns nothing this time.
  }
}
