/**
 * Passages of a session the user points the agent at: a quote selected on a
 * card of the overview or in the chat, with what the user wrote about it if
 * anything. helm says who said each and when, from its own log, and frames
 * the words so none can pass for helm's or for what the user typed now.
 */

import { type EventRecord, TO_SUBAGENT_KIND } from "./types.ts";

/** Who said a quoted passage, as helm's log records it. */
export type Speaker =
  | "agent"
  | "subagent"
  | "user"
  | "peer"
  | "tool"
  | "helm"
  /** A program outside helm, through `/api/v1` with a scoped token. */
  | "external"
  | "unknown";

/** A passage, as helm frames it and records it on the prompt. */
export interface Quoted {
  quote: string;
  /** What the user wrote about it; empty for a bare quote. */
  text: string;
  by: Speaker;
  /** The other session's title, for a peer's words. */
  peer?: string;
  /** When it was said (ISO), if helm knows. */
  at?: string;
  /**
   * The seq of the message it was selected in, for the chat to light it up
   * there and lead to it. Left out when helm cannot place it.
   */
  seq?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Who said what an event of the log holds. */
export function speakerOf(event: EventRecord): { by: Speaker; peer?: string } {
  const data = isRecord(event.native) ? event.native : {};
  if (event.kind === "helm.prompt") {
    const origin = isRecord(data.origin) ? data.origin : {};
    if (origin.kind === "human" || origin.kind === "relay") {
      return { by: "user" };
    }
    if (origin.kind === "bus") {
      return { by: "peer", peer: String(origin.from ?? "") };
    }
    if (origin.kind === "external") return { by: "external" };
    return { by: "helm" };
  }
  if (event.kind === TO_SUBAGENT_KIND) {
    return String(data.issuedBy ?? "").startsWith("session:")
      ? { by: "agent" }
      : { by: "user" };
  }
  if (event.kind === "helm.bus.received") {
    return {
      by: "peer",
      peer: String(data.fromTitle || data.from || ""),
    };
  }
  if (event.kind === "helm.bus.sent") return { by: "agent" };
  if (event.source === "provider") {
    if (event.role === "tool" || event.toolName) return { by: "tool" };
    return event.parentToolUseId ? { by: "subagent" } : { by: "agent" };
  }
  return { by: "helm" };
}

/** Roughly how long ago `at` was, for the agent. */
export function ago(at: string, now: number = Date.now()): string {
  const then = Date.parse(at);
  if (Number.isNaN(then)) return "";
  const minutes = Math.round((now - then) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hours ago`;
  return `on ${at.slice(0, 10)}`;
}

function whose(passage: Quoted): string {
  switch (passage.by) {
    case "agent":
      return "your words";
    case "subagent":
      return "a sub-agent's words";
    case "user":
      return "the user's own earlier words";
    case "peer":
      // Not its title: a session names itself, and its name must not
      // speak in helm's voice here.
      return "words of another session";
    case "tool":
      return "a tool's output";
    case "helm":
      return "helm's words";
    case "external":
      return "words an outside program sent through helm's API";
    default:
      return "words from this session";
  }
}

/**
 * helm's framing of the passages the user points at: each named by who said
 * it and when, in helm's voice, every line of it prefixed "> ", and after
 * it only what the user typed about it.
 */
export function quotesFrame(passages: Quoted[], now = Date.now()): string {
  // Every line of a quote starts with "> ", so nothing quoted can pass for
  // helm's words or the user's.
  const quoted = (text: string) =>
    text.trim().split("\n").map((line) => `> ${line}`).join("\n");
  const one = passages.length === 1;
  return [
    `[helm: the user points you at ${
      one ? "a passage" : `${passages.length} passages`
    } of this session, as helm copied ${one ? "it" : "them"}, with "> " ` +
    `before every line of ${one ? "it" : "each"}. helm names who said ` +
    `${one ? "it" : "each"} and when. Only the unmarked lines after a ` +
    "passage are what the user typed now. The user sees the passages " +
    'numbered as here: a line of theirs that starts "[2]" is about ' +
    "passage [2].]",
    ...passages.map((passage, index) => {
      const when = passage.at ? ago(passage.at, now) : "";
      const head = `Passage [${index + 1}], ${whose(passage)}${
        when ? `, ${when}` : ""
      }:`;
      const text = passage.text.trim();
      return [
        head,
        quoted(passage.quote),
        ...(text ? ["The user's comment on it:", text] : []),
      ].join("\n");
    }),
  ].join("\n\n");
}
