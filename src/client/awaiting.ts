/**
 * "Waiting on others" (src/host/awaiting-replies.ts): the messages the user
 * sent for an agent, whose reply has not been passed back. A folded group in
 * the sidebar under Needs you: not Needs you itself (the next step is
 * someone else's), so it counts toward nothing and makes no sound. Each row
 * says who it went to, from which session, when, and how it began, with a
 * box to pass the reply on and No reply needed.
 */

import { html, nothing, type TemplateResult } from "lit";
import { dismissKeyboard } from "./dismiss-keyboard.ts";
import type { AwaitingReply, SessionRecord } from "../host/types.ts";
import { ago } from "./details.ts";
import { plainInline } from "./inline-markdown.ts";

/** One row: a message, and the session that waits on its reply. */
export interface AwaitingRow extends AwaitingReply {
  session: SessionRecord;
}

/** Every live session's, the newest sent first. */
export function awaitingRows(
  sessions: Iterable<SessionRecord>,
): AwaitingRow[] {
  const rows: AwaitingRow[] = [];
  for (const session of sessions) {
    if (session.archived) continue;
    for (const each of session.awaitingReplies ?? []) {
      rows.push({ ...each, session });
    }
  }
  return rows.sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

/** The draft's first line with words in it, its marks left out. */
export function firstLine(message: string): string {
  const line =
    message.split("\n").map((each) =>
      each.replace(/^\s*(#+|[-*>]|\d+\.)\s+/, "").trim()
    ).find(Boolean) ?? "";
  return plainInline(line);
}

/**
 * The rows whose recipient a word of `text` names: "alice says yes" finds
 * the message sent to Alice. Words of three letters or more, from the start
 * of any of the name's words ("will" finds "William", "wilk" finds
 * "William Wilk"), so a stray "a" finds none.
 */
export function awaitingMatches(
  text: string,
  rows: AwaitingRow[],
): AwaitingRow[] {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) =>
    word.length >= 3
  );
  if (words.length === 0) return [];
  return rows.filter((row) => {
    const names = row.to.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(
      Boolean,
    );
    return words.some((word) => names.some((name) => name.startsWith(word)));
  });
}

/** The words a reply goes to the agent in, as the draft card sends them. */
export function replyText(row: AwaitingReply, reply: string): string {
  return `${row.to} replied on ${row.via}:\n\n${reply}`;
}

export interface AwaitingCtx {
  open: boolean;
  toggle(): void;
  busy(row: AwaitingRow): boolean;
  /** Pass the reply on, as the user's message; true once it went. */
  pass(row: AwaitingRow, reply: string): Promise<boolean>;
  dismiss(row: AwaitingRow): void;
}

/** The sidebar's group: a header line, and the rows when open. */
export function awaitingView(
  rows: AwaitingRow[],
  ctx: AwaitingCtx,
): TemplateResult | typeof nothing {
  if (rows.length === 0) return nothing;
  return html`
    <section class="awaiting">
      <button
        class="plain awaiting-head"
        aria-expanded="${ctx.open}"
        title="Messages you sent for an agent, whose reply you have not passed back"
        @click="${() => ctx.toggle()}"
      >
        <span class="awaiting-caret" aria-hidden="true">${ctx.open
          ? "▾"
          : "▸"}</span>
        Waiting on others (${rows.length})
      </button>
      ${ctx.open
        ? html`
          <ul class="awaiting-rows">
            ${rows.map((row) => rowView(row, ctx))}
          </ul>
        `
        : nothing}
    </section>
  `;
}

function rowView(row: AwaitingRow, ctx: AwaitingCtx): TemplateResult {
  const busy = ctx.busy(row);
  const pass = async (event: Event) => {
    const form = (event.currentTarget as HTMLElement).closest("li");
    const box = form?.querySelector("textarea");
    const reply = box?.value.trim() ?? "";
    if (!box || !reply) return void box?.focus();
    dismissKeyboard(box);
    if (await ctx.pass(row, reply)) box.value = "";
  };
  return html`
    <li class="awaiting-row" data-key="${row.session.id}:${row.seq}">
      <div class="awaiting-who">
        <strong>${plainInline(row.to)}</strong>
        <span class="muted">· ${plainInline(row.via)} · sent ${ago(
          row.sentAt,
        )}</span>
      </div>
      <a class="awaiting-session" href="#/s/${row.session.id}">${row.session
        .title}</a>
      <div class="awaiting-line" title="${row.message}">${firstLine(
        row.message,
      )}</div>
      <textarea
        class="awaiting-box"
        rows="2"
        placeholder="${row.to}'s reply, to pass on…"
        aria-label="${row.to}'s reply, to pass on to ${row.session.title}"
        @keydown="${(event: KeyboardEvent) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void pass(event);
          }
        }}"
      ></textarea>
      <div class="awaiting-actions">
        <button
          class="primary small"
          ?disabled="${busy}"
          title="Send it ${row.to}'s reply, as your message"
          @click="${pass}"
        >Pass to agent</button>
        <button
          class="pill"
          ?disabled="${busy}"
          title="Take it off this list"
          @click="${() => ctx.dismiss(row)}"
        >No reply needed</button>
      </div>
    </li>
  `;
}
