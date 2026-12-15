/**
 * Turns a session's event log into what the transcript shows. Pure data in,
 * pure data out, so it is tested without a browser.
 */

import type { EventRecord } from "../host/types.ts";

export interface ToolResult {
  seq: number;
  text: string;
  isError: boolean;
}

export type Item =
  | { type: "user"; key: string; seq: number; text: string; by: string | null }
  | { type: "text"; key: string; seq: number; text: string }
  | { type: "thinking"; key: string; seq: number; text: string }
  | {
    type: "tool";
    key: string;
    seq: number;
    id: string;
    name: string;
    input: Record<string, unknown>;
    result: ToolResult | null;
    /** Events a sub-agent started by this call has produced. */
    childCount: number;
  }
  | {
    type: "note";
    key: string;
    seq: number;
    tone: "muted" | "error";
    text: string;
  };

/** A message still streaming in. */
export interface DraftBlock {
  type: "text" | "thinking" | "tool";
  text: string;
  name: string;
}

/** The scope of the main thread; a sub-agent's scope is its tool-use id. */
export const MAIN_SCOPE = "";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function blocks(native: unknown): Record<string, unknown>[] {
  if (!isRecord(native) || !isRecord(native.message)) return [];
  const content = native.message.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(isRecord).map((block) =>
    block.type === "text" && typeof block.text === "string"
      ? block.text
      : `[${String(block.type)}]`
  ).join("\n");
}

function duration(ms: unknown): string {
  if (typeof ms !== "number") return "";
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The one line a collapsed tool call shows. */
export function toolSummary(
  name: string,
  input: Record<string, unknown>,
): string {
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = input[key];
      if (typeof value === "string" && value) return value;
    }
    return "";
  };
  let summary: string;
  switch (name) {
    case "Bash":
      summary = pick("command");
      break;
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      summary = pick("file_path", "notebook_path");
      break;
    case "Grep":
    case "Glob":
      summary = [pick("pattern"), pick("path")].filter(Boolean).join(" in ");
      break;
    case "Task":
    case "Agent":
      summary = pick("description", "prompt");
      break;
    case "WebFetch":
      summary = pick("url");
      break;
    case "WebSearch":
      summary = pick("query");
      break;
    default:
      summary =
        pick("description", "command", "file_path", "query", "prompt") ||
        Object.values(input).find((value): value is string =>
          typeof value === "string"
        ) || "";
  }
  const line = summary.split("\n")[0];
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

export function isSubagentTool(name: string): boolean {
  return name === "Task" || name === "Agent";
}

/** One session's log as the page holds it. */
export class Transcript {
  /** Sequence number of the newest event held; 0 when none. */
  lastSeq = 0;
  hasMoreBefore = false;
  #events = new Map<string, EventRecord[]>();
  #results = new Map<string, ToolResult>();
  #drafts = new Map<string, DraftBlock[]>();
  #seen = new Set<number>();
  #itemCache = new Map<string, { signature: string; item: Item }>();
  #itemsByScope = new Map<string, Item[]>();
  #firstSeq = 0;

  /** Sequence number of the oldest complete event held; 0 when none. */
  get firstSeq(): number {
    return this.#firstSeq;
  }

  /**
   * Takes events in. Returns false when a live event skipped ahead of what
   * the page holds, which means the page must ask for the gap.
   */
  add(events: EventRecord[], live = false): boolean {
    for (const event of events) {
      if (live && event.seq > this.lastSeq + 1 && this.lastSeq > 0) {
        return false;
      }
      if (this.#seen.has(event.seq)) continue;
      this.#seen.add(event.seq);
      this.lastSeq = Math.max(this.lastSeq, event.seq);
      const scope = event.parentToolUseId ?? MAIN_SCOPE;
      if (event.kind === "delta") {
        this.#applyDelta(scope, event.native);
        continue;
      }
      if (this.#firstSeq === 0 || event.seq < this.#firstSeq) {
        this.#firstSeq = event.seq;
      }
      if (event.kind === "assistant" || event.kind === "result") {
        // The complete message replaces what was streaming.
        this.#drafts.delete(scope);
      }
      if (event.kind === "tool_result") {
        for (const block of blocks(event.native)) {
          if (
            block.type === "tool_result" &&
            typeof block.tool_use_id === "string"
          ) {
            this.#results.set(block.tool_use_id, {
              seq: event.seq,
              text: resultText(block.content),
              isError: block.is_error === true,
            });
          }
        }
        // A result changes a call in its own scope.
        this.#itemsByScope.delete(scope);
      }
      const list = this.#events.get(scope) ?? [];
      const ordered = list.length === 0 ||
        list[list.length - 1].seq < event.seq;
      list.push(event);
      if (!ordered) list.sort((a, b) => a.seq - b.seq);
      this.#events.set(scope, list);
      this.#itemsByScope.delete(scope);
      // A sub-agent's activity changes the count on its parent's call.
      if (scope !== MAIN_SCOPE) this.#itemsByScope.clear();
    }
    return true;
  }

  #applyDelta(scope: string, native: unknown): void {
    if (!isRecord(native) || !isRecord(native.event)) return;
    const event = native.event;
    if (event.type === "message_start") {
      this.#drafts.delete(scope);
      return;
    }
    const draft = this.#drafts.get(scope) ?? [];
    if (event.type === "content_block_start" && isRecord(event.content_block)) {
      const block = event.content_block;
      draft.push({
        type: block.type === "thinking"
          ? "thinking"
          : block.type === "tool_use"
          ? "tool"
          : "text",
        text: typeof block.text === "string" ? block.text : "",
        name: typeof block.name === "string" ? block.name : "",
      });
    } else if (event.type === "content_block_delta" && isRecord(event.delta)) {
      if (draft.length === 0) {
        draft.push({ type: "text", text: "", name: "" });
      }
      const block = draft[draft.length - 1];
      const delta = event.delta;
      if (typeof delta.text === "string") block.text += delta.text;
      if (typeof delta.thinking === "string") block.text += delta.thinking;
      if (typeof delta.partial_json === "string") {
        block.text += delta.partial_json;
      }
    } else {
      return;
    }
    this.#drafts.set(scope, draft);
  }

  /** What is streaming in a scope right now. */
  draft(scope: string): DraftBlock[] {
    return this.#drafts.get(scope) ?? [];
  }

  childCount(toolUseId: string): number {
    return this.#events.get(toolUseId)?.length ?? 0;
  }

  /**
   * The transcript of a scope. An item that has not changed is the same
   * object as last time, so rendering can skip it.
   */
  items(scope: string): Item[] {
    const cached = this.#itemsByScope.get(scope);
    if (cached) return cached;
    const items: Item[] = [];
    const push = (item: Item, signature = "") => {
      const key = `${scope}/${item.key}`;
      const previous = this.#itemCache.get(key);
      if (previous && previous.signature === signature) {
        items.push(previous.item);
      } else {
        this.#itemCache.set(key, { signature, item });
        items.push(item);
      }
    };
    for (const event of this.#events.get(scope) ?? []) {
      this.#itemsOf(event, scope, push);
    }
    this.#itemsByScope.set(scope, items);
    return items;
  }

  #itemsOf(
    event: EventRecord,
    scope: string,
    push: (item: Item, signature?: string) => void,
  ): void {
    const { seq, native } = event;
    const note = (text: string, tone: "muted" | "error" = "muted") =>
      push({ type: "note", key: `${seq}`, seq, tone, text });
    switch (event.kind) {
      case "helm.prompt": {
        const data = isRecord(native) ? native : {};
        push({
          type: "user",
          key: `${seq}`,
          seq,
          text: typeof data.text === "string" ? data.text : event.text ?? "",
          by: typeof data.issuedBy === "string" ? data.issuedBy : null,
        });
        return;
      }
      case "user": {
        // In a sub-agent's scope this is the task it was given. On the main
        // thread the human's prompts are helm's own events, so anything
        // here is the provider talking (an interruption notice, say).
        const text = blocks(native).filter((block) =>
          block.type === "text" && typeof block.text === "string"
        ).map((block) => block.text as string).join("\n");
        if (!text) return;
        // helm already shows its own line for an interruption it asked for.
        if (text.startsWith("[Request interrupted by user")) return;
        // Likewise for a model it switched. (The reply to a `/model` typed as
        // a prompt is an assistant message, and stays.)
        if (text.startsWith("<local-command-stdout>Set model to")) return;
        if (scope === MAIN_SCOPE) note(text);
        else push({ type: "user", key: `${seq}`, seq, text, by: null });
        return;
      }
      case "assistant": {
        blocks(native).forEach((block, index) => {
          const key = `${seq}.${index}`;
          if (block.type === "text" && typeof block.text === "string") {
            if (block.text.trim()) {
              push({ type: "text", key, seq, text: block.text });
            }
          } else if (
            block.type === "thinking" && typeof block.thinking === "string"
          ) {
            if (block.thinking.trim()) {
              push({ type: "thinking", key, seq, text: block.thinking });
            }
          } else if (
            block.type === "tool_use" && typeof block.id === "string"
          ) {
            const result = this.#results.get(block.id) ?? null;
            const childCount = this.childCount(block.id);
            push({
              type: "tool",
              key,
              seq,
              id: block.id,
              name: typeof block.name === "string" ? block.name : "tool",
              input: isRecord(block.input) ? block.input : {},
              result,
              childCount,
            }, `${result?.seq ?? 0}:${childCount}`);
          }
        });
        return;
      }
      case "result": {
        if (!isRecord(native)) return;
        const took = duration(native.duration_ms);
        if (native.is_error === true || native.subtype !== "success") {
          const said = typeof native.result === "string" && native.result;
          // An interrupted turn ends this way, with nothing more to say.
          if (!said && native.subtype === "error_during_execution") {
            note("Turn stopped");
          } else {
            const text = said ||
              String(native.subtype ?? "error").replaceAll("_", " ");
            note(`Turn ended: ${text}`, "error");
          }
        } else if (scope === MAIN_SCOPE) {
          note(took ? `Done in ${took}` : "Done");
        }
        return;
      }
      case "helm.held_act_resolved": {
        const act = isRecord(native) && isRecord(native.heldAct)
          ? native.heldAct
          : {};
        const who = typeof act.resolvedBy === "string"
          ? ` by ${act.resolvedBy}`
          : "";
        const said = typeof act.note === "string" && act.note
          ? `: “${act.note}”`
          : "";
        const status = String(act.status ?? "resolved");
        const outcome = status === "orphaned"
          ? "was abandoned when helm restarted"
          : status === "cancelled"
          ? "was withdrawn"
          : `${status}${who}${said}`;
        note(`${String(act.toolName ?? "Act")} ${outcome}`);
        return;
      }
      case "helm.resumed":
        note("helm restarted; continuing");
        return;
      case "helm.interrupt":
        note("Interrupted");
        return;
      case "helm.note":
        note(event.text ?? "");
        return;
      case "helm.mode":
        note(event.text ?? "Permission mode changed");
        return;
      case "helm.model":
        note(event.text ?? "Model changed");
        return;
      case "helm.error":
        note(event.text ?? "Error", "error");
        return;
      case "system.compact_boundary":
        note("Earlier conversation was compacted");
        return;
    }
  }
}
