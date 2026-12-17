/**
 * The resume ranker (docs/limit-stop.md, "An agent ranks a long queue").
 * When a usage limit stops more than a few sessions on one account, an
 * agent reads what each was doing and proposes the order they resume in,
 * with a line of reason each. helm applies it unless the user has put the
 * queue in order by hand. Pure: the prompt, and reading the answer.
 */

/** What an account's resume queue keeps, across a restart. */
export interface ResumeQueueState {
  /** The user's own order: session ids. Empty until they move one. */
  userOrder: string[];
  /** The ranker's order and reasons, once it answered. */
  ranking: Ranking | null;
  /** The ranker this run of the queue started, if one was. */
  ranker: { sessionId: string; at: string } | null;
  /** Sessions the queue let go whose turn has not ended, and when, ms. */
  resumed: Record<string, number>;
  /** When the queue last let one go, ms. */
  lastAt: number | null;
}

export interface Ranking {
  order: string[];
  reasons: Record<string, string>;
  at: string;
}

export function emptyQueueState(): ResumeQueueState {
  return {
    userOrder: [],
    ranking: null,
    ranker: null,
    resumed: {},
    lastAt: null,
  };
}

/** A stored state as read back, its fields checked one by one. */
export function readQueueState(raw: unknown): ResumeQueueState {
  const state = emptyQueueState();
  if (typeof raw !== "object" || raw === null) return state;
  const given = raw as Record<string, unknown>;
  const ids = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [];
  state.userOrder = ids(given.userOrder);
  const ranking = given.ranking as Record<string, unknown> | null | undefined;
  if (ranking && typeof ranking === "object") {
    const reasons: Record<string, string> = {};
    if (typeof ranking.reasons === "object" && ranking.reasons !== null) {
      for (const [id, reason] of Object.entries(ranking.reasons)) {
        if (typeof reason === "string") reasons[id] = reason;
      }
    }
    state.ranking = {
      order: ids(ranking.order),
      reasons,
      at: typeof ranking.at === "string" ? ranking.at : "",
    };
  }
  const ranker = given.ranker as Record<string, unknown> | null | undefined;
  if (
    ranker && typeof ranker.sessionId === "string" &&
    typeof ranker.at === "string"
  ) state.ranker = { sessionId: ranker.sessionId, at: ranker.at };
  if (typeof given.resumed === "object" && given.resumed !== null) {
    for (const [id, at] of Object.entries(given.resumed)) {
      if (typeof at === "number") state.resumed[id] = at;
    }
  }
  if (typeof given.lastAt === "number") state.lastAt = given.lastAt;
  return state;
}

/** One queued session, as the ranker is told of it. */
export interface RankItem {
  id: string;
  title: string;
  repo: string;
  /** Started by the user, or a sub-agent of `parent`. */
  parent: string | null;
  children: string[];
  goal: string | null;
  /** Its newest marked pitch, plan or report, with its label. */
  marked: { label: string; text: string } | null;
  /** The newest thing it said before the limit cut it off. */
  lastWords: string | null;
  /** What the user typed to it lately, oldest first. */
  userSaid: string[];
  stoppedAt: string;
}

export const RANK_SYSTEM = [
  "You rank sessions a usage limit stopped, so that the most important",
  "resume first when the limit resets; they resume a couple at a time.",
  "Weigh: what the user said they care about and asked for lately; work",
  "that unblocks other work (a parent waiting on its sub-agents, a session",
  "others wait on); work close to done; the user's own sessions over",
  "background chores. You have no tools: answer from what you are given.",
  'Answer with JSON only: {"order":[{"id":"…","reason":"…"}]}, every id',
  "given exactly once, most important first, each reason one short line",
  "(under 80 characters) the user will read beside the session.",
].join(" ");

const cut = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The ranker's prompt: the queue, compactly, and the user's preferences. */
export function rankPrompt(
  items: readonly RankItem[],
  preferences: string,
): string {
  const lines = [
    `${items.length} sessions are waiting to resume. Rank them.`,
    "",
  ];
  for (const item of items) {
    lines.push(`## ${item.id}: ${cut(item.title, 100)}`);
    lines.push(`repo: ${item.repo}; stopped ${item.stoppedAt}`);
    lines.push(
      item.parent ? `sub-agent of ${item.parent}` : "started by the user",
    );
    if (item.children.length > 0) {
      lines.push(`its sub-agents in this queue: ${item.children.join(", ")}`);
    }
    if (item.goal) lines.push(`goal: ${cut(item.goal, 300)}`);
    if (item.marked) {
      lines.push(`last ${item.marked.label}: ${cut(item.marked.text, 400)}`);
    }
    for (const said of item.userSaid) {
      lines.push(`the user said: ${cut(said, 240)}`);
    }
    if (item.lastWords) {
      lines.push(`its last words: ${cut(item.lastWords, 300)}`);
    }
    lines.push("");
  }
  if (preferences.trim()) {
    lines.push("The user's standing preferences:", cut(preferences, 2000));
  }
  return lines.join("\n");
}

/**
 * The ranker's answer, read: the ids it ranked that are in the queue, in
 * its order, with their reasons; any it left out follow in the order given.
 * Null if it gave no order at all.
 */
export function parseRanking(
  text: string,
  ids: readonly string[],
): { order: string[]; reasons: Record<string, string> } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const order = (parsed as { order?: unknown })?.order;
  if (!Array.isArray(order)) return null;
  const known = new Set(ids);
  const ranked: string[] = [];
  const reasons: Record<string, string> = {};
  for (const entry of order) {
    const id = typeof entry === "string"
      ? entry
      : typeof entry?.id === "string"
      ? entry.id
      : null;
    if (!id || !known.has(id) || ranked.includes(id)) continue;
    ranked.push(id);
    if (typeof entry?.reason === "string" && entry.reason.trim()) {
      reasons[id] = cut(entry.reason, 120);
    }
  }
  if (ranked.length === 0) return null;
  return {
    order: [...ranked, ...ids.filter((id) => !ranked.includes(id))],
    reasons,
  };
}
