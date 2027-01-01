/**
 * Suggested templates: now and then an agent reads how the human has been
 * starting sessions and proposes templates for what they keep doing by
 * hand. It only proposes: nothing is saved until the human accepts one in
 * the new-session form.
 */

import {
  type TemplateChoices,
  TemplateError,
  templateFields,
} from "./template-tools.ts";
import type {
  SessionTemplate,
  TemplateFields,
  TemplateSuggestion,
} from "./types.ts";

/** New sessions of the human's own it takes for a look of itself. */
export const SUGGEST_AFTER_SESSIONS = 5;
/** And the least time between two looks of itself. */
export const SUGGEST_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** The sessions an agent is shown, newest first. */
export const SUGGEST_LOOKBACK = 40;
/** The most it proposes in one look. */
export const MAX_SUGGESTIONS = 3;
/** How much of each first prompt it is shown. */
export const PROMPT_EXCERPT = 600;
/** The most of the human's own messages it is shown from one session. */
export const MESSAGES_PER_SESSION = 10;
/** How much of each message after the first it is shown. */
export const FOLLOW_UP_EXCERPT = 200;
/** How much of one session's messages it is shown, the first included. */
export const SESSION_BUDGET = 1500;
/**
 * How much of all sessions' messages it is shown: past this, older sessions
 * are left out, so the prompt stays one a small model reads well.
 */
export const TOTAL_BUDGET = 30_000;
/** A small model does: it reads a list and writes a few templates. */
export const SUGGEST_MODEL = "sonnet";
export const SUGGEST_TIMEOUT_MS = 5 * 60 * 1000;

/** One session the human started, as the agent is shown it. */
export interface StartedSession {
  createdAt: string;
  cwd: string;
  /** Its repository's primary checkout; differs from `cwd` in a worktree. */
  repoRoot: string;
  provider: string;
  profile: string;
  model: string | null;
  mode: string;
  sandbox: boolean;
  instructions: string | null;
  /** The saved template it was started from, by name, if any. */
  template: string | null;
  /**
   * What the human typed to it themselves, oldest first: the first prompt,
   * then the follow-ups, each cut short (`excerptMessages`).
   */
  messages: string[];
}

function cut(text: string, most: number): string {
  const trimmed = text.trim();
  return trimmed.length <= most
    ? trimmed
    : `${trimmed.slice(0, Math.max(0, most - 1)).trimEnd()}…`;
}

/**
 * The human's own messages to one session as the agent is shown them: at
 * most MESSAGES_PER_SESSION, the first up to PROMPT_EXCERPT characters and
 * each later one up to FOLLOW_UP_EXCERPT, all within SESSION_BUDGET. Empty
 * ones are left out.
 */
export function excerptMessages(texts: readonly string[]): string[] {
  const out: string[] = [];
  let left = SESSION_BUDGET;
  for (const text of texts) {
    if (out.length >= MESSAGES_PER_SESSION || left <= 0) break;
    if (!text.trim()) continue;
    const most = Math.min(
      out.length === 0 ? PROMPT_EXCERPT : FOLLOW_UP_EXCERPT,
      left,
    );
    const excerpt = cut(text, most);
    out.push(excerpt);
    left -= excerpt.length;
  }
  return out;
}

/**
 * The sessions, newest first, that fit TOTAL_BUDGET characters of
 * messages: the oldest are left out past it, though the newest is always
 * kept.
 */
export function withinBudget<T extends { messages: string[] }>(
  sessions: readonly T[],
): T[] {
  const kept: T[] = [];
  let used = 0;
  for (const session of sessions) {
    const size = session.messages.reduce((sum, each) => sum + each.length, 0);
    if (kept.length > 0 && used + size > TOTAL_BUDGET) break;
    kept.push(session);
    used += size;
  }
  return kept;
}

/**
 * Whether it is time for a look of itself: enough new sessions since the
 * last look (or ever), and long enough since it.
 */
export function suggestDue(
  newSessions: number,
  lastLookAt: string | null,
  now: Date,
): boolean {
  if (newSessions < SUGGEST_AFTER_SESSIONS) return false;
  return lastLookAt === null ||
    now.getTime() - Date.parse(lastLookAt) >= SUGGEST_INTERVAL_MS;
}

export const SUGGEST_SYSTEM = `You look at how one person starts coding-agent \
sessions in helm, a page where they run many such sessions, and propose \
session templates for what they keep setting up by hand.

A template is a saved start for a new session: it fills in the directory, \
the agent (provider), its profile, model and permission mode, the sandbox \
switch, whether it starts in a new git worktree, and instructions added to \
the agent's system prompt. The person then types their own first prompt.

A session started from a saved template names it: that template is in \
use, and a pattern in such sessions may be a change to it rather than a new \
one; say so in the reason.

Propose a template only for a clear pattern: several sessions, preferably \
recent, that share a directory and settings, or that ask for the same kind \
of work (reviews, release notes, a recurring chore) where standing \
instructions would save retyping. Do not propose one that a saved template \
already covers, nor one like a suggestion the person dismissed. Proposing \
nothing is a good answer when nothing repeats.

For each, leave a field null to keep the form's default; set only what the \
pattern shows. Write instructions to the agent that will run, in the second \
person, short and concrete, drawn from what the person kept asking for; \
leave them empty when the pattern is only about settings. Use only values \
listed in the choices.

Each session lists the messages the person typed to it themselves, oldest \
first: the first prompt, then what they told the agent after it started, \
each cut short. Those follow-ups are the best evidence of standing \
instructions: what the person keeps having to tell agents once they are \
running (run the tests, open a draft pull request, keep it short, ask \
before pushing). When the same kind of follow-up recurs across sessions \
that share a directory or kind of work, bake it into that template's \
instructions so it need not be said again, and name it in the reason. A \
follow-up said once, or only about that one task, is not a pattern.

Answer with JSON alone, no prose, in this shape:
{"suggestions": [{"name": "short name", "description": "what it is for, one \
line", "reason": "the pattern seen, one line, naming how many sessions", \
"cwd": null, "provider": null, "profile": null, "model": null, "mode": null, \
"sandbox": null, "worktree": null, "instructions": "", "prompt": ""}]}
At most ${MAX_SUGGESTIONS} suggestions, the strongest first.`;

/** What the agent is asked, with everything it needs to answer. */
export function suggestPrompt(input: {
  sessions: StartedSession[];
  templates: SessionTemplate[];
  /** Suggestions made before, pending or dismissed, so as not to repeat. */
  earlier: TemplateSuggestion[];
  choices: TemplateChoices;
}): string {
  const brief = (fields: TemplateFields) => ({
    name: fields.name,
    description: fields.description,
    cwd: fields.cwd,
    provider: fields.provider,
    mode: fields.mode,
    instructions: fields.instructions.slice(0, 300),
  });
  return [
    "## Choices this helm offers",
    JSON.stringify(input.choices),
    "## Saved templates",
    JSON.stringify(input.templates.map(brief)),
    "## Suggested before",
    JSON.stringify(
      input.earlier.map((each) => ({
        ...brief(each.template),
        status: each.status,
      })),
    ),
    "## Sessions the person started, newest first",
    JSON.stringify(input.sessions),
  ].join("\n\n");
}

/** A proposal read from the agent's answer, checked. */
export interface Proposal {
  template: TemplateFields;
  reason: string;
}

/**
 * The proposals in the agent's answer that are good templates. One that is
 * not (a mode helm lacks, no name) is left out; an answer with no JSON in
 * it has none.
 */
export function parseSuggestions(
  text: string,
  choices: TemplateChoices,
): Proposal[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = (parsed as { suggestions?: unknown })?.suggestions;
  if (!Array.isArray(list)) return [];
  const proposals: Proposal[] = [];
  for (const raw of list.slice(0, MAX_SUGGESTIONS)) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    try {
      proposals.push({
        template: templateFields(entry, choices),
        reason: typeof entry.reason === "string"
          ? entry.reason.trim().slice(0, 300)
          : "",
      });
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
    }
  }
  return proposals;
}
