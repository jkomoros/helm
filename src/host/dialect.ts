/**
 * Whose protocol a logged provider event is in. A session that was moved has
 * events of more than one provider in its log, so the event's own shape says:
 * Claude's messages have a `type`, Codex's notifications a `method`, and ACP's
 * objects neither.
 */

import { isAcp } from "./acp.ts";

export type Dialect = "claude" | "codex" | "acp";

/** Null for an event that is none of them: helm's own, mostly. */
export function dialectOf(native: unknown): Dialect | null {
  if (typeof native !== "object" || native === null) return null;
  const event = native as Record<string, unknown>;
  if (typeof event.method === "string") return "codex";
  if (typeof event.type === "string") return "claude";
  return isAcp(event) ? "acp" : null;
}
