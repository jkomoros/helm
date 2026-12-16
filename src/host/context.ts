/**
 * How full a session's context window is, folded from its event log.
 *
 * No provider is asked: each reports it in events helm already stores.
 * Claude puts the usage of each model call on its assistant message, and the
 * window of each model it used on the turn's `result` (`modelUsage`). Codex
 * sends `thread/tokenUsage/updated` with the last call's usage and the window
 * together, and ACP sends `usage_update` with what is in the context and its
 * size. Only the session's own thread counts: a sub-agent has a context
 * of its own.
 *
 * A compaction shrinks the context. Claude's boundary event may say to what;
 * when it does not, and for Codex's, the figure is unknown until the next
 * call. A move to another account starts a new agent, whose context is
 * unknown until it has made a call.
 */

import { acpUpdate } from "./acp.ts";
import {
  type ContextUsage,
  type EventRecord,
  MOVED_KIND,
  type ProviderId,
} from "./types.ts";

export const CLAUDE_USAGE_KIND = "assistant";
export const CLAUDE_WINDOW_KIND = "result";
export const CLAUDE_COMPACT_KIND = "system.compact_boundary";
export const CODEX_USAGE_KIND = "thread/tokenUsage/updated";
/** The kind a Codex compaction item arrives under. */
export const CODEX_ITEM_KIND = "item/completed";

/** ACP's. Nothing is known of a session it says has used none. */
export const ACP_USAGE_KIND = "acp.usage_update";

export type ContextEvent = Pick<
  EventRecord,
  "ts" | "kind" | "parentToolUseId" | "native"
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

/**
 * The model and the tokens it was given, from a Claude assistant message:
 * input, read from the cache and written to it, which together are what was
 * in the window. Null for a message no model call made.
 */
export function claudeCall(
  native: unknown,
): { model: string; tokens: number } | null {
  if (!isRecord(native) || !isRecord(native.message)) return null;
  const { model, usage } = native.message;
  if (typeof model !== "string" || model === "<synthetic>") return null;
  if (!isRecord(usage)) return null;
  const tokens = count(usage.input_tokens) +
    count(usage.cache_read_input_tokens) +
    count(usage.cache_creation_input_tokens);
  return tokens > 0 ? { model, tokens } : null;
}

/** Whether a Codex `item/completed` is a compaction. */
export function isCodexCompaction(native: unknown): boolean {
  return isRecord(native) && isRecord(native.params) &&
    isRecord(native.params.item) &&
    native.params.item.type === "contextCompaction";
}

/** Whether an event can change what the fold knows. */
export function aboutContext(event: ContextEvent): boolean {
  if (event.kind === MOVED_KIND) return true;
  if (event.parentToolUseId !== null) return false;
  switch (event.kind) {
    case CLAUDE_USAGE_KIND:
    case CLAUDE_WINDOW_KIND:
    case CLAUDE_COMPACT_KIND:
    case CODEX_USAGE_KIND:
    case ACP_USAGE_KIND:
      return true;
    case CODEX_ITEM_KIND:
      return isCodexCompaction(event.native);
    default:
      return false;
  }
}

export class ContextFold {
  #tokens: number | null = null;
  #model: string | null = null;
  /** The window that came with the usage: Codex's and ACP's. */
  #window: number | null = null;
  /** Claude's window for each model, from the newest turn that used it. */
  #windows = new Map<string, number>();
  #compacted = false;
  #updatedAt: string | null = null;

  constructor(readonly provider: ProviderId) {}

  /** Folds one event in; whether what is reported changed. */
  apply(event: ContextEvent): boolean {
    if (!aboutContext(event)) return false;
    const before = JSON.stringify(this.summary());
    if (event.kind === MOVED_KIND) {
      this.#set(event.ts, null, null, null, false);
    } else if (event.kind === CLAUDE_USAGE_KIND) {
      const call = claudeCall(event.native);
      if (call) this.#set(event.ts, call.tokens, call.model, null, false);
    } else if (event.kind === CLAUDE_WINDOW_KIND) {
      this.#learnWindows(event.native);
    } else if (event.kind === CLAUDE_COMPACT_KIND) {
      const metadata = isRecord(event.native) &&
          isRecord(event.native.compact_metadata)
        ? event.native.compact_metadata
        : {};
      const after = typeof metadata.post_tokens === "number" &&
          metadata.post_tokens > 0
        ? metadata.post_tokens
        : null;
      this.#set(event.ts, after, this.#model, this.#window, after === null);
    } else if (event.kind === CODEX_USAGE_KIND) {
      const params = isRecord(event.native) && isRecord(event.native.params)
        ? event.native.params
        : {};
      const usage = isRecord(params.tokenUsage) ? params.tokenUsage : {};
      const last = isRecord(usage.last) ? usage.last : null;
      if (last) {
        const window = typeof usage.modelContextWindow === "number" &&
            usage.modelContextWindow > 0
          ? usage.modelContextWindow
          : null;
        this.#set(event.ts, count(last.totalTokens), null, window, false);
      }
    } else if (event.kind === ACP_USAGE_KIND) {
      const { used, size } = acpUpdate(event.native) ?? {};
      if (count(used) > 0) {
        this.#set(event.ts, count(used), null, count(size) || null, false);
      }
    } else if (event.kind === CODEX_ITEM_KIND) {
      this.#set(event.ts, null, null, this.#window, true);
    }
    return JSON.stringify(this.summary()) !== before;
  }

  #set(
    ts: string,
    tokens: number | null,
    model: string | null,
    window: number | null,
    compacted: boolean,
  ): void {
    this.#tokens = tokens;
    this.#model = model;
    this.#window = window;
    this.#compacted = compacted;
    this.#updatedAt = ts;
  }

  #learnWindows(native: unknown): void {
    if (!isRecord(native) || !isRecord(native.modelUsage)) return;
    for (const [model, usage] of Object.entries(native.modelUsage)) {
      if (isRecord(usage) && typeof usage.contextWindow === "number") {
        if (usage.contextWindow > 0) {
          this.#windows.set(model, usage.contextWindow);
        }
      }
    }
  }

  /** Claude's window for a model, as its turns reported it. */
  #claudeWindow(model: string): number | null {
    const exact = this.#windows.get(model);
    if (exact !== undefined) return exact;
    // A model reported with a suffix, such as a larger window's `[1m]`.
    for (const [name, window] of this.#windows) {
      if (name.startsWith(`${model}[`)) return window;
    }
    return null;
  }

  /** Null until the session's thread has made a call. */
  summary(): ContextUsage | null {
    if (this.#updatedAt === null) return null;
    if (this.#tokens === null && !this.#compacted) return null;
    const window = this.provider === "claude"
      ? this.#model === null ? null : this.#claudeWindow(this.#model)
      : this.#window;
    return {
      tokens: this.#tokens,
      window,
      updatedAt: this.#updatedAt,
    };
  }
}

/** Folds a session's context from the events `contextEvents` returns. */
export function foldContext(
  provider: ProviderId,
  events: ContextEvent[],
): ContextFold {
  const context = new ContextFold(provider);
  for (const event of events) context.apply(event);
  return context;
}
