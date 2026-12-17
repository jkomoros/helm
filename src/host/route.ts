/**
 * The router (README, "Something happened"): the user tells helm a thing
 * that happened (a message from someone, a screenshot, a link) and an agent
 * picks the session that should hear it from a short list, or says none
 * does and proposes a new one. helm only proposes: the user sends, or
 * starts, with a tap. Pure: the prompt, and reading the answer.
 */

/** The cheap model the router runs on. */
export const ROUTE_MODEL = "haiku";
/** How long the router may take before the word match stands in. */
export const ROUTE_TIMEOUT_MS = 90_000;

/** One session the router may choose, as it is told of it. */
export interface RouteCandidate {
  id: string;
  title: string;
  repo: string;
  cwd: string;
  /** Working, idle, archived, … */
  state: string;
  /** Its last activity, ISO. */
  updatedAt: string;
  goal: string | null;
  /** Its newest marked pitch, plan or report, with its label. */
  marked: { label: string; text: string } | null;
  lastWords: string | null;
}

/** A session the router chose, with its reason. */
export interface RoutePick {
  sessionId: string;
  reason: string;
}

/** A new session the router proposes, when none owns the news. */
export interface RouteProposal {
  /** One of the directories it was offered; null if it named none of them. */
  cwd: string | null;
  title: string;
  reason: string;
}

/** What the router (or, without it, the word match) found. */
export interface RouteAnswer {
  /** Best first; empty when none owns it. */
  picks: RoutePick[];
  proposed: RouteProposal | null;
}

export const ROUTE_SYSTEM = [
  "You route news to the right agent session. The user tells you something",
  "that just happened (a message from someone, a screenshot, a link, an",
  "event) and you choose, from the sessions listed, the one whose work it",
  "bears on, so the user can send it there. Prefer a session whose goal or",
  "latest report the news is plainly about; a live one over an archived",
  "one when both fit. If none of them owns it, say so and propose a new",
  "session: one of the directories offered, a short title, and why. Never",
  "force a fit. You have no tools: answer from what you are given.",
  'Answer with JSON only: {"picks":[{"id":"…","reason":"…"}]} with the best',
  "first and at most two more that might also fit, or",
  '{"picks":[],"new":{"directory":"…","title":"…","reason":"…"}}. Each',
  "reason is one short line (under 90 characters) the user will read.",
].join(" ");

const cut = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The router's prompt: the news, the candidates, the directories. */
export function routePrompt(
  news: string,
  files: readonly string[],
  candidates: readonly RouteCandidate[],
  directories: readonly string[],
): string {
  const lines = ["What happened, in the user's words:", "", cut(news, 4000)];
  if (files.length > 0) {
    lines.push(
      "",
      `Attached: ${files.map((name) => cut(name, 80)).join(", ")}`,
    );
  }
  lines.push("", `${candidates.length} sessions it might be for:`, "");
  for (const each of candidates) {
    lines.push(`## ${each.id}: ${cut(each.title, 100)}`);
    lines.push(
      `repo: ${each.repo}; dir: ${each.cwd}; ${each.state}; ` +
        `last active ${each.updatedAt}`,
    );
    if (each.goal) lines.push(`goal: ${cut(each.goal, 300)}`);
    if (each.marked) {
      lines.push(`last ${each.marked.label}: ${cut(each.marked.text, 400)}`);
    }
    if (each.lastWords) {
      lines.push(`its last words: ${cut(each.lastWords, 300)}`);
    }
    lines.push("");
  }
  if (directories.length > 0) {
    lines.push("Directories a new session could start in:");
    for (const dir of directories) lines.push(`- ${dir}`);
  }
  return lines.join("\n");
}

/**
 * The router's answer, read: picks among the candidates only, once each,
 * at most three; a proposal only when it picked none, its directory only
 * if it was offered. Null if it said nothing usable.
 */
export function parseRoute(
  text: string,
  ids: readonly string[],
  directories: readonly string[],
): RouteAnswer | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const known = new Set(ids);
  const picks: RoutePick[] = [];
  const given = Array.isArray(parsed.picks) ? parsed.picks : [];
  for (const entry of given) {
    const id = typeof entry === "string"
      ? entry
      : typeof entry?.id === "string"
      ? entry.id
      : null;
    if (!id || !known.has(id) || picks.some((p) => p.sessionId === id)) {
      continue;
    }
    const reason = typeof entry?.reason === "string"
      ? cut(entry.reason, 140)
      : "";
    picks.push({ sessionId: id, reason });
    if (picks.length === 3) break;
  }
  if (picks.length > 0) return { picks, proposed: null };
  const proposal = parsed.new as Record<string, unknown> | undefined;
  if (!proposal || typeof proposal !== "object") return null;
  const dir = typeof proposal.directory === "string"
    ? proposal.directory.trim().replace(/\/+$/, "")
    : "";
  const offered = directories.find((each) => each.replace(/\/+$/, "") === dir);
  return {
    picks: [],
    proposed: {
      cwd: offered ?? null,
      title: typeof proposal.title === "string" ? cut(proposal.title, 80) : "",
      reason: typeof proposal.reason === "string"
        ? cut(proposal.reason, 140)
        : "",
    },
  };
}
