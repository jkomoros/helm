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
  session: Pick<SessionRecord, "archived" | "archiveRequest" | "status">,
): string | null {
  const request = session.archiveRequest;
  if (!request || request.to !== "user" || session.archived) return null;
  return session.status === "idle" || session.status === "error"
    ? request.reason
    : null;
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
