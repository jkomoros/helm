/**
 * Whose protocol a logged provider event is in. A session that was moved has
 * events of more than one provider in its log, so the event's own shape says:
 * Claude's messages have a `type`, Codex's notifications a `method`, and ACP's
 * objects neither.
 */

import { acpSpeech, acpTurnEnd, acpUpdate, isAcp } from "./acp.ts";

export type Dialect = "claude" | "codex" | "acp";

/** Null for an event that is none of them: helm's own, mostly. */
export function dialectOf(native: unknown): Dialect | null {
  if (typeof native !== "object" || native === null) return null;
  const event = native as Record<string, unknown>;
  if (typeof event.method === "string") return "codex";
  if (typeof event.type === "string") return "claude";
  return isAcp(event) ? "acp" : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a turn-ending event says the turn ran to its end: Claude's
 * `success`, Codex's `completed`, ACP's `end_turn`. Anything else (an
 * error, a cut-off, a refusal, a cancel) did not.
 */
export function turnSucceeded(native: unknown): boolean {
  if (!isRecord(native)) return false;
  switch (dialectOf(native)) {
    case "claude":
      return native.type === "result" && native.subtype === "success";
    case "codex": {
      const params = isRecord(native.params) ? native.params : {};
      const turn = isRecord(params.turn) ? params.turn : {};
      return native.method === "turn/completed" &&
        turn.status === "completed" && !isRecord(turn.error);
    }
    case "acp":
      return acpTurnEnd(native)?.stopReason === "end_turn";
    default:
      return false;
  }
}

/**
 * The whole text of a message the agent said to whoever it answers, not a
 * thought, a plan or a fragment still being written. Claude's turn result
 * carries its final text too. Null for any other event.
 */
export function spokenText(native: unknown): string | null {
  if (!isRecord(native)) return null;
  switch (dialectOf(native)) {
    case "claude": {
      if (native.type === "result") {
        return typeof native.result === "string" && native.result
          ? native.result
          : null;
      }
      if (native.type !== "assistant" || !isRecord(native.message)) {
        return null;
      }
      const content = native.message.content;
      const text = Array.isArray(content)
        ? content.filter((block) => isRecord(block) && block.type === "text")
          .map((block) => String(block.text ?? "")).join("\n")
        : "";
      return text || null;
    }
    case "codex": {
      const params = isRecord(native.params) ? native.params : {};
      const item = isRecord(params.item) ? params.item : {};
      return native.method === "item/completed" &&
          item.type === "agentMessage" && typeof item.text === "string" &&
          item.text
        ? item.text
        : null;
    }
    case "acp": {
      // Text only, as Claude's blocks are read: an image is not an answer.
      const speech = acpSpeech(native);
      const content = acpUpdate(native)?.content;
      return speech && speech.type === "text" && !speech.partial &&
          isRecord(content) && content.type === "text" && speech.text
        ? speech.text
        : null;
    }
    default:
      return null;
  }
}
