/** Which model a session is on, as the page names it. */

import type {
  ContextUsage,
  ModelDescription,
  SessionRecord,
} from "../host/types.ts";

/**
 * The offered model a session is on, if it is listed. The provider reports a
 * full model id; a choice made in helm may be the shorter name it lists that
 * model under.
 */
export function offeredModel(
  session: Pick<SessionRecord, "model">,
  models: ModelDescription[],
): ModelDescription | undefined {
  return models.find((model) => model.id === session.model) ??
    models.find((model) => model.resolved === session.model);
}

/** The full model id a session is on, as the provider reports it. */
export function fullModelId(
  session: Pick<SessionRecord, "model">,
  models: ModelDescription[],
): string | null {
  return offeredModel(session, models)?.resolved ?? session.model ?? null;
}

/**
 * The service and full model id in one name, such as `claude-opus-5-5`. Only
 * the service until the model is known. An Antigravity session on a Gemini
 * model is just `gemini`: its ids are long, and the family says what matters.
 */
export function serviceAndModel(
  session: Pick<SessionRecord, "model" | "provider">,
  models: ModelDescription[],
): string {
  const id = fullModelId(session, models);
  if (session.provider === "antigravity" && (!id || /^gemini\b/i.test(id))) {
    return "gemini";
  }
  if (!id) return session.provider;
  return id.startsWith(`${session.provider}-`)
    ? id
    : `${session.provider} ${id}`;
}

/** From here a context's fill is a warning. */
export const CONTEXT_WARN = 80;
/** From here it is nearly full. */
export const CONTEXT_FULL = 95;

/** How the page shows a session's context use. */
export interface ContextGauge {
  /** Whole percent of the window used, when both figures are known. */
  percent: number | null;
  level: "ok" | "warn" | "full";
  /** The words beside the bar. */
  label: string;
  /** The hover title, with the exact figures. */
  title: string;
}

function tokens(count: number): string {
  return count.toLocaleString("en-US");
}

/** A short count, such as `81k` or `1.2M`. */
function shortTokens(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  return count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
}

/** The gauge for a session's context use; null when nothing is known. */
export function contextGauge(
  context: ContextUsage | null,
): ContextGauge | null {
  if (!context) return null;
  const { tokens: used, window } = context;
  if (used === null) {
    return {
      percent: null,
      level: "ok",
      label: "context compacted",
      title: window === null
        ? "Compacted. How much it left is known after the agent's next call."
        : `Compacted. How much of the ${
          tokens(window)
        }-token window it left is known after the agent's next call.`,
    };
  }
  if (window === null) {
    return {
      percent: null,
      level: "ok",
      label: `${shortTokens(used)} context`,
      title: `${
        tokens(used)
      } tokens in context. The window's size is known when the turn ends.`,
    };
  }
  const percent = Math.min(100, Math.round((used / window) * 100));
  return {
    percent,
    level: percent >= CONTEXT_FULL
      ? "full"
      : percent >= CONTEXT_WARN
      ? "warn"
      : "ok",
    label: `${percent}% context`,
    title: `${tokens(used)} of ${tokens(window)} tokens in context`,
  };
}

/**
 * How much of the window is left, in words, for the details rail. Null
 * unless both the use and the window are known.
 */
export function contextRemaining(context: ContextUsage | null): string | null {
  if (context?.tokens == null || context.window === null) return null;
  const left = Math.max(0, context.window - context.tokens);
  return `${shortTokens(left)} of ${shortTokens(context.window)} tokens left`;
}

/**
 * The reason a session gives for asking to be archived, when the page
 * offers the user the choice: the request is the user's to answer, and the
 * session is not archived and not at work. Null otherwise. While its parent
 * decides, or its turn runs on, nothing is offered.
 */
export function archiveAsk(
  session: ArchiveAskable,
  now = Date.now(),
): string | null {
  const request = session.archiveRequest ??
    (questionSettled(session, now)
      ? { reason: QUESTION_SETTLED_REASON, to: "user" }
      : null);
  if (!request || request.to !== "user" || session.archived) return null;
  return session.status === "idle" || session.status === "error"
    ? request.reason
    : null;
}

type ArchiveAskable =
  & Pick<SessionRecord, "archived" | "archiveRequest" | "status">
  & Partial<
    Pick<SessionRecord, "kind" | "unread" | "asks" | "parentId" | "updatedAt">
  >;

/** How long a read answer sits before helm offers to archive its session. */
export const QUESTION_SETTLE_MS = 24 * 60 * 60_000;

export const QUESTION_SETTLED_REASON =
  "You read the answer a day ago, and nothing has happened since.";

/**
 * Whether a question session (`kinds.ts`) has settled: a top-level one, not
 * at work, whose answer the user has read, idle for a day. Then the user is
 * offered to archive it, as its agent never asks on its own.
 */
export function questionSettled(
  session: ArchiveAskable,
  now = Date.now(),
): boolean {
  return session.kind === "question" && !session.archived &&
    !session.parentId && session.status === "idle" && !session.unread &&
    !session.asks && session.updatedAt !== undefined &&
    now - Date.parse(session.updatedAt) >= QUESTION_SETTLE_MS;
}

/**
 * Whether a question session has an answer the user has not opened: its
 * row is listed under Answers, above the fold, until they do.
 */
export function answerUnread(
  session: Pick<SessionRecord, "kind" | "unread" | "archived" | "status">,
): boolean {
  return session.kind === "question" && session.unread && !session.archived &&
    session.status !== "working";
}

/**
 * Whether any other session holds an answer the user asked to be told of
 * (`phase.answer.flagged`, "Tell me when answered") and has not acknowledged:
 * one quiet "answer ready" line in Needs you ("2 answers ready" for more)
 * until they do, Got it on each card or Got all. An unflagged answer stays
 * on the overview alone.
 */
export function answerPending(
  session: Pick<SessionRecord, "kind" | "archived" | "status" | "phase">,
): boolean {
  return session.kind !== "question" && !session.archived &&
    session.status !== "working" && session.phase?.answer?.flagged === true;
}

/**
 * Where the page goes when the session open in it is archived, Gmail's way:
 * the next session below it in the sidebar's visible order, else the one
 * above, else none (the empty view). `order` is the sidebar's rows top to
 * bottom, as shown: folded children and the hidden archive are not in it.
 * A session not in the order (under a folded row) has no neighbours: none.
 */
export function nextAfterArchive(
  order: readonly string[],
  archivedId: string,
): string | null {
  const at = order.indexOf(archivedId);
  if (at === -1) return null;
  return order.slice(at + 1).find((id) => id !== archivedId) ??
    order.slice(0, at).findLast((id) => id !== archivedId) ?? null;
}

/**
 * Why helm held a session's request to be archived, when it did: its pull
 * requests' CI on main is not green (`archiveRequest.refused`), or a
 * message it drafted for the user to send (`ask_user_to_send`) has not been
 * marked Sent. The user may archive it anyway. Undefined when nothing holds
 * it.
 */
export function archiveHeld(
  session: Pick<SessionRecord, "archiveRequest" | "asks" | "awaits">,
): string | undefined {
  const refused = session.archiveRequest?.refused;
  if (refused) {
    return `helm held it, by your rule that its pull requests land green ` +
      `on main first: ${refused}.`;
  }
  const draft = session.asks && session.awaits?.kind === "action"
    ? session.awaits.send
    : undefined;
  if (draft) {
    return `helm held it: its message to ${draft.to} on ${draft.via} ` +
      `waits for you to send. Mark it Sent, and the request stands.`;
  }
  return undefined;
}

/** Rows a draft to send shows folded; a longer one opens on "More". */
export const DRAFT_FOLDED_ROWS = 8;

/**
 * How many rows the textarea of a draft to send takes to show it whole,
 * roughly: each line, wrapped at about 72 characters, and at least three.
 */
export function draftRows(text: string): number {
  const rows = text.split("\n").reduce(
    (sum, line) => sum + Math.max(1, Math.ceil(line.length / 72)),
    0,
  );
  return Math.max(3, rows);
}

/**
 * The title a draft gives itself on its first line (`**Title:** …` or
 * `Title: …`), and the body after it. Null when it gives none.
 */
export function draftTitle(
  text: string,
): { title: string; body: string } | null {
  const lines = text.replace(/^\s*\n/, "").split("\n");
  const match = /^\s*(?:\*\*|__)?title:?(?:\*\*|__)?:?\s*(.+?)\s*$/i.exec(
    lines[0] ?? "",
  );
  const title = match?.[1].replace(/^(?:\*\*|__)|(?:\*\*|__)$/g, "").trim();
  if (!title) return null;
  return { title, body: lines.slice(1).join("\n").trim() };
}

/** A body this long or longer is cut, to keep the link under GitHub's. */
export const PREFILL_BODY_LIMIT = 6000;

/**
 * Where Open goes for a draft: a GitHub "new issue" link, when the draft
 * gives itself a title, with the title and body filled in, so the user
 * need not paste them. Any other link, as it is.
 */
export function prefilledLink(link: string, text: string): string {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return link;
  }
  if (
    url.hostname !== "github.com" ||
    !/^\/[^/]+\/[^/]+\/issues\/new\/?$/.test(url.pathname)
  ) {
    return link;
  }
  const parts = draftTitle(text);
  if (!parts) return link;
  let body = parts.body;
  if (body.length > PREFILL_BODY_LIMIT) {
    body = `${
      body.slice(0, PREFILL_BODY_LIMIT).trimEnd()
    }\n\n…(cut: paste the rest from helm)`;
  }
  url.searchParams.set("title", parts.title.slice(0, 250));
  if (body) url.searchParams.set("body", body);
  return url.toString();
}
