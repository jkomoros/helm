/**
 * Turns a session's event log into what the transcript shows. Pure data in,
 * pure data out, so it is tested without a browser.
 */

import { type HeldProposal, parseProposal } from "../host/proposal.ts";
import { AUTO_REVIEW_DONE, autoReviewLine } from "./auto-review.ts";
import { parkedUntilLabel } from "./park-time.ts";
import {
  acpAct,
  acpOutcome,
  acpSpeech,
  acpTurnEnd,
  acpUpdate,
} from "../host/acp.ts";
import {
  type EventRecord,
  PROMOTED_KIND,
  SUBAGENT_PROMOTED_KIND,
  TO_SUBAGENT_KIND,
} from "../host/types.ts";

export interface ToolResult {
  seq: number;
  text: string;
  isError: boolean;
}

/** A file attached to a message, as its prompt event names it. */
export interface SentFile {
  name: string;
  ref: string;
}

/** The files a prompt event says were attached, if any. */
export function sentFiles(data: Record<string, unknown>): SentFile[] {
  if (!Array.isArray(data.attachments)) return [];
  return data.attachments.filter((file): file is SentFile =>
    isRecord(file) && typeof file.name === "string" &&
    typeof file.ref === "string"
  );
}

export type Item =
  | {
    type: "user";
    key: string;
    seq: number;
    text: string;
    by: string | null;
    /** Files the human attached, which the page asks helm for by `ref`. */
    files?: SentFile[];
    /**
     * The passages the human pointed at, quote apart from what they wrote,
     * with who said each as helm recorded it.
     */
    comments?: {
      quote: string;
      text: string;
      by?: string;
      at?: string;
      /** The message it was selected in, when helm placed it. */
      seq?: number;
    }[];
  }
  | {
    /** What another session sent this one over the bus, or was sent by it. */
    type: "bus";
    key: string;
    seq: number;
    direction: "in" | "out";
    message: "spawn" | "message" | "report";
    /** The session at the other end, and its title when this was sent. */
    peer: string;
    peerTitle: string;
    text: string;
    /** The bus message's id, which a `bus-vet` item names. */
    messageId: string;
    /** For a message in: how it reached the agent. */
    delivery: string | null;
    /**
     * A message in that helm held for the user's yes and has not given the
     * agent: still waiting, or discarded. The agent never read it.
     */
    withheld: boolean;
    /**
     * Words of the user that helm itself copied into the message, apart
     * from what the agent wrote.
     */
    relay: {
      text: string;
      /** The lines (from 1) the sender pointed to, if any. */
      chosen: { from: number; to: number } | null;
      saidBy: string;
      saidAt: string;
      saidTo: string;
      saidToTitle: string;
      /** The sessions that passed them on, in order. */
      via: string[];
    } | null;
  }
  | {
    /** What helm itself told the agent: neither the user's nor an agent's. */
    type: "helm";
    key: string;
    seq: number;
    text: string;
    /**
     * Set when the words are not helm's but an outside program's, sent
     * through `/api/v1` with this token: `text` is what it sent.
     */
    external?: { token: string; name?: string };
  }
  | {
    /** This family of sessions spent its bus-driven turns. */
    type: "bus-parked";
    key: string;
    seq: number;
    allowance: number;
    /** Whether the user has yet to give it more. */
    open: boolean;
  }
  | {
    /**
     * helm holds a message from a session narrower than this one, which is
     * neither its parent nor its child, until the user says it may pass.
     */
    type: "bus-vet";
    key: string;
    seq: number;
    messageId: string;
    from: string;
    fromTitle: string;
    /** How far each end may act unasked, in a few words. */
    sender: string;
    receiver: string;
    /** Whether the user has yet to answer, the message not being given. */
    open: boolean;
    /**
     * A child's brief, held because the account it is on is paused: the
     * question is whether to start it there.
     */
    paused?: string;
    /**
     * The brief of a session an agent proposed in this directory, outside
     * its own repository: the question is whether to start it at all.
     */
    proposed?: string;
    /** With `proposed`: why it waits on the user. */
    proposal?: HeldProposal;
  }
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
    /** Another place in helm the note is about. */
    link?: { href: string; label: string };
  };

/** A message still streaming in. */
export interface DraftBlock {
  type: "text" | "thinking" | "tool";
  text: string;
  name: string;
  /** The Codex item it is part of. */
  item?: string;
  /** Its place in the Claude message it is part of. */
  index?: number;
}

/**
 * What a Claude streaming delta builds, from the delta alone: a page that
 * joins mid-stream may not hold the start of the block it belongs to.
 */
function deltaType(delta: Record<string, unknown>): DraftBlock["type"] | null {
  switch (delta.type) {
    case "text_delta":
      return "text";
    case "thinking_delta":
    case "signature_delta":
      return "thinking";
    case "input_json_delta":
      return "tool";
  }
  if (typeof delta.text === "string") return "text";
  if (typeof delta.thinking === "string") return "thinking";
  if (typeof delta.partial_json === "string") return "tool";
  return null;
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

/** A Codex app-server notification, `{ method, params }`. */
function codexParams(native: unknown): Record<string, unknown> | null {
  if (!isRecord(native) || typeof native.method !== "string") return null;
  return isRecord(native.params) ? native.params : {};
}

function codexItem(native: unknown): Record<string, unknown> | null {
  const params = codexParams(native);
  return params && isRecord(params.item) ? params.item : null;
}

/** Fields of a Codex item that are its outcome or bookkeeping, not its ask. */
const CODEX_ITEM_STATE = new Set([
  "type",
  "id",
  "status",
  "aggregatedOutput",
  "exitCode",
  "durationMs",
  "processId",
  "result",
  "error",
  "contentItems",
  "success",
  "agentsStates",
]);

/** What a Codex act was asked to do, as its tool call's input. */
function codexInput(item: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(item).filter(([key, value]) =>
      !CODEX_ITEM_STATE.has(key) && value !== null && value !== undefined
    ),
  );
}

/** How a finished Codex act came out. */
function codexResult(item: Record<string, unknown>, seq: number): ToolResult {
  const failed = item.status === "failed" || item.status === "declined" ||
    (typeof item.exitCode === "number" && item.exitCode !== 0);
  let text: string;
  if (item.type === "commandExecution") {
    text = typeof item.aggregatedOutput === "string"
      ? item.aggregatedOutput
      : "";
    if (typeof item.exitCode === "number" && item.exitCode !== 0) {
      text += `${text ? "\n" : ""}[exit code ${item.exitCode}]`;
    }
  } else if (item.type === "fileChange" && Array.isArray(item.changes)) {
    text = item.changes.filter(isRecord).map((change) =>
      `${String(change.path)}\n${String(change.diff ?? "")}`
    ).join("\n");
  } else if (isRecord(item.error) && typeof item.error.message === "string") {
    text = item.error.message;
  } else if (isRecord(item.result) && Array.isArray(item.result.content)) {
    text = resultText(item.result.content);
  } else {
    text = JSON.stringify(
      Object.fromEntries(
        Object.entries(item).filter(([key]) => !["type", "id"].includes(key)),
      ),
      null,
      2,
    );
  }
  if (item.status === "declined" && !text) text = "Declined";
  return { seq, text, isError: failed };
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
    case "Shell":
      summary = pick("command");
      break;
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      // Codex's edits name each file they change.
      summary = pick("file_path", "notebook_path") ||
        (Array.isArray(input.changes)
          ? input.changes.filter(isRecord).map((change) => change.path)
            .filter((path) => typeof path === "string").join(", ")
          : "");
      break;
    case "Grep":
    case "Glob":
      summary = [pick("pattern"), pick("path")].filter(Boolean).join(" in ");
      break;
    case "Task":
    case "Agent":
      summary = pick("description", "prompt");
      break;
    case "mcp__helm__spawn_session":
      summary = pick("name", "prompt");
      break;
    case "mcp__helm__send_message":
      summary = pick("text");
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

/**
 * The one line a folded bus message shows: its first sentence, or its first
 * line if that is shorter, without the marks of markdown that open a line.
 */
export function busGist(text: string, limit = 140): string {
  const line = text.split("\n")
    .map((each) =>
      each.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)*/, "")
        .replace(/[*_`]+/g, "").trim()
    )
    .find((each) => each && !/^[-=*_]{3,}$/.test(each)) ?? "";
  const sentence = line.match(/^.+?[.!?:](?=\s|$)/)?.[0] ?? line;
  const gist = sentence.replace(/\s+/g, " ");
  return gist.length > limit ? `${gist.slice(0, limit - 1).trimEnd()}…` : gist;
}

export function isSubagentTool(name: string): boolean {
  return name === "Task" || name === "Agent";
}

/**
 * A `mark_message` call the page can see that has not yet become a card on the
 * overview: the agent said its final message will be the `label`, and helm
 * has not marked it yet (`settled` null), or has (`settled`, the seq of the
 * `helm.mark`) but the overview may not show it yet.
 */
export interface PendingMark {
  /** The `helm.mark.requested` event. */
  request: number;
  label: string;
  settled: number | null;
}

/**
 * The newest pending mark in a scope's events, oldest first: a request not
 * refused, and not replaced since by another mark of its label, an unmark, or
 * the user's next message.
 */
export function pendingMarkOf(events: EventRecord[]): PendingMark | null {
  let pending: PendingMark | null = null;
  for (const event of events) {
    const native = isRecord(event.native) ? event.native : {};
    if (event.kind === "helm.mark.requested") {
      if (typeof native.label === "string") {
        pending = { request: event.seq, label: native.label, settled: null };
      }
    } else if (!pending) {
      continue;
    } else if (event.kind === "helm.mark.refused") {
      if (native.request === pending.request) pending = null;
    } else if (event.kind === "helm.mark") {
      if (native.request === pending.request) pending.settled = event.seq;
      else if (native.label === pending.label) pending = null;
    } else if (event.kind === "helm.prompt" && pending.settled !== null) {
      pending = null;
    }
  }
  return pending;
}

/** One session's log as the page holds it. */
export class Transcript {
  /** Whose it is: the page draws the images its messages name from there. */
  sessionId = "";
  /** Sequence number of the newest event held; 0 when none. */
  lastSeq = 0;
  hasMoreBefore = false;
  #events = new Map<string, EventRecord[]>();
  #results = new Map<string, ToolResult>();
  #drafts = new Map<string, DraftBlock[]>();
  #seen = new Set<number>();
  #itemCache = new Map<string, { signature: string; item: Item }>();
  #itemsByScope = new Map<string, Item[]>();
  /** Where the user last gave the family its bus turns back, while items are built. */
  #refilledAt = 0;
  /** The refills that let a parked family go on. */
  #releases = new Set<number>();
  /** Held messages that were answered or given, while items are built. */
  #settled = new Set<string>();
  /** Messages helm held for the user's yes, and those the agent was given. */
  #asked = new Set<string>();
  #given = new Set<string>();
  #firstSeq = 0;
  #pending: { at: string; value: PendingMark | null } | null = null;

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
      // An ACP call can be reported first when it is already finished.
      const outcome = acpOutcome(event.native);
      if (outcome) {
        this.#results.set(outcome.id, {
          seq: event.seq,
          text: outcome.text,
          isError: outcome.failed,
        });
      }
      const finished = event.kind === "tool_result"
        ? codexItem(event.native)
        : null;
      if (finished && typeof finished.id === "string") {
        this.#results.set(finished.id, codexResult(finished, event.seq));
        this.#itemsByScope.delete(scope);
      } else if (event.kind === "tool_result") {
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
    const codex = codexParams(native);
    if (codex) {
      this.#applyCodexDelta(
        scope,
        String((native as { method: string }).method),
        codex,
      );
      return;
    }
    const speech = acpSpeech(native);
    if (speech) {
      this.#draftText(scope, speech.type, speech.messageId ?? "", speech.text);
      return;
    }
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
        type: block.type === "thinking" || block.type === "redacted_thinking"
          ? "thinking"
          : block.type === "tool_use" || block.type === "server_tool_use"
          ? "tool"
          : "text",
        text: typeof block.text === "string" ? block.text : "",
        name: typeof block.name === "string" ? block.name : "",
        index: typeof event.index === "number" ? event.index : undefined,
      });
    } else if (event.type === "content_block_delta" && isRecord(event.delta)) {
      const delta = event.delta;
      const type = deltaType(delta);
      if (!type) return;
      const index = typeof event.index === "number" ? event.index : undefined;
      let block = draft[draft.length - 1];
      // A delta whose block's start this page never got begins a block of
      // its own kind, so thinking or a tool's input never reads as chat.
      if (
        !block || block.type !== type ||
        (index !== undefined && block.index !== undefined &&
          block.index !== index)
      ) {
        block = { type, text: "", name: "", index };
        draft.push(block);
      }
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

  /**
   * A Codex item streams as deltas naming the item. A command's output is
   * not drafted: its call shows as running until the output arrives whole.
   */
  #applyCodexDelta(
    scope: string,
    method: string,
    params: Record<string, unknown>,
  ): void {
    const type = method === "item/agentMessage/delta" ||
        method === "item/plan/delta"
      ? "text"
      : method.startsWith("item/reasoning/")
      ? "thinking"
      : null;
    if (!type || typeof params.delta !== "string") return;
    this.#draftText(scope, type, String(params.itemId ?? ""), params.delta);
  }

  /** Adds to what is streaming, in a message the provider names. */
  #draftText(
    scope: string,
    type: "text" | "thinking",
    item: string,
    text: string,
  ): void {
    const draft = this.#drafts.get(scope) ?? [];
    let block = draft[draft.length - 1];
    if (!block || block.item !== item || block.type !== type) {
      block = { type, text: "", name: "", item };
      draft.push(block);
    }
    block.text += text;
    this.#drafts.set(scope, draft);
  }

  /** What is streaming in a scope right now. */
  draft(scope: string): DraftBlock[] {
    return this.#drafts.get(scope) ?? [];
  }

  /** The newest `mark_message` call not yet shown as its card. */
  pendingMark(): PendingMark | null {
    const events = this.#events.get(MAIN_SCOPE) ?? [];
    // Older pages come in at the front: the length tells those apart.
    const at = `${events.length}:${events.at(-1)?.seq ?? 0}`;
    if (this.#pending?.at !== at) {
      this.#pending = { at, value: pendingMarkOf(events) };
    }
    return this.#pending.value;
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
    const events = this.#events.get(scope) ?? [];
    this.#refilledAt =
      events.findLast((event) => event.kind === "helm.bus.refilled")?.seq ?? 0;
    // A refill releases something only where a park came before it: the
    // host writes one on every root prompt that had spent anything.
    this.#releases = new Set();
    let parked = false;
    for (const event of events) {
      if (event.kind === "helm.bus.parked") parked = true;
      if (event.kind === "helm.bus.refilled" && parked) {
        this.#releases.add(event.seq);
        parked = false;
      }
    }
    const ids = (...kinds: string[]) =>
      new Set(
        events.filter((event) => kinds.includes(event.kind)).map((event) =>
          isRecord(event.native) ? String(event.native.messageId) : ""
        ),
      );
    this.#settled = ids("helm.bus.vetted", "helm.bus.delivered");
    this.#asked = ids("helm.bus.vet");
    this.#given = ids("helm.bus.delivered");
    for (const event of events) this.#itemsOf(event, scope, push);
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
    const data = isRecord(native) ? native : {};
    switch (event.kind) {
      case TO_SUBAGENT_KIND: {
        push({
          type: "user",
          key: `${seq}`,
          seq,
          text: typeof data.text === "string" ? data.text : event.text ?? "",
          by: typeof data.issuedBy === "string" ? data.issuedBy : null,
        });
        if (data.via === "parent") {
          push({
            type: "note",
            key: `${seq}:via`,
            seq,
            tone: "muted",
            // Weaker than a bus relay: helm did not carry these words to
            // the sub-agent, so it cannot say they arrived as typed.
            text: "Passed on by the session's agent, which retyped it: " +
              "helm cannot verify the sub-agent got it as you wrote it",
          });
        }
        return;
      }
      case SUBAGENT_PROMOTED_KIND:
        push({
          type: "note",
          key: `${seq}`,
          seq,
          tone: "muted",
          text: event.text ?? "Made a session of its own",
          ...(typeof data.sessionId === "string"
            ? { link: { href: `#/s/${data.sessionId}`, label: "Open it" } }
            : {}),
        });
        return;
      case PROMOTED_KIND: {
        const from = isRecord(data.from) ? data.from : {};
        push({
          type: "note",
          key: `${seq}`,
          seq,
          tone: "muted",
          text: event.text ?? "Taken over from a sub-agent",
          ...(typeof from.sessionId === "string"
            ? { link: { href: `#/s/${from.sessionId}`, label: "Open that" } }
            : {}),
        });
        return;
      }
      case "helm.prompt": {
        const data = isRecord(native) ? native : {};
        if (isRecord(data.origin) && data.origin.kind === "system") {
          // helm's own words to the agent are not drawn as the user's.
          push({
            type: "helm",
            key: `${seq}`,
            seq,
            text: typeof data.text === "string" ? data.text : event.text ?? "",
          });
          return;
        }
        if (isRecord(data.origin) && data.origin.kind === "external") {
          // An outside program's words are not drawn as the user's either.
          push({
            type: "helm",
            key: `${seq}`,
            seq,
            text: typeof data.sent === "string"
              ? data.sent
              : typeof data.text === "string"
              ? data.text
              : event.text ?? "",
            external: {
              token: String(data.origin.token ?? ""),
              ...(typeof data.origin.name === "string"
                ? { name: data.origin.name }
                : {}),
            },
          });
          return;
        }
        const files = sentFiles(data);
        // With files, the text names where they were saved, for the agent;
        // the human is shown what they typed, and the files themselves.
        // A reject is helm's framing of the agent's words before theirs: the
        // human is shown what they typed.
        // Passages pointed at: the quotes are drawn apart from what the
        // human wrote about them and besides.
        const comments = Array.isArray(data.comments)
          ? data.comments.filter(isRecord).map((each) => ({
            quote: String(each.quote ?? ""),
            text: String(each.text ?? ""),
            ...(typeof each.by === "string" ? { by: each.by } : {}),
            ...(typeof each.at === "string" ? { at: each.at } : {}),
            ...(typeof each.seq === "number" ? { seq: each.seq } : {}),
          }))
          : [];
        const typed = comments.length > 0 && typeof data.said === "string"
          ? data.said
          : (files.length > 0 || typeof data.rejects === "string") &&
              typeof data.typed === "string"
          ? data.typed ||
            // A bare reject: nothing typed, so what the user did.
            (typeof data.rejects === "string" && files.length === 0
              ? `(Rejected ${data.rejects}, saying nothing more.)`
              : "")
          : null;
        push({
          type: "user",
          key: `${seq}`,
          seq,
          text: typed ??
            (typeof data.text === "string" ? data.text : event.text ?? ""),
          by: typeof data.issuedBy === "string" ? data.issuedBy : null,
          ...(files.length > 0 ? { files } : {}),
          ...(comments.length > 0 ? { comments } : {}),
        });
        return;
      }
      case "helm.bus.received":
      case "helm.bus.sent": {
        const data = isRecord(native) ? native : {};
        const incoming = event.kind === "helm.bus.received";
        const text = (value: unknown) => typeof value === "string" ? value : "";
        if (data.type === "detached") {
          // helm's word that the user took a child over: no agent's message.
          push({
            type: "note",
            key: `${seq}`,
            seq,
            tone: "muted",
            text: event.text ?? "A session it started is now the user's own",
            ...(typeof data.from === "string"
              ? { link: { href: `#/s/${data.from}`, label: "Open it" } }
              : {}),
          });
          return;
        }
        if (data.type === "declined") {
          // helm's word to a sender that the user discarded its message.
          push({
            type: "note",
            key: `${seq}`,
            seq,
            tone: "muted",
            text: event.text ?? "You discarded a message it sent",
            ...(typeof data.from === "string"
              ? { link: { href: `#/s/${data.from}`, label: "Open it" } }
              : {}),
          });
          return;
        }
        const message = data.type === "spawn" || data.type === "report"
          ? data.type
          : "message";
        const withheld = incoming && this.#asked.has(text(data.messageId)) &&
          !this.#given.has(text(data.messageId));
        push({
          type: "bus",
          withheld,
          key: `${seq}`,
          seq,
          direction: incoming ? "in" : "out",
          message,
          peer: text(incoming ? data.from : data.to),
          peerTitle: text(incoming ? data.fromTitle : data.toTitle),
          text: text(data.text) || event.text || "",
          messageId: text(data.messageId),
          delivery: incoming ? text(data.delivery) || null : null,
          relay: isRecord(data.relay) && isRecord(data.relay.saidTo)
            ? {
              text: text(data.relay.text),
              chosen: isRecord(data.relay.chosen) &&
                  typeof data.relay.chosen.from === "number" &&
                  typeof data.relay.chosen.to === "number"
                ? { from: data.relay.chosen.from, to: data.relay.chosen.to }
                : null,
              saidBy: text(data.relay.saidBy),
              saidAt: text(data.relay.saidAt),
              saidTo: text(data.relay.saidTo.sessionId),
              saidToTitle: text(data.relay.saidTo.title),
              via: Array.isArray(data.relay.via)
                ? data.relay.via.map((hop) =>
                  isRecord(hop) ? text(hop.title) || text(hop.sessionId) : ""
                )
                : [],
            }
            : null,
        }, `${withheld}`);
        return;
      }
      case "helm.bus.parked": {
        const open = seq > this.#refilledAt;
        push({
          type: "bus-parked",
          key: `${seq}`,
          seq,
          allowance: isRecord(native) ? Number(native.allowance) || 0 : 0,
          open,
        }, `${open}`);
        return;
      }
      case "helm.bus.refilled":
        if (this.#releases.has(seq)) {
          note("Sub-agents may go on: you gave them more turns");
        }
        return;
      case "helm.coordinator":
        // The resource coordinator's look at what the request spent.
        note(event.text ?? "");
        return;
      case "helm.quiet":
        // A heavy command quiet mode deferred (docs/quiet.md).
        note(event.text ?? "");
        return;
      case "helm.bus.chatter": {
        const from = typeof data.fromTitle === "string" ? data.fromTitle : "";
        const to = typeof data.toTitle === "string" ? data.toTitle : "";
        note(
          `${from} and ${to} were stopped: ${
            Number(data.messages) || 0
          } messages between them with no work in between`,
        );
        return;
      }
      case "helm.bus.vet": {
        const messageId = String(data.messageId ?? "");
        const open = !this.#settled.has(messageId);
        const reach = (mode: unknown, sandbox: unknown) =>
          `${typeof mode === "string" ? mode : "?"}${
            sandbox === true ? ", sandboxed" : ""
          }`;
        push({
          type: "bus-vet",
          key: `${seq}`,
          seq,
          messageId,
          from: typeof data.from === "string" ? data.from : "",
          fromTitle: typeof data.fromTitle === "string" ? data.fromTitle : "",
          sender: reach(data.senderMode, data.senderSandbox),
          receiver: reach(data.receiverMode, data.receiverSandbox),
          open,
          ...(typeof data.paused === "string" ? { paused: data.paused } : {}),
          ...(typeof data.proposed === "string"
            ? { proposed: data.proposed }
            : {}),
          ...(parseProposal(data.proposal)
            ? { proposal: parseProposal(data.proposal) }
            : {}),
        }, `${open}`);
        return;
      }
      case "helm.private":
        note(
          event.text ??
            (data.private === true ? "Kept private" : "No longer private"),
        );
        return;
      case "helm.bus.revived":
        push({
          type: "note",
          key: `${seq}`,
          seq,
          tone: "muted",
          text: event.text ?? "Brought back from the archive by an agent",
          ...(typeof data.by === "string"
            ? { link: { href: `#/s/${data.by}`, label: "Open it" } }
            : {}),
        });
        return;
      case "helm.bus.vetted":
        note(
          event.text ??
            (data.allow === true
              ? "You let a held message pass"
              : "You discarded a held message"),
        );
        return;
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
        const speech = acpSpeech(native);
        if (speech) {
          const text = speech.text.trim();
          if (text) push({ type: speech.type, key: `${seq}`, seq, text });
          return;
        }
        const item = codexItem(native);
        if (item) {
          const key = `${seq}`;
          if (item.type === "reasoning") {
            const parts = [
              ...(Array.isArray(item.summary) ? item.summary : []),
              ...(Array.isArray(item.content) ? item.content : []),
            ].filter((part) => typeof part === "string" && part.trim());
            if (parts.length > 0) {
              push({ type: "thinking", key, seq, text: parts.join("\n\n") });
            }
          } else if (typeof item.text === "string" && item.text.trim()) {
            push({ type: "text", key, seq, text: item.text });
          }
          return;
        }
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
      case "tool_use": {
        // Claude's acts have no kind of their own: they are in its assistant
        // messages.
        const item = codexItem(native);
        const call = acpUpdate(native);
        const act = call
          ? acpAct(call)
          : item && typeof item.id === "string"
          ? {
            id: item.id,
            name: event.toolName ?? String(item.type ?? "tool"),
            input: codexInput(item),
          }
          : null;
        if (!act) return;
        const result = this.#results.get(act.id) ?? null;
        const childCount = this.childCount(act.id);
        push({
          type: "tool",
          key: `${seq}`,
          seq,
          ...act,
          result,
          childCount,
        }, `${result?.seq ?? 0}:${childCount}`);
        return;
      }
      case "error": {
        const params = codexParams(native);
        if (!params) return;
        const error = isRecord(params.error) ? params.error : {};
        const message = typeof error.message === "string"
          ? error.message
          : "Codex reported an error";
        // A retry is Codex coping; the turn's end says if it did not.
        if (params.willRetry === true) note(`${message} (retrying)`);
        else note(message, "error");
        return;
      }
      case AUTO_REVIEW_DONE: {
        const line = autoReviewLine(codexParams(native) ?? {});
        if (line) note(line.text, line.refused ? "error" : "muted");
        return;
      }
      case "guardianWarning": {
        const message = codexParams(native)?.message;
        if (typeof message === "string" && message) note(message, "error");
        return;
      }
      case "item/completed":
        if (codexItem(native)?.type === "contextCompaction") {
          note("Earlier conversation was compacted");
        }
        return;
      case "result": {
        const codex = codexParams(native);
        if (codex) {
          const turn = isRecord(codex.turn) ? codex.turn : {};
          const took = duration(turn.durationMs);
          if (turn.status === "interrupted") {
            note("Turn stopped");
          } else if (turn.status === "failed") {
            const error = isRecord(turn.error) ? turn.error : {};
            note(
              `Turn ended: ${String(error.message ?? "failed")}`,
              "error",
            );
          } else if (scope === MAIN_SCOPE) {
            note(took ? `Done in ${took}` : "Done");
          }
          return;
        }
        const end = acpTurnEnd(native);
        if (end) {
          if (end.stopReason === "cancelled") note("Turn stopped");
          else if (end.stopReason === "end_turn") {
            if (scope === MAIN_SCOPE) note("Done");
          } else {
            const why = end.error ?? end.stopReason?.replaceAll("_", " ");
            note(`Turn ended: ${why}`, "error");
          }
          return;
        }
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
        note(
          isRecord(native) && isRecord(native.origin) &&
            native.origin.kind === "relay"
            ? "Stopped on the user's word, passed on by another session"
            : isRecord(native) && isRecord(native.origin) &&
                native.origin.kind === "bus"
            ? "Stopped by its parent session"
            : isRecord(native) && isRecord(native.origin) &&
                native.origin.reason === "family-stopped"
            ? "Stopped with the session that started it"
            : "Interrupted",
        );
        return;
      case "helm.note":
        note(event.text ?? "");
        return;
      case "helm.mode":
        note(event.text ?? "Permission mode changed");
        return;
      case "helm.renamed":
        note(event.text ?? "Renamed");
        return;
      case "helm.model":
        note(event.text ?? "Model changed");
        return;
      case "helm.healed":
        note(event.text ?? "Its directory was made again");
        return;
      case "helm.reaped":
        note(event.text ?? "Its worktree was removed");
        return;
      case "helm.idle-sweep":
        note(event.text ?? "Idle sweep");
        return;
      // Its own wait: parked until, a look worth keeping, woke or ended.
      case "helm.wait":
        note(event.text ?? "Parked");
        return;
      case "helm.wait-check":
        note(event.text ?? "Checked");
        return;
      case "helm.wait-end":
        note(event.text ?? "Stopped waiting");
        return;
      case "helm.carry_failed":
        note(event.text ?? "Its transcript could not be carried over");
        return;
      case "helm.moved":
        note(event.text ?? "Moved to another account");
        return;
      case "helm.overage":
        note(
          event.text ?? "Usage credits",
          isRecord(native) && native.action === "held" ? "error" : undefined,
        );
        return;
      case "helm.archive.request":
        note(event.text ?? "Asked to be archived");
        return;
      case "helm.archived":
        note(event.text ?? "Archived");
        return;
      case "helm.parked":
        // The end of a park for a while, in the reader's own time.
        note(
          isRecord(native) && native.parked === true &&
            typeof native.until === "string"
            ? `Parked until ${parkedUntilLabel(native.until)}`
            : event.text ?? "Parked",
        );
        return;
      case "helm.lifecycle.changed":
        note(
          event.text ?? "The change moved",
          isRecord(native) && native.to === "failed" ? "error" : undefined,
        );
        return;
      case "helm.error":
        note(event.text ?? "Error", "error");
        return;
      case "helm.instructions":
        // What each start gave is on record; only a change is shown.
        if (
          isRecord(native) && (native.how === "note" || native.how === "kept")
        ) note(event.text ?? "The instructions from claims changed");
        return;
      case "system.compact_boundary":
        note("Earlier conversation was compacted");
        return;
    }
  }
}
