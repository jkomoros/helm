/**
 * The small normalized view of a provider event: enough to index, summarize
 * and route it without parsing the native JSON again. The native event stays
 * the record; this view is derived and may be recomputed.
 */

import type { EventRecord } from "./types.ts";

export type NormalizedView = Pick<
  EventRecord,
  "kind" | "role" | "text" | "toolName" | "toolUseId" | "parentToolUseId"
>;

/** The kind of a streamed fragment of a message still being written. */
export const DELTA_KIND = "delta";

/**
 * Kinds that end a run of deltas: the complete message the deltas were
 * building, or the end of the turn.
 */
export const DELTA_SUPERSEDING_KINDS = ["assistant", "result"] as const;

const PREVIEW_LENGTH = 400;

function preview(text: string): string {
  return text.length > PREVIEW_LENGTH
    ? `${text.slice(0, PREVIEW_LENGTH)}…`
    : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contentBlocks(message: unknown): Record<string, unknown>[] {
  if (!isRecord(message)) return [];
  const content = message.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

function blocksText(blocks: Record<string, unknown>[]): string | null {
  const text = blocks
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
  return text ? preview(text) : null;
}

/** Normalizes one Claude Agent SDK message. Unknown shapes keep their type. */
export function normalizeClaudeEvent(event: unknown): NormalizedView {
  const view: NormalizedView = {
    kind: "unknown",
    role: "unknown",
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
  };
  if (!isRecord(event)) return view;
  const type = typeof event.type === "string" ? event.type : "unknown";
  if (typeof event.parent_tool_use_id === "string") {
    view.parentToolUseId = event.parent_tool_use_id;
  }
  switch (type) {
    case "stream_event":
      view.kind = DELTA_KIND;
      view.role = "assistant";
      return view;
    case "assistant": {
      const blocks = contentBlocks(event.message);
      const toolUse = blocks.find((block) => block.type === "tool_use");
      view.kind = "assistant";
      view.role = "assistant";
      view.text = blocksText(blocks);
      if (toolUse) {
        view.toolName = typeof toolUse.name === "string" ? toolUse.name : null;
        view.toolUseId = typeof toolUse.id === "string" ? toolUse.id : null;
      }
      return view;
    }
    case "user": {
      const blocks = contentBlocks(event.message);
      const toolResult = blocks.find((block) => block.type === "tool_result");
      if (toolResult) {
        view.kind = "tool_result";
        view.role = "tool";
        view.toolUseId = typeof toolResult.tool_use_id === "string"
          ? toolResult.tool_use_id
          : null;
        const content = toolResult.content;
        view.text = typeof content === "string"
          ? preview(content)
          : blocksText(contentBlocks({ content }));
        return view;
      }
      view.kind = "user";
      view.role = "user";
      view.text = blocksText(blocks);
      return view;
    }
    case "result":
      view.kind = "result";
      view.role = "system";
      view.text = typeof event.result === "string"
        ? preview(event.result)
        : typeof event.subtype === "string"
        ? event.subtype
        : null;
      return view;
    case "system":
      view.kind = typeof event.subtype === "string"
        ? `system.${event.subtype}`
        : "system";
      view.role = "system";
      return view;
    case "rate_limit_event":
      view.kind = "rate_limit";
      view.role = "system";
      return view;
    default:
      view.kind = type;
      view.role = "system";
      return view;
  }
}
