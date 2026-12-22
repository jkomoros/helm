/**
 * The small normalized view of a provider event: enough to index, summarize
 * and route it without parsing the native JSON again. The native event stays
 * the record; this view is derived and may be recomputed.
 */

import {
  acpAct,
  acpKind,
  acpOutcome,
  acpSpeech,
  acpTurnEnd,
  acpUpdate,
} from "./acp.ts";
import { AUTO_REVIEW_DONE, autoReviewLine } from "../shared/auto-review.ts";
import type { EventRecord, ProviderId } from "./types.ts";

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

/** Codex notifications that stream part of an item still being written. */
const CODEX_DELTAS = new Set([
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/plan/delta",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
]);

/** Codex items that are the agent talking or thinking, not acting. */
const CODEX_SPEECH = new Set(["agentMessage", "reasoning", "plan"]);

/** Codex items that are neither speech nor an act. */
const CODEX_QUIET = new Set([
  "userMessage",
  "hookPrompt",
  "contextCompaction",
  "enteredReviewMode",
  "exitedReviewMode",
]);

/** What the page calls an act a Codex item stands for. */
export function codexToolName(item: Record<string, unknown>): string {
  switch (item.type) {
    case "commandExecution":
      return "Shell";
    case "fileChange":
      return "Edit";
    case "mcpToolCall":
      return `${String(item.server ?? "mcp")}.${String(item.tool ?? "tool")}`;
    case "dynamicToolCall":
    case "collabAgentToolCall":
      return String(item.tool ?? item.type);
    case "webSearch":
      return "WebSearch";
    case "imageView":
      return "ViewImage";
    default:
      return String(item.type ?? "tool");
  }
}

/**
 * Normalizes one Codex app-server notification, `{ method, params }`.
 * Kinds that mean the same as Claude's share their names, so the host's turn
 * tracking and the log's delta clean-up work for both: `delta`, `assistant`
 * (a finished message or reasoning), `tool_use` and `tool_result` (an act
 * starting and finishing), `result` (the turn's end), `user`, `rate_limit`.
 * Anything else keeps its method as its kind.
 */
export function normalizeCodexEvent(event: unknown): NormalizedView {
  const view: NormalizedView = {
    kind: "unknown",
    role: "unknown",
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
  };
  if (!isRecord(event) || typeof event.method !== "string") return view;
  const method = event.method;
  const params = isRecord(event.params) ? event.params : {};
  view.kind = method;
  view.role = "system";
  if (CODEX_DELTAS.has(method)) {
    view.kind = DELTA_KIND;
    view.role = "assistant";
    view.toolUseId = typeof params.itemId === "string" ? params.itemId : null;
    return view;
  }
  if (method === "item/started" || method === "item/completed") {
    const item = isRecord(params.item) ? params.item : {};
    const type = String(item.type ?? "");
    const id = typeof item.id === "string" ? item.id : null;
    if (type === "userMessage") {
      if (method === "item/started") return view;
      view.kind = "user";
      view.role = "user";
      const content = Array.isArray(item.content) ? item.content : [];
      const text = content.filter(isRecord)
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text as string).join("\n");
      view.text = text ? preview(text) : null;
      return view;
    }
    if (CODEX_QUIET.has(type)) return view;
    if (CODEX_SPEECH.has(type)) {
      if (method === "item/started") return view;
      view.kind = "assistant";
      view.role = "assistant";
      const text = typeof item.text === "string"
        ? item.text
        : Array.isArray(item.summary)
        ? item.summary.join("\n")
        : "";
      view.text = text ? preview(text) : null;
      return view;
    }
    view.kind = method === "item/started" ? "tool_use" : "tool_result";
    view.role = method === "item/started" ? "assistant" : "tool";
    view.toolName = codexToolName(item);
    view.toolUseId = id;
    if (method === "item/started" && typeof item.command === "string") {
      view.text = preview(item.command);
    }
    if (
      method === "item/completed" && typeof item.aggregatedOutput === "string"
    ) {
      view.text = preview(item.aggregatedOutput);
    }
    return view;
  }
  switch (method) {
    case "turn/completed": {
      const turn = isRecord(params.turn) ? params.turn : {};
      const error = isRecord(turn.error) ? turn.error : null;
      view.kind = "result";
      view.text = typeof error?.message === "string"
        ? preview(error.message)
        : typeof turn.status === "string"
        ? turn.status
        : null;
      return view;
    }
    case "error": {
      const error = isRecord(params.error) ? params.error : {};
      view.kind = "error";
      view.text = typeof error.message === "string"
        ? preview(error.message)
        : null;
      return view;
    }
    case "account/rateLimits/updated":
      view.kind = "rate_limit";
      return view;
    case AUTO_REVIEW_DONE:
      view.text = autoReviewLine(params)?.text ?? null;
      return view;
    case "guardianWarning":
      view.text = typeof params.message === "string"
        ? preview(params.message)
        : null;
      return view;
    default:
      return view;
  }
}

/**
 * Normalizes one ACP event (`acp.ts`), under the kinds the others' use. A
 * tool call's progress, and what has no shared meaning, is `acp.<update>`.
 */
export function normalizeAcpEvent(event: unknown): NormalizedView {
  const view: NormalizedView = {
    kind: "unknown",
    role: "system",
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
  };
  if (!isRecord(event)) return view;
  const end = acpTurnEnd(event);
  if (end) {
    view.kind = "result";
    view.text = preview(end.error ?? end.stopReason ?? "");
    return view;
  }
  view.kind = acpKind(event);
  const speech = acpSpeech(event);
  if (speech) {
    view.kind = speech.partial ? DELTA_KIND : "assistant";
    view.role = "assistant";
    if (!speech.partial && speech.type === "text") {
      view.text = preview(speech.text);
    }
    return view;
  }
  const update = acpUpdate(event);
  if (update?.sessionUpdate === "tool_call") {
    const act = acpAct(update);
    view.kind = "tool_use";
    view.role = "assistant";
    view.toolName = act?.name ?? null;
    view.toolUseId = act?.id ?? null;
    view.text = typeof update.title === "string" ? preview(update.title) : null;
    return view;
  }
  const outcome = acpOutcome(event);
  if (outcome) {
    view.kind = "tool_result";
    view.role = "tool";
    view.toolName = acpAct(update!)?.name ?? null;
    view.toolUseId = outcome.id;
    view.text = preview(outcome.text);
  }
  return view;
}

const NORMALIZERS: Record<ProviderId, (event: unknown) => NormalizedView> = {
  claude: normalizeClaudeEvent,
  codex: normalizeCodexEvent,
  antigravity: normalizeAcpEvent,
};

/** Normalizes one event of the given provider. */
export function normalizeEvent(
  provider: ProviderId,
  event: unknown,
): NormalizedView {
  return NORMALIZERS[provider](event);
}
