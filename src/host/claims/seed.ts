/**
 * Loads the seed: the claims and questions mined once from earlier
 * transcripts, as `claims.json` and `questions.json`.
 *
 * Nobody has reviewed the seed, and a file is not the human. So:
 *
 * - Only a quote the seed marks as typed by the human is kept as a source.
 * - Every claim is stored held, whatever the seed says of it. A load tells
 *   agents nothing: a claim is told only once the human has affirmed it.
 * - What the seed calls consistent, resting on such a quote, is marked
 *   `integrity: trusted`: the likeliest to be a plain yes, and put before
 *   the human first. Everything else is `unscreened`, like a model's
 *   wording.
 * - A later load never changes a claim that is there, and never adds a quote
 *   under one. A claim it has that helm does not becomes a proposal, like
 *   anything else an agent words.
 */

import { looksOutward, MAX_KIND, MAX_TEXT, parseScope } from "./policy.ts";
import type { ClaimsStore } from "./store.ts";
import type {
  ClaimLoad,
  ClaimStatus,
  QuestionOption,
  QuestionSide,
} from "./types.ts";

/**
 * The seed's mark on a quote the human typed: "typed by" and one name, such
 * as "typed by the user" or the human's first name. Any other origin is not
 * evidence.
 */
const TYPED = /^typed by (?:the user|[\p{L}][\p{L}.'-]{0,40})$/u;

export const SEED_ACTOR = "seed";

const MAX_CLAIMS = 2_000;
const MAX_QUOTES_PER_CLAIM = 40;
const MAX_QUOTE = 4_000;
const MAX_QUESTIONS = 200;
const MAX_QUESTION = 1_000;
const ID = /^[a-z0-9][a-z0-9._-]{0,80}$/i;

export interface SeedResult {
  /** Whether helm had loaded a seed before this. */
  again: boolean;
  claims: number;
  /** Found consistent in the human's typed words: held, the likeliest yes. */
  held: number;
  /** Stored as proposals: on a later load, or with no typed quote. */
  proposed: number;
  sources: number;
  /** Quotes left out because the human did not type them. */
  notTyped: number;
  links: number;
  questions: number;
  /** Claims the seed has that were here already, and so were left alone. */
  untouched: number;
}

type Json = Record<string, unknown>;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function list(value: unknown): Json[] {
  return Array.isArray(value)
    ? value.filter((item): item is Json =>
      typeof item === "object" && item !== null
    )
    : [];
}

function load(value: unknown): ClaimLoad {
  return value === "high" || value === "low" ? value : "medium";
}

function status(value: unknown): ClaimStatus {
  if (value === "consistent") return "standing";
  if (value === "conflicting") return "disputed";
  return value === "superseded" ? "superseded" : "uncertain";
}

export function importSeed(
  store: ClaimsStore,
  claimsJson: unknown,
  questionsJson: unknown,
  options: { maxOpenQuestions?: number } = {},
): SeedResult {
  const again = store.meta("seed-imported") !== undefined;
  const result: SeedResult = {
    again,
    claims: 0,
    held: 0,
    proposed: 0,
    sources: 0,
    notTyped: 0,
    links: 0,
    questions: 0,
    untouched: 0,
  };
  const claims = list((claimsJson as Json | null)?.claims).slice(0, MAX_CLAIMS);
  const questions = questionsJson as Json | null;
  return store.transaction(() => {
    const added = new Set<string>();
    const disputed = new Set<string>();
    const besides = new Map<string, string>();
    for (const seed of claims) {
      const id = text(seed.id);
      const words = text(seed.statement)?.replace(/\s+/g, " ");
      if (!id || !ID.test(id) || !words) continue;
      if (store.has(id)) {
        result.untouched++;
        continue;
      }
      const quotes = list(seed.evidence);
      const typed = quotes.filter((quote) =>
        typeof quote.origin === "string" && TYPED.test(quote.origin) &&
        text(quote.quote)
      );
      result.notTyped += quotes.length - typed.length;
      const flagged = seed.needs_explicit_confirmation === true ||
        looksOutward(words);
      const notes = [text(seed.notes)?.slice(0, 1_000)];
      let claimStatus = again ? "uncertain" : status(seed.status);
      if (words.length > MAX_TEXT) {
        notes.push("Too long to give to agents as it is: reword it.");
      }
      if (typed.length === 0) {
        if (claimStatus === "standing") claimStatus = "uncertain";
        notes.push("No quote under this claim was typed by you.");
      }
      // Status is not stored: it follows from the marks. What the seed found
      // unsettled is `unscreened`; what it found said both ways is marked
      // `beside` the claim it goes against, below.
      const integrity = again || typed.length === 0 ||
          claimStatus === "uncertain"
        ? "unscreened"
        : "trusted";
      if (claimStatus === "disputed") disputed.add(id);
      store.write({
        id,
        text: words.slice(0, MAX_TEXT),
        kind: (text(seed.kind) ?? "").slice(0, MAX_KIND),
        scope: parseScope(text(seed.scope) ?? ""),
        load: load(seed.load),
        integrity,
        author: SEED_ACTOR,
        // A file is not the human: nothing it holds is told to an agent
        // until they have read it and said yes.
        held: true,
        outward: null,
        flagged,
        notes: notes.filter(Boolean).join(" ") || null,
      }, SEED_ACTOR);
      added.add(id);
      result.claims++;
      if (integrity === "unscreened") result.proposed++;
      else result.held++;
      for (const quote of typed.slice(0, MAX_QUOTES_PER_CLAIM)) {
        const wasNew = store.addSource({
          claimId: id,
          quote: (quote.quote as string).slice(0, MAX_QUOTE),
          stance: "for",
          context: null,
          kind: "seed",
          sessionId: null,
          // The transcript it came from, not a helm session.
          messageRef: [text(quote.session), text(quote.message_id)]
            .filter(Boolean).join(":").slice(0, 200) || null,
          repo: text(quote.repo)?.slice(0, 100) ?? null,
          statedAt: text(quote.date)?.slice(0, 40) ?? null,
          attachedBy: SEED_ACTOR,
        });
        if (wasNew) result.sources++;
      }
    }
    // What the seed says about how its claims bear on each other, for the
    // claims this load added: replacement as a field, clashes as links that
    // wait for the human like any other link nobody has confirmed.
    for (const seed of claims) {
      const id = text(seed.id);
      if (!id || !added.has(id)) continue;
      const by = text(seed.superseded_by);
      if (by && by !== id && store.has(by)) {
        // Replaced is replaced, whatever status the seed gave it besides.
        const was = store.claim(id)!;
        store.amend(id, { supersededBy: by }, SEED_ACTOR, "supersede");
        if (was.integrity === "unscreened") result.proposed--;
        else result.held--;
      } else if (seed.status === "superseded") {
        // Replaced by something this load does not have: gone all the same.
        const was = store.claim(id)!;
        store.amend(id, { retracted: true }, SEED_ACTOR, "supersede");
        if (was.integrity === "unscreened") result.proposed--;
        else result.held--;
      }
      const clashes = Array.isArray(seed.conflicts_with)
        ? seed.conflicts_with
        : [];
      for (const other of clashes.slice(0, 8)) {
        if (typeof other !== "string" || other === id || !store.has(other)) {
          continue;
        }
        const link = store.addLink({
          from: id,
          type: "conflictsWith",
          target: other,
          by: SEED_ACTOR,
          state: "proposed",
          why: null,
        });
        if (link) result.links++;
        // Said both ways is said of both: each stands beside the other.
        if (disputed.has(id) && !besides.has(id)) besides.set(id, other);
        if (disputed.has(other) && !besides.has(other)) besides.set(other, id);
      }
    }
    const asked = [...list(questions?.questions), ...list(questions?.rest)]
      .slice(0, MAX_QUESTIONS);
    // A claim the seed found said both ways stands beside the claim it goes
    // against: the one the seed names, or else one it is asked about with.
    for (const seed of asked) {
      const ids = (Array.isArray(seed.claim_ids) ? seed.claim_ids : [])
        .filter((id): id is string => typeof id === "string" && store.has(id));
      for (const id of ids) {
        const other = ids.find((other) => other !== id);
        if (other && disputed.has(id) && !besides.has(id)) {
          besides.set(id, other);
        }
      }
    }
    for (const id of disputed) {
      const beside = besides.get(id);
      const was = store.claim(id)!;
      if (was.supersededBy !== null || was.retracted) continue;
      if (beside) store.amend(id, { beside }, SEED_ACTOR, "dispute");
      else if (was.integrity !== "unscreened") {
        // Nothing says what it goes against, so it is simply not settled.
        store.amend(id, { integrity: "unscreened" }, SEED_ACTOR, "dispute");
        result.held--;
        result.proposed++;
      }
    }
    const room = (options.maxOpenQuestions ?? MAX_QUESTIONS) -
      store.openQuestions();
    asked.forEach((seed, index) => {
      const id = text(seed.id);
      const question = text(seed.question);
      if (!id || !ID.test(id) || !question) return;
      if (result.questions >= room) return;
      const claimIds = (Array.isArray(seed.claim_ids) ? seed.claim_ids : [])
        .filter((id): id is string => typeof id === "string" && store.has(id))
        .slice(0, 6);
      if (claimIds.length === 0) return;
      // An option's words are a label. The seed says nothing of what picking
      // one does, so the human says, claim by claim, when answering.
      const options: QuestionOption[] = list(seed.options).slice(0, 6).flatMap(
        (option, at) => {
          const label = text(option.text);
          return label
            ? [{
              n: typeof option.n === "number" ? option.n : at + 1,
              text: label.slice(0, 400),
            }]
            : [];
        },
      );
      const sides: QuestionSide[] = list(seed.sides).slice(0, 4).map((
        side,
      ) => ({
        label: (text(side.label) ?? "").slice(0, 200),
        quotes: list(side.quotes).slice(0, 12).flatMap((quote) => {
          const words = text(quote.quote);
          // Shown with where it is from. Nothing here becomes a source.
          return words
            ? [{
              quote: words.slice(0, MAX_QUOTE),
              date: text(quote.date) ?? undefined,
              origin: text(quote.origin)?.slice(0, 120) ?? undefined,
            }]
            : [];
        }),
      }));
      const created = store.createQuestion({
        id,
        rank: typeof seed.rank === "number" ? seed.rank : index + 1,
        claimIds,
        question: question.slice(0, MAX_QUESTION),
        options,
        sides,
        load: load(seed.load),
        by: SEED_ACTOR,
      });
      if (created) result.questions++;
    });
    store.setMeta("seed-imported", new Date().toISOString());
    return result;
  });
}

/** Reads the seed's two files from a directory. Undefined when not there. */
export async function readSeed(
  directory: string,
): Promise<{ claims: unknown; questions: unknown } | undefined> {
  try {
    const claims = JSON.parse(
      await Deno.readTextFile(`${directory}/claims.json`),
    );
    let questions: unknown = null;
    try {
      questions = JSON.parse(
        await Deno.readTextFile(`${directory}/questions.json`),
      );
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    return { claims, questions };
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return undefined;
    throw error;
  }
}
