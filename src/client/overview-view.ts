/**
 * The overview of a session: the view the page opens a session in. From the
 * top: a status line, the pitch, the work below it (sub-agents and landing),
 * what needs the user, and the newest reply while one streams. The composer
 * and the header stay the page's own; the chat is a toggle away.
 * `docs/overview.md` has the design. This only draws: the page sends.
 */

import { proposalHow, proposalOf } from "../host/proposal.ts";
import { html, nothing, type TemplateResult } from "lit";
import { icon, type IconName } from "./icons.ts";
import { keyed } from "lit/directives/keyed.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type {
  AnswerHistoryEntry,
  FamilyLanding,
  HeldAct,
  OverviewAnswer,
  OverviewAssumption,
  OverviewKeeper,
  OverviewMark,
  OverviewMember,
  OverviewProgress,
  OverviewProposal,
  OverviewTurn,
  OverviewWords,
  PlanItem,
  PullSummary,
  SessionOverview,
  SessionRecord,
  SubagentSummary,
} from "../host/types.ts";
import { HELD_WHY } from "../host/types.ts";
import type { markStale } from "../host/mark-stale.ts";
import { asksLabel, lifecycleNeedsYou } from "./attention.ts";
import { ago, pullBadges } from "./details.ts";
import { lifecycleStrip } from "./lifecycle-view.ts";
import { boardSection } from "./board-view.ts";
import { copyButton } from "./copy.ts";
import {
  inlineMarkdown,
  markdown,
  plainInline,
  renderMarkdown,
} from "./markdown.ts";
import { busGist, type PendingMark } from "../shared/model.ts";
import {
  draftChanged,
  draftQuestions,
  findQuote,
  foldedMembers,
  landingLabel,
  landingPulls,
  landingSummary,
  lastSaid,
  liftedMark,
  markOrder,
  newestReply,
  openPulls,
  overviewLayout,
  redline,
  settledLine,
  type ShownReply,
  staleNote,
  statusLine,
  turnsAgo,
  turnStats,
  waitingOnTitle,
  type WritingMark,
} from "./overview-model.ts";
import { streamableMarkdown } from "./stream-markdown.ts";
import { keycap, tip } from "./keycaps.ts";
import { approveWithDraft, steerBox } from "./decision-view.ts";
import { markBox } from "./decisions-view.ts";
import {
  attachButton,
  attachedList,
  type AttachTarget,
  dropped,
  dropTarget,
  pasted,
  sendAttached,
} from "./attach-view.ts";
import type { Attachment } from "./attachments.ts";
import { placeHash } from "./subagents.ts";
import { sentFilesView } from "./sent-files.ts";
import { notesMark, questionMark } from "./notes-mark.ts";
import { DRAFT } from "../host/notes.ts";

export interface OverviewContext {
  session: SessionRecord;
  overview: SessionOverview | null;
  sessions: Map<string, SessionRecord>;
  /** A line saying it is spare-quota work (spare-mark.ts), if it is. */
  spare?: unknown;
  held: (sessionId: string) => HeldAct[];
  heldCard: (act: HeldAct) => TemplateResult;
  /** The session's open panels, drawn. */
  panels: TemplateResult[];
  landing: FamilyLanding | null;
  landingPending: boolean;
  /** What the open transcript holds of the newest reply. */
  reply: ReturnType<typeof newestReply>;
  /** A `mark_message` call the open transcript holds, not yet a card. */
  pending?: PendingMark | null;
  /** What the open transcript holds of the user's newest message. */
  said: ReturnType<typeof lastSaid>;
  /** The brief of a session held unstarted for the user's yes. */
  heldBrief?: string | null;
  /** Parts the user opened, by key. */
  open: Set<string>;
  toggle: (key: string) => void;
  approve: (mark: OverviewMark) => void;
  /** Sends the user's words as a push back on the mark; true once sent. */
  pushBack: (
    mark: OverviewMark,
    text: string,
    files: Attachment[],
  ) => Promise<boolean>;
  /** Approves the mark with the user's words as notes; true once sent. */
  approveWith: (
    mark: OverviewMark,
    text: string,
    files: Attachment[],
  ) => Promise<boolean>;
  /** Where the files attached to the reply box `key` names wait. */
  replyFiles: (key: string) => AttachTarget;
  /** What else waits on the user, as decision cards, under the goal. */
  decisions: unknown;
  /** The family strip (family-view.ts), at the very top; none, none. */
  family?: unknown;
  /** "Since you last looked" (docs/intentions.md), under the goal. */
  since?: unknown;
  /** The seq of the pitch or plan the session waits on a decision on. */
  awaited: number | null;
  /**
   * Answers a notes draft's open question: sends "Re: <question> —
   * <answer>" as the user's message; true once it has gone.
   */
  answer: (
    question: string,
    answer: string,
    files: Attachment[],
  ) => Promise<boolean>;
  /** Takes a keeper off a notes session's Keepers list. */
  unkeep: (keeper: number) => void;
  /** Takes a mark off the overview; the page offers Undo. */
  dismiss: (mark: OverviewMark) => void;
  /**
   * The user has the answer to their message: its card goes; with `all`,
   * every answer up to it too (Got all).
   */
  ackAnswer: (end: number, all?: boolean) => void;
  /**
   * The answers the user saw on screen long enough to acknowledge them
   * (`seen.ts`), by turn end: kept as cards, marked seen, until they leave
   * the session, so a card does not vanish while it is being read.
   */
  seen?: ReadonlySet<number>;
  /** Scrolls to the first unread words that are off screen. */
  showUnread?: () => void;
  /** Takes a seen answer's card off now. */
  dropSeen?: (end: number) => void;
  /** The pager through every past answer, from the first. */
  pager: AnswerPager;
  /** Sends the user's words to the session as their message; true once sent. */
  say: (text: string, files: Attachment[]) => Promise<boolean>;
  /** Puts a dismissed mark back on the overview. */
  restore: (mark: OverviewMark) => void;
  /** The user locks an open assumption. */
  lock: (assumption: OverviewAssumption) => void;
  /** The user marks one seen, with no opinion: it stops counting as open. */
  acknowledge: (assumption: OverviewAssumption) => void;
  /**
   * The user rejects one, with what they want instead (or nothing), sent to
   * the agent at once; resolves true once it has gone.
   */
  reject: (
    assumption: OverviewAssumption,
    words: string,
    files: Attachment[],
  ) => Promise<boolean>;
  /** Opens claims' add box beside a locked assumption's words. */
  claim: (assumption: OverviewAssumption) => void;
  /** The user writes the session's goal; resolves true once it is kept. */
  setGoal: (text: string) => Promise<boolean>;
  refreshLanding: () => void;
  /** Opens the session's transcript, at its end. */
  openChat?: () => void;
  refill: (sessionId: string) => void;
  /** The user is done with a session's change notice, without opening it. */
  dismissLifecycle: (sessionId: string) => void;
  /**
   * The user's answer to a burn flag: throttle it, or dismiss it (which
   * starts nothing). Once per flag: a second tap sends nothing.
   */
  answerBurn: (sessionId: string, detail: string, throttle: boolean) => void;
  /**
   * The user's "Redirect to wait": the sessions the coordinator found
   * polling are told to park on helm's wait, and a throttle is lifted.
   */
  redirectBurn: (sessionId: string) => void;
  /** How the user answered this flag on this page, until it goes. */
  burnAnswered: (
    sessionId: string,
    detail: string,
  ) => "dismissed" | "throttled" | null;
  /** Check now, Wake now or Stop waiting, on the session's own wait. */
  waitCommand: (action: "check" | "wake" | "stop") => void;
  busy: (key: string) => boolean;
}

/**
 * Selected words, on a card of the overview or in the chat, and where on
 * the screen they end.
 */
export interface CommentSpot {
  sessionId: string;
  /** The mark's seq, for words on a mark's card. */
  mark?: number;
  /** The reply's seq, for the overview's latest reply. */
  reply?: number;
  /** The event's seq, for words in the chat. */
  seq?: number;
  /** Who said them, for the chip. */
  who: string;
  quote: string;
  x: number;
  y: number;
}

/**
 * Comment, Add to message and Copy by a selection, or the one-line box Comment
 * opens. Comment is the default: its box sends the words, with what the user
 * types, to the agent at once. Add to message puts them in the composer as
 * a chip instead, to go with more. Fixed to the window, just below the
 * selection: a phone's own menu for a selection is above it. On a phone the
 * box sits at the top, above the keyboard.
 */
export function commentPopover(options: {
  selected: CommentSpot | null;
  commenting: CommentSpot | null;
  /** Adds the selection to the composer as a chip. */
  quote: () => void;
  /** Copies the selection, clean, to the clipboard. */
  copy: () => void;
  /** The selection was just copied. */
  copied: boolean;
  /** Opens the box on the selection. */
  start: () => void;
  /** Keeps the selection on a notes session's Keepers list. */
  keep?: () => void;
  /** Sends the box's quote and words now. */
  send: () => void;
  sending: boolean;
  /** Adds the box's quote and words to the composer as a chip. */
  add: () => void;
  cancel: () => void;
}): TemplateResult | typeof nothing {
  const spot = options.commenting ?? options.selected;
  if (!spot) return nothing;
  const width = globalThis.innerWidth ?? 800;
  const height = globalThis.innerHeight ?? 600;
  // Centred on the selection, kept whole inside the window.
  const half = options.commenting
    ? Math.min(210, width / 2 - 8) + 8
    : options.keep
    ? 180
    : 140;
  const left = Math.min(Math.max(spot.x, half), width - half);
  const top = Math.min(spot.y + 10, height - 70);
  if (!options.commenting) {
    // Pressing a button must not clear the selection before its click.
    const keep = (event: Event) => event.preventDefault();
    return html`
      <div
        class="comment-pop"
        style="left: ${left}px; top: ${top}px"
        @pointerdown="${keep}"
        @mousedown="${keep}"
      >
        <button class="primary"
          title="Say something about these words to the agent now"
          @click="${options.start}">Comment</button>
        <button
          title="${tip("Add them to your message, to send with more", "quote")}"
          aria-keyshortcuts="q"
          @click="${options.quote}"
        >Add to message</button>
        <button
          title="Copy these words, as plain markdown"
          aria-live="polite"
          @click="${options.copy}"
        >${options.copied ? "Copied" : "Copy"}</button>
        ${options.keep
          ? html`
            <button
              title="Keep these words on the overview's Keepers"
              @click="${options.keep}"
            >Keep</button>
          `
          : nothing}
      </div>
    `;
  }
  const quote = spot.quote.length > 140
    ? `${spot.quote.slice(0, 139)}…`
    : spot.quote;
  return html`
    <div class="comment-pop box" data-chord
      style="left: ${left}px; top: ${top}px">
      <q class="agent-quote" title="${spot.who}">${quote}</q>
      <div class="comment-row">
        <input
          type="text"
          enterkeyhint="send"
          placeholder="Your comment for the agent…"
          data-draft="comment-box:${spot.sessionId}"
          maxlength="8000"
          ?disabled="${options.sending}"
          @keydown="${(event: KeyboardEvent) => {
            if (event.key === "Enter" && !event.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              options.send();
            } else if (event.key === "Escape") {
              event.stopPropagation();
              options.cancel();
            }
          }}"
        />
        <button class="primary" data-sends ?disabled="${options.sending}"
          @click="${options.send}">Send</button>
        <button class="plain" @click="${options.add}"
          title="Put it in your message, to send with more">Add to message</button>
        <button class="plain" aria-label="Cancel"
          @click="${options
            .cancel}">${icon("x")}</button>
      </div>
    </div>
  `;
}

/**
 * The range of a card's text that a comment quotes, for the page to light
 * up; null when the words are not there (the text changed).
 */
export function quoteRange(root: Element, quote: string): Range | null {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // helm's own copy buttons are no part of the agent's words.
    if (node.parentElement?.closest("button")) continue;
    nodes.push(node as Text);
  }
  const starts: number[] = [];
  let text = "";
  for (const node of nodes) {
    starts.push(text.length);
    text += node.data;
  }
  const found = findQuote(text, quote);
  if (!found) return null;
  const at = (offset: number, end: boolean): [Text, number] => {
    let index = nodes.length - 1;
    while (
      index > 0 &&
      (end ? starts[index] >= offset : starts[index] > offset)
    ) index--;
    return [nodes[index], offset - starts[index]];
  };
  const range = document.createRange();
  range.setStart(...at(found[0], false));
  range.setEnd(...at(found[1], true));
  return range;
}

/** Labels drawn as their own kind of card; any other label is open text. */
const KNOWN_CARDS = new Set(["pitch", "plan", "report", "done-when"]);

const progressCache = new Map<string, string>();

/**
 * A mark's text with each list item drawn as done, under way or to do. The
 * items are the rendered list items in document order, which is the order
 * helm numbers them in (`markItems`).
 */
function markdownWithProgress(
  text: string,
  progress: OverviewProgress,
  session: string,
): TemplateResult {
  const states = progress.items.map((item) => item.state).join(",");
  const key = `${session}\u0000${states}\u0000${text}`;
  let out = progressCache.get(key);
  if (out === undefined) {
    const box = document.createElement("div");
    box.innerHTML = renderMarkdown(text, true, session);
    const items = box.querySelectorAll("li");
    // Where the page reads the list otherwise than helm numbered it, no item
    // is drawn: a mark on the wrong item would mislead.
    if (items.length === progress.items.length) {
      items.forEach((li, index) => {
        const state = progress.items[index]?.state;
        if (!state) return;
        li.dataset.progress = state;
        li.title = state === "todo" ? "to do" : state;
      });
    }
    out = box.innerHTML;
    if (progressCache.size > 100) progressCache.clear();
    progressCache.set(key, out);
  }
  return html`<div class="md with-progress">${unsafeHTML(out)}</div>`;
}

/** "3/7 done", and the agent's note on where it stands. */
function progressBadge(
  progress: OverviewProgress | null | undefined,
): TemplateResult | typeof nothing {
  if (!progress || !progress.at) return nothing;
  return html`<span class="progress-count ${
    progress.done ===
        progress.items.length
      ? "all"
      : ""
  }">${progress.done}/${progress.items.length} done</span>`;
}

/**
 * Who reviewed a mark: "3 reviews before v3 · 1 since · 1 running", each
 * reviewer opening to its report; or, when this version has none and an
 * earlier one had, "not reviewed since v2". Nothing when none ever was.
 */
function reviewsLine(
  mark: OverviewMark,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const reviews = mark.reviews ?? [];
  if (reviews.length === 0) {
    const before = mark.reviewedBefore;
    if (!before) return nothing;
    return html`<div class="reviews not-yet">not reviewed since v${before.version}</div>`;
  }
  const key = `reviews:${mark.seq}`;
  const open = context.open.has(key);
  const before = reviews.filter((each) => each.when === "before").length;
  const since = reviews.length - before;
  const plural = (count: number) => `${count} review${count === 1 ? "" : "s"}`;
  const running = reviews.filter((each) => each.state === "running").length;
  const failed = reviews.filter((each) => each.state === "failed").length;
  const parts = [
    ...(before > 0 ? [`${plural(before)} before v${mark.version}`] : []),
    ...(since > 0
      ? [
        before > 0
          ? `${since} since`
          : `${plural(since)} since v${mark.version}`,
      ]
      : []),
    ...(running > 0 ? [`${running} running`] : []),
    ...(failed > 0 ? [`${failed} failed`] : []),
  ];
  return html`
    <div class="reviews">
      <button class="plain" aria-expanded="${open}" @click="${() =>
        context.toggle(key)}">${parts.join(" · ")} ${open ? "▾" : "▸"}</button>
      ${open
        ? html`<ul>${
          reviews.map((review) =>
            html`<li class="review ${review.state}">
            <span class="dot ${
              review.state === "running"
                ? "working"
                : review.state === "failed"
                ? "error"
                : "idle"
            }"></span>
            <a href="${placeHash(review.sessionId)}">${review.title}</a>
            <span class="muted">${
              review.when === "before" ? "of the draft" : `of v${mark.version}`
            } · ${review.state}</span>
            ${
              review.report
                ? html`<div class="review-report muted">${
                  busGist(
                    review.report.text,
                  )
                }</div>`
                : nothing
            }
          </li>`
          )
        }</ul>`
        : nothing}
    </div>
  `;
}

/** ✕: takes a mark off the overview. Not a decision: the agent is not told. */
function dismissButton(
  mark: OverviewMark,
  context: OverviewContext,
): TemplateResult {
  return html`
    <button
      class="plain mark-dismiss"
      aria-label="Dismiss ${mark.label} v${mark.version}"
      title="Dismiss from the overview (the agent is not told)"
      ?disabled="${context.busy(`dismiss:${mark.seq}`)}"
      @click="${() => context.dismiss(mark)}"
    >${icon("x")}</button>
  `;
}

/**
 * A mark folded to one line that opens to the whole card: one the user
 * decided on, "pitch v1 · you pushed back · 2 turns ago ▸", or one gone
 * stale, "report v2 · 35 turns ago ▸", which opens muted, as history.
 */
function settledCard(
  mark: OverviewMark,
  stale: ReturnType<typeof markStale>,
  context: OverviewContext,
  /** One the user dismissed: it opens muted, with Put back. */
  dismissed = false,
): TemplateResult {
  const key = `settled:${mark.seq}`;
  const open = context.open.has(key);
  return html`
    <div class="ov-settled ${mark.decision?.verdict ?? ""} ${stale ||
        dismissed
      ? "stale"
      : ""}">
      <button
        class="plain flush settled-line"
        aria-expanded="${open}"
        @click="${() => context.toggle(key)}"
      >${settledLine(mark, stale)}${dismissed ? " · dismissed" : ""} ${open
        ? "▾"
        : "▸"}</button>
      ${open
        ? nothing
        : dismissed
        ? restoreButton(mark, context)
        : dismissButton(mark, context)}
    </div>
    ${open
      ? markCard(mark, context, stale !== null || dismissed, dismissed)
      : nothing}
  `;
}

/** Puts a dismissed mark back on the overview, open as it was. */
function restoreButton(
  mark: OverviewMark,
  context: OverviewContext,
): TemplateResult {
  return html`
    <button
      class="plain mark-restore"
      title="Put it back on the overview"
      ?disabled="${context.busy(`dismiss:${mark.seq}`)}"
      @click="${() => context.restore(mark)}"
    >Put back</button>
  `;
}

/** A path with the home directory as ~, for a line a person reads. */
function homeShort(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~");
}

/**
 * The sessions a pitch or plan proposes in other repositories: each with
 * its directory and its brief, collapsed. Approving the mark starts those
 * still held, and these alone, so every one is listed, none cut.
 */
function proposalsBlock(
  mark: OverviewMark,
  context: OverviewContext,
  decidable: boolean,
): TemplateResult | typeof nothing {
  const proposals = mark.proposals ?? [];
  if (proposals.length === 0) return nothing;
  const held = proposals.filter((each) => each.state === "held");
  const dirs = [...new Set(held.map((each) => homeShort(each.cwd)))];
  // Only a directory outside the agent's repository is newly trusted.
  const outside = [
    ...new Set(
      held.filter((each) => proposalOf(each.proposal).outside).map((each) =>
        homeShort(each.cwd)
      ),
    ),
  ];
  const count = held.length === 1
    ? "this session"
    : `these ${held.length} sessions`;
  const stateOf: Record<OverviewProposal["state"], string> = {
    held: "will start",
    started: "started",
    declined: "declined",
    gone: "archived unstarted",
  };
  return html`
    <section class="mark-proposals">
      <div class="mark-proposals-title">Sessions it will start</div>
      <ul>${proposals.map((each) => {
        const key = `proposal:${mark.seq}:${each.sessionId}`;
        const open = context.open.has(key);
        return html`
          <li class="mark-proposal state-${each.state}">
            <div class="mark-proposal-head">
              <strong>${each.title}</strong>
              <code>${homeShort(each.cwd)}</code>
              ${proposalHow(each.proposal)
                ? html`<span class="mark-proposal-why">${
                  proposalHow(each.proposal)
                }</span>`
                : nothing}
              <span class="mark-proposal-state">${stateOf[each.state]}</span>
              <button class="plain" aria-expanded="${open}"
                @click="${() => context.toggle(key)}">${open
                  ? "Hide brief ▾"
                  : "Brief ▸"}</button>
            </div>
            ${open
              ? html`<div class="start-brief">${
                markdown(each.brief, context.session.id)
              }</div>`
              : nothing}
          </li>
        `;
      })}</ul>
      ${decidable && held.length > 0
        ? html`<p class="mark-proposals-note muted">Approving starts ${count}
          in ${dirs.join(", ")}, ${
          held.every((each) => proposalOf(each.proposal).topLevel)
            ? "as sessions of your own"
            : held.some((each) => proposalOf(each.proposal).topLevel)
            ? "as children that report back or sessions of your own"
            : "as children that report back"
        }, never with wider permissions${
          outside.length > 0
            ? html`, and trusts ${
              outside.length === 1 ? "that directory's" : "those directories'"
            } own instructions, settings and hooks${
              outside.length < dirs.length
                ? html`
                  (${outside.join(", ")})
                `
                : nothing
            }`
            : nothing
        }. Pushing back declines
          ${held.length === 1 ? "it" : "them"}; the agent is told.</p>`
        : nothing}
    </section>
  `;
}

/** One mark: the pitch, the plan, or the user's own label. */
function markCard(
  mark: OverviewMark,
  context: OverviewContext,
  /** Opened from a stale mark's line: drawn muted, as history. */
  stale = false,
  /** One the user dismissed, opened from "N earlier". */
  dismissed = false,
): TemplateResult {
  const changesKey = `changes:${mark.seq}`;
  const showing = context.open.has(changesKey);
  const awaited = context.awaited === mark.seq;
  // A mark that proposes sessions still held is put to the user to decide,
  // whatever its label: its Approve is what starts them.
  const proposing = (mark.proposals ?? []).some((each) =>
    each.state === "held"
  );
  const pitch = mark.label === "pitch" || awaited || proposing;
  const decision = mark.decision;
  // A notes session's living draft: no decision, and what changed since the
  // user last looked.
  const draft = context.session.kind === "notes" && mark.label === DRAFT;
  const changed = draft && !stale && !dismissed && mark.previous !== null &&
    draftChanged(context.session.id, mark.seq);
  // Its words go as notes with an Approve, or as a push back: the button
  // pressed is the decision, and Approve never drops what is written.
  const box = markBox(
    mark,
    context.replyFiles(`mark:${context.session.id}:${mark.seq}`),
    (text, files) => context.pushBack(mark, text, files),
    (text, files) => context.approveWith(mark, text, files),
  );
  return html`
    <article
      class="ov-card mark ${draft
        ? "draft"
        : KNOWN_CARDS.has(mark.label)
        ? mark.label
        : "custom"} by-${mark.origin} said-by-${mark
        .author ?? "none"} ${stale ? "stale" : ""} ${awaited
        ? "decision-card awaiting"
        : ""}">
      ${awaited
        ? html`<header class="decision-label">Waits on your decision</header>`
        : nothing}
      <header>
        <span class="mark-label">${draft ? "working draft" : mark.label} v${mark
          .version}</span>
        ${changed
          ? html`<span class="draft-changed">changed since you looked</span>`
          : nothing}
        ${progressBadge(mark.progress)}
        <span class="muted">marked by ${mark.origin === "human"
          ? "you"
          : "the agent"} · ${turnsAgo(mark.turnsAgo)}${mark.author === "user"
          ? " · your words"
          : ""}</span>
        ${mark.previous
          ? html`
            <button
              class="plain"
              aria-expanded="${showing}"
              @click="${() => context.toggle(changesKey)}"
            >what changed since v${mark.previous.version} ${showing
              ? "▾"
              : "▸"}</button>
          `
          : nothing}
        ${copyButton(mark.text, "card-copy")}
        ${dismissed
          ? restoreButton(mark, context)
          : dismissButton(mark, context)}
      </header>
      ${stale
        ? html`<p class="stale-note muted">${staleNote(mark)}</p>`
        : nothing}
      ${reviewsLine(mark, context)}
      ${showing && mark.previous
        ? html`
          <div class="redline">
            ${redline(mark.previous.text, mark.text).map((part) =>
              html`<div class="${part.kind}">${markdown(part.text)}</div>`
            )}
          </div>
        `
        : draft && !stale && !dismissed && draftQuestions(mark.text)
        ? draftText(mark, draftQuestions(mark.text)!, context)
        : html`<div class="ov-text" data-comment-on="${
          mark.author ===
              "agent"
            ? mark.seq
            : ""
        }">${
          mark.progress?.at
            ? markdownWithProgress(mark.text, mark.progress, context.session.id)
            : markdown(mark.text, context.session.id)
        }</div>`}
      ${mark.progress?.note
        ? html`<p class="progress-note muted">${mark.progress.note}</p>`
        : nothing}
      ${proposalsBlock(
        mark,
        context,
        pitch && !stale && !dismissed && mark.decision?.verdict !== "approve",
      )}
      ${pitch && !stale
        ? html`
          <footer>
            ${decision
              ? html`<span class="decision ${decision.verdict}">${
                decision
                    .verdict === "approve"
                  ? "You approved this version"
                  : "You pushed back"
              }${
                decision.note ? html`: <q>${decision.note}</q>` : nothing
              }</span>`
              : nothing}
            ${decision?.verdict === "approve" ? nothing : html`
              <button
                class="primary"
                data-key="${awaited ? "y" : ""}"
                title="Approve this ${mark.label}${proposing
                  ? ", and start the sessions it lists"
                  : ""}${awaited ? " (y)" : ""}"
                ?disabled="${context.busy(`decide:${mark.seq}`)}"
                @click="${(event: Event) =>
                  approveWithDraft(event, box, () => context.approve(mark))}"
              >${proposing
                ? `Approve and start ${
                  (mark.proposals ?? []).filter((each) => each.state === "held")
                    .length
                }`
                : "Approve"}${awaited ? keycap("answer-yes") : nothing}</button>
            `}
          </footer>
          ${steerBox(box, context.busy(`decide:${mark.seq}`))}
        `
        : nothing}
    </article>
  `;
}

/**
 * A notes draft with its open questions drawn as chips: tapping one opens a
 * box under it, whose answer goes to the session as the user's message,
 * "Re: <question> — <answer>".
 */
function draftText(
  mark: OverviewMark,
  cut: NonNullable<ReturnType<typeof draftQuestions>>,
  context: OverviewContext,
): TemplateResult {
  const session = context.session.id;
  const text = (part: string) =>
    part.trim()
      ? html`<div class="ov-text" data-comment-on="${mark.seq}">${
        markdown(part, session)
      }</div>`
      : nothing;
  const keyOf = (index: number) => `question:${mark.seq}:${index}`;
  const opened = cut.questions.findIndex((_, index) =>
    context.open.has(keyOf(index))
  );
  return html`
    ${text(cut.before)}
    <div class="draft-questions">
      <div class="draft-questions-title">Open questions</div>
      <div class="question-chips">${cut.questions.map((question, index) =>
        html`
          <button
            class="question-chip ${index === opened ? "open" : ""}"
            aria-expanded="${index === opened}"
            title="Answer this question"
            @click="${() => {
              // One box at a time: opening one closes the other.
              if (opened >= 0 && opened !== index) {
                context.toggle(keyOf(opened));
              }
              context.toggle(keyOf(index));
            }}"
          >${inlineMarkdown(question)}</button>
        `
      )}</div>
      ${opened >= 0
        ? steerBox({
          placeholder: "Your answer…",
          main: true,
          send: "Answer",
          title: "Send your answer to this question",
          attach: context.replyFiles(`question:${session}:${mark.seq}`),
          run: async (answer, files) => {
            const sent = await context.answer(
              cut.questions[opened],
              answer,
              files,
            );
            if (sent) context.toggle(keyOf(opened));
            return sent;
          },
        }, context.busy(`answer:${session}`))
        : nothing}
    </div>
    ${text(cut.after)}
  `;
}

/**
 * The words the user kept from a notes session, oldest first, each with a
 * copy button and a way to take it off the list.
 */
function keepersSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const keepers = overview.keepers ?? [];
  if (keepers.length === 0) return nothing;
  const row = (keeper: OverviewKeeper) => {
    const key = `keeper:${keeper.seq}`;
    const open = context.open.has(key);
    // A whole message kept is clamped until opened.
    const long = keeper.text.split("\n").length > 5 ||
      keeper.text.length > 400;
    return html`
      <li class="keeper">
        <div class="keeper-text md ${long && !open
          ? "clamped"
          : ""}">${markdown(keeper.text, context.session.id)}</div>
        <div class="keeper-actions">
          ${long
            ? html`<button class="plain" @click="${() =>
              context.toggle(key)}">${open ? "Less" : "More"}</button>`
            : nothing}
          ${copyButton(keeper.text, "keeper-copy")}
          <button
            class="plain keeper-unkeep"
            aria-label="Unkeep"
            title="Take it off Keepers"
            ?disabled="${context.busy(`keep:${keeper.seq}`)}"
            @click="${() => context.unkeep(keeper.seq)}"
          >${icon("x")}</button>
        </div>
      </li>
    `;
  };
  return html`
    <section class="ov-keepers">
      <header>
        <h2>Keepers</h2>
        <span class="muted">${keepers.length}</span>
      </header>
      <ul>${keepers.map((keeper) => keyed(keeper.seq, row(keeper)))}</ul>
    </section>
  `;
}

/**
 * Words still arriving, drawn as markdown that only grows
 * (`streamableMarkdown`), and not kept in the render cache: each is drawn
 * once.
 */
function streamingMarkdown(text: string, session: string): TemplateResult {
  return html`<div class="md">${
    unsafeHTML(renderMarkdown(streamableMarkdown(text), false, session))
  }</div>`;
}

/**
 * The card the agent is writing: the chrome of the mark card it will settle
 * into, with the words as they stream and its actions held until the turn
 * ends, so the card fills in place and settles without moving.
 */
function writingCard(
  writing: WritingMark,
  context: OverviewContext,
): TemplateResult {
  const draft = context.session.kind === "notes" && writing.label === DRAFT;
  const label = draft ? "working draft" : writing.label;
  return html`
    <article
      class="ov-card mark writing ${draft
        ? "draft"
        : KNOWN_CARDS.has(writing.label)
        ? writing.label
        : "custom"} by-agent said-by-agent"
      aria-busy="true">
      ${writing.label === "pitch"
        ? html`
          <header
            class="decision-label writing-label">Being written · then waits on your decision</header>
        `
        : nothing}
      <header>
        <span class="mark-label">${label} v${writing.version}</span>
        <span class="muted writing-note">writing…</span>
      </header>
      <div class="ov-text">${writing.text.trim()
        ? streamingMarkdown(writing.text, context.session.id)
        : html`<p class="muted writing-empty">The agent is writing this ${label}…</p>`}</div>
      ${writing.label === "pitch"
        ? html`
          <footer class="writing-actions" inert>
            <button class="primary" disabled
              title="Waits for the agent to finish writing">Approve</button>
          </footer>
          <div class="writing-actions" inert>${steerBox({
            placeholder: "Push back: tell it what to change…",
            send: "Push back",
            title: "Waits for the agent to finish writing",
            attach: context.replyFiles(
              `mark:${context.session.id}:writing`,
            ),
            run: () => Promise.resolve(false),
          }, true)}</div>
        `
        : nothing}
    </article>
  `;
}

/**
 * The marks: those still open, whole (the pitch, then each other label,
 * newest first); then "N earlier ▸", which lists those closed one line each:
 * decided on, gone stale, or dismissed. Each line opens to its card.
 */
function markCards(
  overview: SessionOverview,
  context: OverviewContext,
  /**
   * The card the agent is writing: it takes the place its label's next
   * version will have, and the version it replaces is not drawn.
   */
  writing: WritingMark | null = null,
): TemplateResult | typeof nothing {
  const mine = (mark: OverviewMark) => mark.label !== writing?.label;
  const marks = markOrder(
    overview.marks.filter(mine),
    Date.now(),
    context.session.kind === "notes",
  );
  const open = marks.filter((each) => !each.settled);
  const closed = marks.filter((each) => each.settled);
  const dismissed = (overview.dismissed ?? []).filter(mine);
  // The newest mark goes first among those open, after a pitch (and in notes,
  // the living draft), which lead.
  const leading = writing
    ? writing.label === "pitch" ||
        (context.session.kind === "notes" && writing.label === DRAFT)
      ? 0
      : open.filter(({ mark }) =>
        mark.label === "pitch" ||
        (context.session.kind === "notes" && mark.label === DRAFT)
      ).length
    : 0;
  const openCards = open.map(({ mark }) =>
    keyed(mark.seq, markCard(mark, context))
  );
  if (writing) {
    openCards.splice(
      leading,
      0,
      keyed(`writing:${writing.request}`, writingCard(writing, context)),
    );
  }
  // With nothing open, the newest stays in view as its one line.
  const lifted = liftedMark(
    open.map((each) => each.mark),
    closed.map((each) => each.mark),
    dismissed,
  );
  const liftedEntry = closed.find((each) => each.mark === lifted);
  const earlier = closed.filter((each) => each !== liftedEntry);
  const count = earlier.length + dismissed.length;
  if (openCards.length === 0 && closed.length === 0 && count === 0) {
    return nothing;
  }
  const key = `earlier:${overview.sessionId}`;
  const showing = context.open.has(key);
  return html`<div class="ov-marks">${openCards}${
    liftedEntry
      ? keyed(
        liftedEntry.mark.seq,
        settledCard(liftedEntry.mark, liftedEntry.stale, context),
      )
      : nothing
  }${
    count > 0
      ? html`
        <button
          class="plain small flush ov-earlier"
          aria-expanded="${showing}"
          @click="${() => context.toggle(key)}"
        >${count} earlier ${showing ? "▾" : "▸"}</button>
        ${showing
          ? html`${
            earlier.map(({ mark, stale }) =>
              keyed(mark.seq, settledCard(mark, stale, context))
            )
          }${
            dismissed.map((mark) =>
              keyed(mark.seq, settledCard(mark, null, context, true))
            )
          }`
          : nothing}
      `
      : nothing
  }</div>`;
}

/** About eight lines: longer replies are clamped until opened. */
const LONG_REPLY_LINES = 8;
const LONG_REPLY_CHARS = 700;

/**
 * What a turn said before its final message, oldest first, so nothing it
 * said is left off its card. One that says more than the final message is
 * likely the turn's real answer (the final one a line about a tool it then
 * called): it shows as the final message does. Any other is folded to its
 * first lines until opened.
 */
function earlierWords(
  earlier: OverviewWords[] | undefined,
  final: string,
  context: OverviewContext,
): unknown {
  if (!earlier?.length) return nothing;
  return html`<div class="said-before">${
    earlier.map((each) => {
      const key = `earlier:${each.seq}`;
      const open = context.open.has(key);
      const main = each.text.length > final.length;
      const long = main
        ? each.text.split("\n").length > LONG_REPLY_LINES ||
          each.text.length > LONG_REPLY_CHARS
        : each.text.split("\n").length > 2 || each.text.length > 160;
      return html`
        <div class="said-before-words ${main ? "main" : ""} ${long && !open
          ? "clamped"
          : ""}">
          <div class="ov-text" data-comment-on="reply" data-reply="${each
            .seq}">${markdown(each.text, context.session.id)}</div>
          ${long
            ? html`<button class="plain more" @click="${() =>
              context.toggle(key)}">${open ? "Less" : "More"}</button>`
            : nothing}
        </div>
      `;
    })
  }</div>`;
}

/**
 * What the agent said beside its answers (`overviewLayout`): the newest
 * turn's words, and before them the unread ones of turns the user did not
 * prompt, folded into one line until asked for.
 */
function replyCards(
  replies: ShownReply[],
  earlierUnread: number,
  previous: boolean,
  context: OverviewContext,
): unknown {
  // The running turn's words so far, the newest finished turn's, and before
  // them the older unread ones.
  const running = replies.at(-1)?.running ? replies.at(-1) : undefined;
  const ended = running ? replies.slice(0, -1) : replies;
  const newest = ended.at(-1);
  const older = ended.slice(0, -1);
  const count = older.length + earlierUnread;
  const open = context.open.has("replies:earlier");
  return html`
    ${count > 0
      ? html`
        <button class="plain small answers-earlier replies-earlier"
          aria-expanded="${open}"
          title="What it said in turns you did not start, and have not read"
          @click="${() => context.toggle("replies:earlier")}">${open
            ? "Hide earlier unread replies"
            : `+${count} earlier unread ${
              count === 1 ? "reply" : "replies"
            }`}</button>
      `
      : nothing}
    ${open && earlierUnread > 0
      ? html`<p class="muted replies-older">${earlierUnread} older: in Chat.</p>`
      : nothing}
    ${open ? older.map((each) => replyCard(each, context)) : nothing}
    ${newest ? replyCard(newest, context, previous) : nothing}
    ${running ? replyCard(running, context) : nothing}
  `;
}

function replyCard(
  reply: ShownReply,
  context: OverviewContext,
  /**
   * It is the turn before's last word and a new turn runs: folded to its
   * header, which says so, until opened.
   */
  previous = false,
): TemplateResult {
  const key = `reply:${reply.seq}`;
  const open = context.open.has(key);
  if (previous) {
    const shut = !context.open.has(`${key}:previous`);
    const at = reply.at ?? null;
    return html`
      <article class="ov-card latest previous ${shut ? "shut" : ""}">
        <header>
          <button class="plain fold" aria-expanded="${!shut}" @click="${() =>
            context.toggle(`${key}:previous`)}">
            <span class="mark-label unmarked">latest reply</span>
            <span class="muted">from the previous turn${at
              ? html`
                · ${ago(at)}
              `
              : nothing}</span>
            <span class="chev">${shut ? "▸" : "▾"}</span>
          </button>
        </header>
        ${shut ? nothing : html`
          ${earlierWords(reply.earlier, reply.text, context)}
          <div class="ov-text" data-comment-on="reply"
            data-reply="${reply
              .seq}">${markdown(reply.text, context.session.id)}</div>
        `}
      </article>
    `;
  }
  // A question session's answer is the work: shown whole.
  const answer = context.session.kind === "question";
  // A sub-agent's final message went to its parent: a report, not for the
  // user to answer.
  const reportedTo = reply.reportedTo;
  const long = !answer &&
    (reply.text.split("\n").length > LONG_REPLY_LINES ||
      reply.text.length > LONG_REPLY_CHARS);
  const unread = reply.unread === true && reply.end > 0;
  return html`
    <article class="ov-card latest ${reply.streaming
      ? "streaming"
      : ""} ${answer ? "answer" : ""} ${unread ? "unread" : ""}"
      data-reply-end="${unread ? reply.end : nothing}">
      <header>
        <span class="mark-label unmarked">${reply.streaming
          ? answer ? "answering" : "replying"
          : reply.running
          ? "so far"
          : answer
          ? "answer"
          : reportedTo
          ? "report"
          : unread
          ? "unread reply"
          : "latest reply"}</span>
        ${reportedTo && !reply.streaming && !answer
          ? html`<span class="muted reported-to">to <a href="${
            placeHash(
              reportedTo.sessionId,
            )
          }">${
            context.sessions.get(reportedTo.sessionId)?.title ??
              reportedTo.title
          }</a></span>`
          : nothing}
        ${reply.turnsAgo !== undefined && !reply.running
          ? html`<span class="muted">${turnsAgo(reply.turnsAgo)}</span>`
          : nothing}
        ${reply.streaming ? nothing : copyButton(reply.text, "card-copy")}
        ${unread
          ? html`
            <button class="plain mark-dismiss" aria-label="Mark as read"
              title="Read: it leaves the overview once a newer reply comes"
              @click="${() => context.ackAnswer(reply.end)}">${icon(
                "check",
              )}</button>
          `
          : nothing}
      </header>
      ${earlierWords(reply.earlier, reply.text, context)}
      ${reply.streaming
        ? html`<div class="ov-text streaming-text ${long ? "clamped" : ""}">${
          streamingMarkdown(reply.text, context.session.id)
        }</div>`
        : html`
          <div class="ov-text ${long && !open ? "clamped" : ""}"
            data-comment-on="reply" data-reply="${reply.seq}">${markdown(
              reply.text,
              context.session.id,
            )}</div>
        `}
      ${long && !reply.streaming
        ? html`<button class="plain more" @click="${() =>
          context.toggle(key)}">${open ? "Less" : "More"}</button>`
        : nothing}
    </article>
  `;
}

/** What the page holds of a session's answer history. */
export interface AnswerPagerState {
  /** Past answers loaded, by their place in the whole history, from 0. */
  entries: Map<number, AnswerHistoryEntry>;
  total: number;
  /** The place shown; null until the first page comes. */
  at: number | null;
  loading: boolean;
}

/** The overview's pager through past answers, open or not. */
export interface AnswerPager {
  /** The place shown; null when closed or not yet loaded. */
  at: number | null;
  total: number;
  entry: AnswerHistoryEntry | null;
  loading: boolean;
  show: () => void;
  close: () => void;
  go: (index: number) => void;
}

/**
 * Every past answer, one at a time, back to the session's first: what the
 * user typed and what the agent answered, acknowledged or not. Opened from
 * the answers' head even when none is open; ‹ is older, › newer.
 */
function answerPagerCard(context: OverviewContext): TemplateResult {
  const pager = context.pager;
  const at = pager.at;
  const entry = pager.entry;
  const key = `answer-past:${entry?.end ?? "none"}`;
  const open = context.open.has(key);
  const text = entry?.text ?? "";
  const long = text.split("\n").length > LONG_REPLY_LINES ||
    text.length > LONG_REPLY_CHARS;
  return html`
    <article class="ov-card answer-history">
      <header>
        <span class="mark-label">past answers</span>
        <button class="plain" aria-label="Older answer" title="Older"
          ?disabled="${at === null || at <= 0}"
          @click="${() => at !== null && pager.go(at - 1)}">‹</button>
        <span class="answer-history-place">${at === null
          ? "…"
          : `${at + 1} of ${pager.total}`}</span>
        <button class="plain" aria-label="Newer answer" title="Newer"
          ?disabled="${at === null || at >= pager.total - 1}"
          @click="${() => at !== null && pager.go(at + 1)}">›</button>
        ${entry?.open
          ? html`<span class="muted">not acknowledged</span>`
          : nothing}
        ${entry?.at
          ? html`<span class="muted">${ago(entry.at)}</span>`
          : nothing}
        <button class="plain mark-dismiss" aria-label="Close past answers"
          title="Close" @click="${pager.close}">${icon("x")}</button>
      </header>
      ${!entry
        ? html`<p class="muted">${
          pager.loading ? "Loading…" : "No answers yet."
        }</p>`
        : html`
          <div class="answer-history-asked">
            <span class="muted">You asked</span>
            ${entry.asked.map((asked) =>
              html`<div class="ov-text">${
                markdown(
                  asked || "(no words)",
                  context.session.id,
                )
              }</div>`
            )}
          </div>
          <div class="ov-text ${long && !open ? "clamped" : ""}">${entry.text
            ? markdown(entry.text, context.session.id)
            : html`<span class="muted">It said nothing.</span>`}</div>
          ${long
            ? html`<button class="plain more" @click="${() =>
              context.toggle(key)}">${open ? "Less" : "More"}</button>`
            : nothing}
        `}
    </article>
  `;
}

/**
 * The answers to what the user typed, oldest first, so they read in order:
 * each kept until they say they have it, whatever later turns have said
 * since. With two or more, Got all takes every one off at once.
 */
function answerCards(
  answers: OverviewAnswer[],
  answered: number,
  context: OverviewContext,
): TemplateResult {
  const seen = context.seen ?? new Set<number>();
  const open = answers.filter((each) => !seen.has(each.end));
  const newest = open.at(-1);
  const paging = context.pager.at !== null || context.pager.loading;
  // At most the newest few cards (seen ones count, so acknowledging one by
  // looking does not pull an older one up); any more fold into one line.
  const earlierOpen = context.open.has("answers:earlier");
  const hidden = earlierOpen
    ? new Set<number>()
    : new Set(answers.slice(0, -MAX_ANSWER_CARDS).map((each) => each.end));
  const shown = answers.filter((each) => !hidden.has(each.end));
  const firstOpen = shown.find((each) => !seen.has(each.end));
  return html`
    ${open.length > 1 || (answered > 0 && !paging)
      ? html`<div class="answers-head">${
        open.length > 1
          ? html`
            <span class="muted">${open.length} answers</span>
            <button class="plain answers-ack-all"
              title="Got all: take every answer off the overview"
              ?disabled="${context.busy("ack-answer:all")}"
              @click="${() => context.ackAnswer(newest!.end, true)}"
            >${icon("check")} Got all</button>
          `
          : nothing
      }${
        answered > 0 && !paging
          ? html`
            <button class="plain answers-past"
              title="Page through every answer, back to the first"
              @click="${context.pager.show}">Past answers (${answered})</button>
          `
          : nothing
      }</div>`
      : nothing}
    ${paging ? answerPagerCard(context) : nothing}
    ${hidden.size > 0 || (earlierOpen && answers.length > MAX_ANSWER_CARDS)
      ? html`
        <button class="plain small answers-earlier"
          aria-expanded="${earlierOpen}"
          @click="${() => context.toggle("answers:earlier")}">${earlierOpen
            ? "Hide earlier answers"
            : `+${hidden.size} earlier answer${
              hidden.size === 1 ? "" : "s"
            }`}</button>
      `
      : nothing}
    ${shown.map((answer) =>
      answerCard(answer, context, answer === firstOpen, seen.has(answer.end))
    )}
  `;
}

/** Open answer cards shown at once; any older fold into "+N earlier". */
const MAX_ANSWER_CARDS = 3;

/**
 * The answer to what the user typed, kept until they say they have it,
 * whatever later turns (wakes, watchers, other sessions) have said since.
 * Folds to its header; a long one is clamped as the latest reply is. Got it
 * is the card's main act; the oldest card's carries the key.
 */
function answerCard(
  answer: OverviewAnswer,
  context: OverviewContext,
  oldest: boolean,
  seen = false,
): TemplateResult {
  const key = `answer:${answer.end}`;
  const folded = context.open.has(`${key}:fold`);
  const open = context.open.has(key);
  // A question session's answer is the work: shown whole.
  const long = context.session.kind !== "question" &&
    (answer.text.split("\n").length > LONG_REPLY_LINES ||
      answer.text.length > LONG_REPLY_CHARS);
  const ack = () =>
    seen ? context.dropSeen?.(answer.end) : context.ackAnswer(answer.end);
  // Its last words asking stand as an "Asks you" card already, with a box
  // of their own: this one is for an answer later turns have passed.
  const asksCard = context.session.asks && !context.session.awaits;
  // The user has typed since it asked: its question is answered, and a box
  // to answer it again would read as asked now.
  const repliedSince = (context.said?.seq ?? 0) > answer.seq;
  return html`
    <article
      class="ov-card latest answer answer-card ${folded
        ? "folded"
        : ""} ${answer.flagged ? "" : "quiet"} ${seen ? "seen" : ""}"
      data-answer-end="${answer.end}">
      <header>
        <button
          class="plain flush answer-fold"
          aria-expanded="${!folded}"
          title="${folded ? "Show the answer" : "Fold the answer"}"
          @click="${() => context.toggle(`${key}:fold`)}"
        >
          <span class="mark-label">${answer.flagged
            ? html`
              ${icon("bell-filled")}
            `
            : ""}answer to</span>
          <span class="answer-asked">${answer.asked || "your message"}</span>
        </button>
        <span class="muted">${ago(answer.at)}</span>
        ${copyButton(answer.text, "card-copy")}
        ${seen
          ? html`
            <span class="muted answer-seen"
              title="You have seen it: it goes when you leave">seen</span>
          `
          : html`
            <button class="primary small answer-ack"
              title="${oldest
                ? tip("Got it: take it off the overview", "ack-answer")
                : "Got it: take it off the overview"}"
              ?disabled="${context.busy(`ack-answer:${answer.end}`)}"
              @click="${ack}">Got it${oldest
                ? keycap("ack-answer")
                : nothing}</button>
          `}
        <button class="plain mark-dismiss" aria-label="Dismiss the answer"
          title="Dismiss" @click="${ack}">${icon("x")}</button>
      </header>
      ${folded ? nothing : html`
        ${earlierWords(answer.earlier, answer.text, context)}
        <div class="ov-text ${long && !open ? "clamped" : ""}"
          data-comment-on="reply" data-reply="${answer.seq}">${markdown(
            answer.text,
            context.session.id,
          )}</div>
        ${long
          ? html`<button class="plain more" @click="${() =>
            context.toggle(key)}">${open ? "Less" : "More"}</button>`
          : nothing}
        ${answer.asks && !asksCard && !repliedSince
          ? html`<div class="answer-reply">${
            steerBox({
              placeholder: "Your answer…",
              send: "Answer",
              title: "Send your answer as your message to it",
              attach: context.replyFiles(
                `answer:${context.session.id}:${answer.end}`,
              ),
              // Answering it is having read it: the card goes.
              run: async (text, files) => {
                const sent = await context.say(text, files);
                if (sent) context.ackAnswer(answer.end);
                return sent;
              },
            }, context.busy(`reply:${context.session.id}`))
          }</div>`
          : nothing}
      `}
    </article>
  `;
}

/** One assumption: the agent's words, and where it stands. */
function assumptionRow(
  assumption: OverviewAssumption,
  context: OverviewContext,
): TemplateResult {
  const busy = context.busy(`assume:${assumption.id}`);
  const settled = assumption.settled;
  const insteadKey = `assume:instead:${context.session.id}:${assumption.id}`;
  // A seen one can still be locked or rejected, as an open one can.
  const settleable = assumption.state === "open" ||
    assumption.state === "acknowledged";
  const correcting = settleable && context.open.has(insteadKey);
  const files = context.replyFiles(
    `assume:${context.session.id}:${assumption.id}`,
  );
  const send = async (event: Event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const words = String(new FormData(form).get("instead") ?? "").trim();
    // Left empty, it rejects with nothing more said.
    const sent = await sendAttached(
      words,
      files.into,
      (attached) => context.reject(assumption, words, attached),
      true,
    );
    if (sent === "sent" && context.open.has(insteadKey)) {
      context.toggle(insteadKey);
    }
  };
  return html`
    <li class="assumption ${assumption.state}">
      <span class="assumption-id">${assumption.id}</span>
      <span class="assumption-text">${inlineMarkdown(assumption.text)}</span>
      ${settleable && !correcting
        ? html`
          ${assumption.state === "acknowledged"
            ? html`<span class="muted assumption-state">seen · no
              opinion</span>`
            : nothing}
          <span class="assumption-actions">
            <button
              title="Lock it: the agent is told to hold to it, and cannot replace it"
              aria-label="Lock ${assumption.id}"
              ?disabled="${busy}"
              @click="${() => context.lock(assumption)}"
            >${icon("lock")} Lock it</button>
            <button
              title="Reject it and say what you want instead: the agent is told at once"
              aria-label="Reject ${assumption.id} and say what instead"
              ?disabled="${busy}"
              @click="${() => {
                context.toggle(insteadKey);
                // Drawn on the next update; then the words go there.
                setTimeout(() => document.getElementById(insteadKey)?.focus());
              }}"
            >No, instead…</button>
            ${assumption.state === "open"
              ? html`
                <button
                  class="plain"
                  title="Seen, no opinion: it stops counting as open, and the agent is told nothing. You can still lock or reject it later."
                  aria-label="Mark ${assumption.id} seen, with no opinion"
                  ?disabled="${busy}"
                  @click="${() => context.acknowledge(assumption)}"
                >Seen</button>
              `
              : nothing}
          </span>
        `
        : settleable
        ? nothing
        : assumption.state === "locked"
        ? html`
          <span class="muted assumption-state">${icon(
            "lock",
          )} locked · the agent holds
            to it</span>
          <button class="plain small assumption-claim"
            @click="${() =>
              context.claim(assumption)}">Make it a claim…</button>
        `
        : html`
          <span class="muted assumption-state">${assumption.state ===
              "superseded"
            ? `replaced by ${assumption.supersededBy}${
              settled?.verdict === "reject" ? " after you rejected it" : ""
            }`
            : settled?.note
            ? "rejected · you told the agent:"
            : "rejected · the agent was told"}</span>
        `}
      ${settled?.verdict === "reject" && settled.note
        ? html`<q class="assumption-note">${settled.note}</q>`
        : nothing}
      ${correcting
        ? html`
          <form
            class="assumption-instead"
            @submit="${send}"
            @dragover="${dropTarget}"
            @drop="${(event: DragEvent) => dropped(event, files)}"
          >
            ${attachedList(files.into)}
            <textarea
              id="${insteadKey}"
              name="instead"
              rows="2"
              aria-label="What ${assumption.id} should be instead"
              placeholder="What should it be instead?"
              ?disabled="${busy}"
              @paste="${(event: ClipboardEvent) => pasted(event, files)}"
              @keydown="${(event: KeyboardEvent) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  context.toggle(insteadKey);
                } else if (
                  event.key === "Enter" && (event.metaKey || event.ctrlKey)
                ) {
                  event.preventDefault();
                  (event.currentTarget as HTMLTextAreaElement).form
                    ?.requestSubmit();
                }
              }}"
            ></textarea>
            <span class="assumption-instead-actions">
              ${attachButton(files)}
              <button type="submit" ?disabled="${busy}">Reject and send</button>
              <button type="button" class="plain" @click="${() =>
                context.toggle(insteadKey)}">Cancel</button>
              <span class="muted">The agent is told you rejected
                ${assumption.id}, with your words. Left empty, only that.
                <span class="keys-hint">⌘↩ sends · Esc cancels</span></span>
            </span>
          </form>
        `
        : nothing}
    </li>
  `;
}

/**
 * The judgement calls the agent noted: the open ones to settle, the locked
 * and the rest a tap away. Only when the session has any.
 */
function assumptionsSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const all = overview.assumptions ?? [];
  if (all.length === 0) return nothing;
  const open = all.filter((each) => each.state === "open");
  const locked = all.filter((each) => each.state === "locked");
  const rest = all.filter((each) =>
    each.state === "rejected" || each.state === "superseded"
  );
  const seen = all.filter((each) => each.state === "acknowledged");
  const lockedKey = `assumptions:locked:${overview.sessionId}`;
  const seenKey = `assumptions:seen:${overview.sessionId}`;
  const restKey = `assumptions:rest:${overview.sessionId}`;
  const counts = [
    locked.length > 0 ? `${locked.length} locked` : "",
    open.length > 0 ? `${open.length} open` : "",
    seen.length > 0 ? `${seen.length} seen` : "",
    rest.length > 0 ? `${rest.length} set aside` : "",
  ].filter(Boolean).join(" · ");
  const fold = (
    key: string,
    label: string,
    list: OverviewAssumption[],
  ) =>
    list.length === 0 ? nothing : html`
      <button
        class="plain small assumption-fold"
        aria-expanded="${context.open.has(key)}"
        @click="${() => context.toggle(key)}"
      >${label} (${list.length}) ${context.open.has(key) ? "▾" : "▸"}</button>
      ${context.open.has(key)
        ? html`<ul class="assumptions">${
          list.map((each) => assumptionRow(each, context))
        }</ul>`
        : nothing}
    `;
  return html`
    <section class="ov-assumptions">
      <header>
        <h2>Assumptions</h2>
        <span class="muted">${locked.length > 0
          ? html`
            ${icon("lock")}
          `
          : nothing}${counts}</span>
      </header>
      <p class="muted assumption-whose">The agent's judgement calls, in its
        words.</p>
      ${open.length > 0
        ? html`<ul class="assumptions">${
          open.map((each) => assumptionRow(each, context))
        }</ul>`
        : nothing}
      ${fold(lockedKey, "Locked", locked)}
      ${fold(seenKey, "Seen", seen)}
      ${fold(restKey, "Rejected or replaced", rest)}
    </section>
  `;
}

/**
 * What each session below was last seen doing, so a row keeps showing it
 * between one command and the next instead of flicking back to "working".
 */
const lastActivity = new Map<string, { text: string; at: number }>();
/** How long a finished command is still shown while the session works on. */
const ACTIVITY_HOLD_MS = 30_000;
/** How long a new activity counts as just happened, for its soft cue. */
const ACTIVITY_FRESH_MS = 4_000;

/**
 * A session's activity, quietly: muted text that fades in when it changes,
 * held between commands, with a soft cue while it is new.
 */
function activityView(
  sessionId: string,
  activity: string | null,
  fallback: string,
  working: boolean,
): TemplateResult {
  const now = Date.now();
  const seen = lastActivity.get(sessionId);
  if (activity && seen?.text !== activity) {
    lastActivity.set(sessionId, { text: activity, at: now });
  }
  const held = lastActivity.get(sessionId);
  const text = activity ??
    (working && held && now - held.at < ACTIVITY_HOLD_MS ? held.text : null);
  if (!working) lastActivity.delete(sessionId);
  const shown = text ?? fallback;
  const fresh = !!text && !!held && now - held.at < ACTIVITY_FRESH_MS;
  const span = html`
    <span class="activity ${fresh ? "fresh" : ""}"
      title="${shown}">${shown}</span>
  `;
  return html`${keyed(shown, span)}`;
}

function memberRow(
  member: OverviewMember,
  context: OverviewContext,
): TemplateResult {
  const landing = context.landing?.members.find((each) =>
    each.sessionId === member.sessionId
  );
  const failed = member.status === "error";
  const key = `report:${member.sessionId}`;
  const open = failed || context.open.has(key);
  const record = context.sessions.get(member.sessionId);
  const native = record?.subagents.filter((agent) => !agent.cleared) ?? [];
  const running = native.filter((agent) => agent.state === "running").length;
  const label = landingLabel(landing);
  // The lifecycle line says what the landing and pull badges would.
  const staged = (landing?.lifecycle?.length ?? 0) > 0;
  return html`
    <li class="member ${member.status} ${member.archived ? "archived" : ""}"
      style="--depth: ${member.depth - 1}">
      <div class="member-line">
        <span class="dot ${member.status}"></span>
        <a href="${placeHash(member.sessionId)}" title="${member.goal
          ? `Goal: ${plainInline(member.goal)}`
          : nothing}">${member.title}</a>
        ${activityView(
          member.sessionId,
          member.activity,
          member.status === "working"
            ? "working"
            : member.archived
            ? "archived"
            : member.status === "idle"
            ? "done"
            : member.status,
          member.status === "working",
        )}
        ${native.length > 0
          ? html`<span class="muted">· ${native.length} sub-agent${
            native
                .length === 1
              ? ""
              : "s"
          }${running ? `, ${running} running` : ""}</span>`
          : nothing}
        ${staged
          ? nothing
          : label
          ? html`<span class="badge landing ${landing!.state}">${label}</span>`
          : nothing}
        ${(staged ? [] : landing?.pulls ?? []).slice(0, 2).map((pull) =>
          html`
            <a class="badge pull ${pull.state}" href="${pull.url}"
              target="_blank" rel="noopener"
              title="${pull.title}">#${pull
                .number} ${pullBadges(pull)[0]?.label ?? pull.state}</a>
          `
        )}
      </div>
      ${lifecycleStrip(landing, true)}
      ${failed && member.statusDetail
        ? html`<div class="member-error">${member.statusDetail}</div>`
        : nothing}
      ${member.report
        ? open
          ? html`
            <div class="member-report">
              ${copyButton(member.report.text, "msg-corner")}
              ${member.goal
                ? html`<p class="member-goal muted">Goal: ${
                  inlineMarkdown(member.goal)
                }</p>`
                : nothing}
              ${markdown(member.report.text, member.sessionId)}
              ${failed ? nothing : html`
                <button class="plain" @click="${() => context.toggle(key)}">
                  Less
                </button>
              `}
            </div>
          `
          : html`
            <button class="plain member-gist" @click="${() =>
              context.toggle(key)}">${busGist(member.report.text)}</button>
          `
        : member.goal
        // No report to open: the goal is what the row has to say.
        ? html`<p class="member-goal muted">Goal: ${
          inlineMarkdown(member.goal)
        }</p>`
        : nothing}
    </li>
  `;
}

/** Whether a native sub-agent has ended well, and so folds. */
function settledAgent(agent: SubagentSummary): boolean {
  return agent.state === "done" || agent.state === "stopped";
}

/** The session's own sub-agents, the provider's, beside the bus children. */
function nativeRows(
  agents: SubagentSummary[],
  session: SessionRecord,
): TemplateResult | typeof nothing {
  if (agents.length === 0) return nothing;
  return html`${
    agents.map((agent) =>
      html`
        <li class="member native ${agent.state}" style="--depth: 0">
          <div class="member-line">
            <span class="dot ${agent.state === "running"
              ? "working"
              : agent.state === "failed"
              ? "error"
              : "idle"}"></span>
            <a href="${placeHash(session.id, agent.id)}">${agent.description ||
              "sub-agent"}</a>
            <span class="muted">${agent.state} · inside this session</span>
          </div>
        </li>
      `
    )
  }`;
}

/** The colour of a pull request's dot, by its checks. */
const PULL_DOT: Record<PullSummary["checks"], string> = {
  failing: "error",
  pending: "waiting",
  passing: "passing",
  none: "idle",
};

/** One of the session's own open pull requests, with its checks and review. */
function pullRow(pull: PullSummary): TemplateResult {
  return html`
    <li class="member pull-row" style="--depth: 0">
      <div class="member-line">
        <span class="dot ${PULL_DOT[pull.checks] ?? "idle"}"></span>
        <a href="${pull.url}" target="_blank" rel="noopener"
          title="${pull.title}">${pull.repo}#${pull.number}</a>
        <span class="pull-title muted">${pull.title}</span>
        ${pullBadges(pull).map((badge) =>
          html`<span class="badge ${badge.tone}" title="${badge.title}">${badge.label}</span>`
        )}
      </div>
    </li>
  `;
}

function workSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const { session } = context;
  const own = context.landing?.members.find((each) =>
    each.sessionId === session.id
  );
  const ownLabel = landingLabel(own);
  const native = session.subagents.filter((agent) => !agent.cleared);
  const pulls = openPulls(context.landing, session.id);
  if (
    overview.members.length === 0 && native.length === 0 && !ownLabel &&
    pulls.length === 0
  ) {
    return nothing;
  }
  const summary = landingSummary(context.landing);
  const foldKey = "work-done";
  const showDone = context.open.has(foldKey);
  const folded = foldedMembers(overview.members);
  const settled = native.filter(settledAgent);
  const doneCount = folded.size + settled.length;
  const members = showDone
    ? overview.members
    : overview.members.filter((member) => !folded.has(member.sessionId));
  const agents = showDone
    ? native
    : native.filter((agent) => !settledAgent(agent));
  return html`
    <section class="ov-work">
      <header>
        <h2>Work</h2>
        <span class="muted">${overview.members.length > 0
          ? `${overview.members.length} session${
            overview.members.length === 1 ? "" : "s"
          } below`
          : ""}${summary ? ` · ${summary}` : ""}</span>
        ${session.kind === "notes" ? nothing : html`
          <button
            class="plain"
            title="Look up commits and pull requests again"
            ?disabled="${context.landingPending}"
            @click="${context.refreshLanding}"
          >${context.landingPending ? "Checking…" : "Refresh"}</button>
        `}
      </header>
      ${ownLabel
        ? html`<p class="muted">This session's own work: ${ownLabel}${
          own!
              .branch
            ? ` on ${own!.branch}`
            : ""
        }.</p>`
        : nothing}
      <ul class="members">
        ${pulls.map(pullRow)}
        ${members.map((member) => memberRow(member, context))}
        ${nativeRows(agents, session)}
      </ul>
      ${doneCount > 0
        ? html`
          <button
            class="plain show-done"
            aria-expanded="${showDone}"
            title="${showDone
              ? "Hide"
              : "Show"} the archived sessions and the sub-agents that are done"
            @click="${() => context.toggle(foldKey)}"
          >${doneCount} done ${showDone ? "▾" : "▸"}</button>
        `
        : nothing}
    </section>
  `;
}

/** What waits on the user here and below; each item links to its session. */
function needsSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const { session } = context;
  const family = [
    session.id,
    ...overview.members.filter((member) => !member.archived).map((member) =>
      member.sessionId
    ),
  ];
  const title = (id: string) => context.sessions.get(id)?.title ?? id;
  const where = (id: string) =>
    id === session.id
      ? nothing
      : html`<a class="home" href="${placeHash(id)}">in ${title(id)} ↗</a>`;
  const held = family.flatMap((id) =>
    context.held(id).map((act) => ({ id, act }))
  );
  const asks = family.slice(1).filter((id) => context.sessions.get(id)?.asks);
  // A change here or below broke: the card Needs you sends the user to,
  // until Done. Good news is no need: the lifecycle lines say it.
  const notices = family.flatMap((id) => {
    const notice = context.sessions.get(id)?.lifecycle;
    return notice && lifecycleNeedsYou(notice) ? [{ id, notice }] : [];
  });
  const items = [
    ...notices.map(({ id, notice }) =>
      html`<div class="need lifecycle-need">
        <span class="lifecycle-notice failed"
        >${id === session.id ? "" : `${title(id)}: `}${notice.text}</span>.
        ${where(id)}
        <button
          class="plain"
          title="Take it off Needs you"
          ?disabled="${context.busy(`read:${id}`)}"
          @click="${() => context.dismissLifecycle(id)}"
        >Done</button>
      </div>`
    ),
    ...held.map(({ id, act }) =>
      html`<div class="need held-need">${where(id)}${
        context.heldCard(act)
      }</div>`
    ),
    ...asks.map((id) =>
      html`<div class="need">${title(id)}: ${
        asksLabel(context.sessions.get(id)!)
      }. ${where(id)}</div>`
    ),
    ...overview.needs.map((need) => {
      switch (need.kind) {
        case "parked":
          return html`
            <div class="need">
              The sub-agents have used their turns and are paused until you
              let them go on. ${where(need.sessionId)}
              <button
                ?disabled="${context.busy(`refill:${need.sessionId}`)}"
                @click="${() => context.refill(need.sessionId)}"
              >Let them go on</button>
            </div>
          `;
        case "burn": {
          const busy = context.busy(`burn:${need.sessionId}`);
          const answered = context.burnAnswered(
            need.sessionId,
            need.flag.detail,
          );
          const redirect = need.flag.redirect;
          const titles = (list: { title: string }[]) =>
            list.map((one) => one.title).join(", ");
          // Polling is met with a wait, not a hold: offered first.
          const redirectButton = redirect && redirect.pending.length > 0
            ? html`
              <button
                ?disabled="${busy}"
                title="Tells ${titles(
                  redirect
                    .pending,
                )} to stop polling and park on helm's wait${redirect
                    .waitFor
                  ? ` (${redirect.waitFor})`
                  : ""}, and carry on with the rest of their work${need.flag
                    .throttled
                  ? "; lifts the throttle"
                  : ""}"
                @click="${() => context.redirectBurn(need.sessionId)}"
              >Redirect to wait</button>
            `
            : nothing;
          return html`
            <div class="need burn">
              ${need.flag.throttled
                ? need.flag.auto
                  ? html`<strong>Throttled by helm:</strong> burning very fast.`
                  : html`<strong>Throttled:</strong> you held it for burning fast.`
                : html`<strong>Burning fast.</strong>`} ${need.flag.detail}.
              ${need.flag.throttled
                ? "Its sub-agents' spawns and messages are held."
                : nothing} ${where(need.sessionId)} ${redirect &&
                  redirect.done.length > 0
                ? html`
                  <div class="muted"
                    role="status">${redirect.by ===
                        "user"
                      ? "Redirected"
                      : "helm redirected"} ${titles(
                        redirect.done,
                      )} from polling to helm's wait; the rest of their work goes on.</div>
                `
                : redirect && redirect.pending.length > 0
                ? html`
                  <div
                    class="muted">Found polling: ${titles(
                      redirect.pending,
                    )}. Redirect to wait tells them to park on helm's wait instead, and carry on.</div>
                `
                : nothing}
              <div class="burn-actions">${need.flag.throttled
                ? html`
                  ${redirectButton}
                  <button
                    ?disabled="${context.busy(`refill:${need.sessionId}`)}"
                    title="Lets its spawns and messages pass again, and carries on any session helm stopped"
                    @click="${() => context.refill(need.sessionId)}"
                  >Let it continue</button>
                `
                : answered
                ? html`<span class="muted" role="status">${
                  answered ===
                      "throttled"
                    ? "Throttling…"
                    : "Dismissed: not flagged again for an hour."
                }</span>`
                : html`
                  ${redirectButton}
                  <button
                    ?disabled="${busy}"
                    title="Holds its sub-agents' spawns and messages until you let it continue"
                    @click="${() =>
                      context.answerBurn(
                        need.sessionId,
                        need.flag.detail,
                        true,
                      )}"
                  >Throttle</button>
                  <button
                    ?disabled="${busy}"
                    title="Clears the flag and starts nothing: the sessions go on as they are"
                    @click="${() =>
                      context.answerBurn(
                        need.sessionId,
                        need.flag.detail,
                        false,
                      )}"
                  >Dismiss</button>
                `}</div>
            </div>
          `;
        }
        case "failed":
          return html`
            <div class="need failed">
              ${need.title} stopped with an error${need.detail
                ? html`: <span class="muted">${need.detail}</span>`
                : nothing}. ${where(need.sessionId)}
            </div>
          `;
        case "decide":
          return html`
            <div class="need">
              ${need.title}'s ${need.label} v${need.version} waits for your
              decision. ${where(need.sessionId)}
            </div>
          `;
      }
    }),
  ];
  if (items.length === 0) return nothing;
  return html`
    <section class="ov-needs">
      <h2>Needs you</h2>
      ${items}
    </section>
  `;
}

/** Who wrote a version of the goal, as its card says it. */
function goalBy(origin: "agent" | "human", updated: boolean): string {
  return origin === "human"
    ? "set by you"
    : updated
    ? "updated by the agent"
    : "set by the agent";
}

/**
 * The goal, at the very top: a short quiet paragraph, always shown, which
 * the user can edit in place. With none, a muted line to write one.
 */
function goalSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult {
  const goal = overview.goal;
  const editKey = `goal:edit:${overview.sessionId}`;
  const previousKey = `goal:previous:${overview.sessionId}`;
  const busy = context.busy(`goal:${overview.sessionId}`);
  if (context.open.has(editKey)) {
    const save = async (event: Event) => {
      event.preventDefault();
      const form = event.currentTarget as HTMLFormElement;
      const text = String(new FormData(form).get("goal") ?? "").trim();
      if (!text || text === goal?.text) {
        context.toggle(editKey);
        return;
      }
      if (await context.setGoal(text)) {
        if (context.open.has(editKey)) context.toggle(editKey);
      }
    };
    return html`
      <form class="ov-goal editing" @submit="${save}">
        <span class="mark-label">goal</span>
        <textarea
          name="goal"
          rows="3"
          maxlength="500"
          aria-label="This session's goal"
          placeholder="What must be true before this session is done, in a sentence or three."
          .value="${goal?.text ?? ""}"
          @keydown="${(event: KeyboardEvent) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              context.toggle(editKey);
            } else if (
              event.key === "Enter" && (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              (event.currentTarget as HTMLTextAreaElement).form
                ?.requestSubmit();
            }
          }}"
        ></textarea>
        <span class="goal-actions">
          <button type="submit" ?disabled="${busy}">Save</button>
          <button type="button" class="plain" @click="${() =>
            context.toggle(editKey)}">Cancel</button>
          <span class="muted">The agent is told.</span>
        </span>
      </form>
    `;
  }
  if (!goal && context.heldBrief) {
    // Held unstarted: its brief is what it will do, once the user says yes.
    return html`
      <div class="ov-goal held-brief">
        <span class="mark-label">will do · if you start it</span>
        <div class="goal-text">${markdown(context.heldBrief)}</div>
      </div>
    `;
  }
  if (!goal) {
    return html`
      <div class="ov-goal empty">
        <button class="plain small flush goal-empty" title="Write this session's goal"
          @click="${() => context.toggle(editKey)}">No goal yet</button>
      </div>
    `;
  }
  const showPrevious = context.open.has(previousKey);
  return html`
    <div class="ov-goal ${goal.origin === "human" ? "by-user" : ""}">
      <span class="mark-label">goal · ${goalBy(
        goal.origin,
        goal.previous !== null,
      )}</span>
      <p class="goal-text" title="Edit the goal"
        @click="${() => context.toggle(editKey)}">${inlineMarkdown(
          goal.text,
        )}</p>
      <span class="goal-actions">
        <button class="plain" @click="${() =>
          context.toggle(editKey)}">Edit</button>
        ${goal.previous
          ? html`
            <button class="plain" aria-expanded="${showPrevious}"
              @click="${() => context.toggle(previousKey)}">${showPrevious
                ? "Hide previous"
                : "Previous"}</button>
          `
          : nothing}
      </span>
      ${showPrevious && goal.previous
        ? html`<p class="goal-previous muted">
          <span>Before (${goalBy(goal.previous.origin, false)}):</span>
          ${inlineMarkdown(goal.previous.text)}
        </p>`
        : nothing}
    </div>
  `;
}

const WAIT_ICONS: Record<string, IconName> = {
  time: "clock",
  session: "refresh",
  user: "person",
  "ci-green": "check",
  pr: "pull",
  landed: "landed",
  command: "terminal",
  deployed: "deploy",
  "ref-changed": "chat",
  text: "pencil",
};

/**
 * What the session parked itself on, one row per condition with how helm
 * checks it and what it last saw, and the user's three ways out of it.
 */
function waitSection(
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const wait = context.session.wait;
  if (!wait) return nothing;
  const busy = context.busy(`wait:${context.session.id}`);
  const parked = new Date(wait.parkedAt);
  // As the sidebar's row says: work going on below is not a pause.
  const below =
    (context.overview?.members ?? []).filter((member) =>
      !member.archived &&
      context.sessions.get(member.sessionId)?.status === "working"
    ).length +
    context.session.subagents.filter((agent) => agent.state === "running")
      .length;
  // A wait on the user to send a message: its card, with the draft, is
  // above, among the decisions.
  const awaits = context.session.asks ? context.session.awaits : undefined;
  const draft = awaits?.kind === "action" && awaits.send ? awaits.send : null;
  if (wait.limit) return limitSection(context, wait.limit, wait.owed, busy);
  if (wait.network) {
    return networkSection(context, wait.network, wait.owed, busy);
  }
  return html`
    <section class="ov-wait">
      <h2>Waiting for</h2>
      <p class="wait-summary">${inlineMarkdown(wait.summary)}
        <span class="muted">· since ${parked.toLocaleString([], {
          weekday: "short",
          hour: "numeric",
          minute: "2-digit",
        })}${wait.next
          ? ` · next check ${
            new Date(wait.next).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })
          }`
          : ""}</span></p>
      ${below > 0 && !wait.owed
        ? html`<p class="wait-below">${below} working below, under Work: it
          is not paused.</p>`
        : nothing}
      ${wait.owed
        ? html`<p class="wait-owed">Woke, held: ${wait.owed}</p>`
        : nothing}
      ${wait.problem
        ? html`<p class="wait-problem">${wait.problem}</p>`
        : nothing}
      <ul class="wait-conditions">
        ${wait.conditions.map((each) =>
          html`
            <li>
              <span class="wait-icon" aria-hidden="true">${Object.hasOwn(
                  WAIT_ICONS,
                  each.kind,
                )
                ? icon(WAIT_ICONS[each.kind])
                : "·"}</span>
              <div>
                          <div>${each.text}${each.kind === "user" && draft
                            ? html`
                              <button class="plain wait-to-card"
                                title="The message it drafted, to copy and send"
                                @click="${showDraft}">Show the message</button>
                            `
                            : nothing}</div>
                          <div class="muted">${each.how}</div>
                          ${each.last
                            ? html`<div class="wait-last ${each.last.verdict}">
                  ${each.last.verdict}: ${each.last.reason}
                </div>`
                            : nothing}
                        </div>
            </li>
          `
        )}
      </ul>
      ${wait.owed ? nothing : html`
        <div class="wait-actions">
          <button ?disabled="${busy}" title="Look at every condition now"
            @click="${() => context.waitCommand("check")}">Check now</button>
          <button ?disabled="${busy}" title="Wake it, saying the user woke it"
            @click="${() => context.waitCommand("wake")}">Wake now</button>
          <button ?disabled="${busy}" title="Leave it be: it waits on nothing"
            @click="${() => context.waitCommand("stop")}">Stop waiting</button>
        </div>
      `}
    </section>
  `;
}

/**
 * A session helm paused because its provider's usage limit cut a turn off:
 * when it resumes, and the user's two ways out, Resume now or Don't resume.
 */
function limitSection(
  context: OverviewContext,
  limit: { resumesAt: string; provider: string },
  owed: string | undefined,
  busy: boolean,
): TemplateResult {
  const at = new Date(limit.resumesAt).toLocaleString([], {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return html`
    <section class="ov-wait ov-limit">
      <h2>Paused by usage limit</h2>
      <p class="wait-summary">Its turn was cut off by its account's usage
        limit. ${owed
          ? html`The limit has lifted; it resumes when ${
            owed.replace(
              /^it wakes /,
              "",
            )
          }.`
          : html`helm resumes it on the same account at ~${at}, with a
            prompt to carry on.`} A message from you resumes it at once.</p>
      ${owed ? nothing : html`
        <div class="wait-actions">
          <button ?disabled="${busy}"
            title="Resume it now, though the limit may not have lifted"
            @click="${() => context.waitCommand("wake")}">Resume now</button>
          <button ?disabled="${busy}"
            title="Leave it stopped: helm will not resume it"
            @click="${() => context.waitCommand("stop")}">Don't resume</button>
        </div>
      `}
    </section>
  `;
}

/**
 * A session helm paused because a lost network connection cut a turn off
 * (docs/network-stop.md): when it resumes, and Resume now or Don't resume.
 */
function networkSection(
  context: OverviewContext,
  network: { resumesAt: string; attempt: number; offline: boolean },
  owed: string | undefined,
  busy: boolean,
): TemplateResult {
  const at = new Date(network.resumesAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  return html`
    <section class="ov-wait ov-limit">
      <h2>Cut off by the network</h2>
      <p class="wait-summary">Its turn ended on a lost network connection.
        ${owed
          ? html`The connection looks back; it resumes when ${
            owed.replace(/^it wakes /, "")
          }.`
          : network.offline
          ? html`This machine has no network now: helm resumes it, with a
            prompt to carry on, when it is back.`
          : html`helm resumes it at ~${at}, with a prompt to carry
            on${
            network.attempt > 1
              ? html`
                (try ${network.attempt}, as the last did not get
                              through)
              `
              : nothing
          }.`} A message from you resumes it at once.</p>
      ${owed ? nothing : html`
        <div class="wait-actions">
          <button ?disabled="${busy}"
            title="Resume it now, though the network may not be back"
            @click="${() => context.waitCommand("wake")}">Resume now</button>
          <button ?disabled="${busy}"
            title="Leave it stopped: helm will not resume it"
            @click="${() => context.waitCommand("stop")}">Don't resume</button>
        </div>
      `}
    </section>
  `;
}

/** Scrolls the overview to the card of a draft to send, and to its text. */
function showDraft(event: Event): void {
  const card = (event.currentTarget as HTMLElement).closest(".overview")
    ?.querySelector<HTMLElement>(
      ".decision-card:is(:has(.send-draft), :has(.send-draft-view))",
    );
  if (!card) return;
  card.scrollIntoView({ block: "center", behavior: "smooth" });
  card.querySelector<HTMLTextAreaElement>(".send-draft")?.focus({
    preventScroll: true,
  });
}

const PLAN_MARK: Record<PlanItem["state"], TemplateResult> = {
  done: icon("check"),
  doing: html`<span class="doing-dot"></span>`,
  todo: icon("circle"),
};

/**
 * How far the running turn has got, for a session at work: its own plan as
 * its provider's todo list has it, the last few steps a line each, newest
 * first, and the turn's counts. "More in Chat" opens the transcript, whose
 * end is where these steps are.
 */
function progressSection(
  turn: OverviewTurn,
  context: OverviewContext,
): TemplateResult {
  const stats = turnStats(turn);
  const plan = turn.plan;
  const done = plan?.filter((item) => item.state === "done").length ?? 0;
  return html`
    <section class="ov-progress" aria-label="Progress">
      <header>
        <h2>Progress</h2>
        <span class="muted">${stats.join(" · ")}</span>
      </header>
      ${plan
        ? html`
          <div class="turn-plan">
            <span class="muted plan-count">Plan · ${done}/${plan
              .length} done</span>
            <ol>
              ${plan.map((item) =>
                html`
                  <li class="${item.state}"
                    title="${item.state === "todo"
                      ? "to do"
                      : item.state}"><span class="plan-mark">${PLAN_MARK[
                        item.state
                      ]}</span><span>${item.text}</span></li>
                `
              )}
            </ol>
          </div>
        `
        : nothing}
      ${turn.steps.length > 0
        ? html`
          <ol class="turn-steps">
            ${turn.steps.map((step) =>
              html`
                <li class="${step.failed ? "failed" : ""}">
                  <span class="step-text">${step.text}${step.failed
                    ? html`
                      <span class="step-failed">failed</span>
                    `
                    : nothing}</span>
                  <span class="muted step-at">${ago(step.at)}</span>
                </li>
              `
            )}
          </ol>
        `
        : nothing}
      ${turn.more > 0 && context.openChat
        ? html`
          <button class="plain small more"
            @click="${context.openChat}">${turn
              .more} earlier step${turn.more === 1
              ? ""
              : "s"} · open Chat</button>
        `
        : nothing}
    </section>
  `;
}

/** The user's own newest message, drawn as theirs, clamped until opened. */
function saidBlock(
  said: NonNullable<OverviewContext["said"]>,
  waiting: boolean,
  context: OverviewContext,
): TemplateResult {
  const key = `said:${said.seq}`;
  const open = context.open.has(key);
  const long = said.text.split("\n").length > 3 || said.text.length > 280;
  return html`
    <div class="ov-said">
      <span class="mark-label" title="${waiting && context.session.held
        ? HELD_WHY[context.session.held].text
        : nothing}">${waiting
        ? context.session.held
          ? `you said · ${HELD_WHY[context.session.held].short.toLowerCase()}`
          : "you said · waiting for a reply"
        : "you said"}</span>
      ${said.files ? sentFilesView(said.files) : nothing}
      ${said.text
        ? html`<div class="bubble ${
          long && !open ? "clamped" : ""
        }">${said.text}</div>`
        : nothing}
      ${long
        ? html`<button class="plain" @click="${() => context.toggle(key)}">
          ${open ? "Less" : "More"}
        </button>`
        : nothing}
    </div>
  `;
}

export function overviewView(given: OverviewContext): TemplateResult {
  // Notes and questions have no commits, pull requests or CI to show.
  const notes = given.session.kind === "notes";
  const question = given.session.kind === "question";
  const context = notes || question ? { ...given, landing: null } : given;
  const { overview } = context;
  if (!overview) {
    // Until helm sends it, what waits on the user is still shown.
    const held = context.held(context.session.id);
    return html`
      <section class="overview">
        ${context.family ?? nothing}
        <p class="muted">Loading…</p>
        ${held.map((act) => context.heldCard(act))} ${context.panels}
      </section>
    `;
  }
  const line = statusLine(
    overview,
    context.session.statusDetail,
    landingPulls(context.landing, context.session.id),
    context.session.held,
  );
  // A question session is a conversation: its latest answer, whatever its
  // agent marked, and what is open with the user; no pitch, plan or report.
  const layout = overviewLayout(
    question
      ? { ...overview, marks: [], dismissed: [], keepers: [] }
      : overview,
    context.reply,
    context.said,
    context.session.status,
    question ? null : context.pending ?? null,
  );
  if (question) {
    layout.sections = layout.sections.filter((each) => each !== "assumptions");
  }
  const said = context.said;
  const parts: Record<string, () => unknown> = {
    marks: () => markCards(overview, context, layout.writing),
    keepers: () => keepersSection(overview, context),
    assumptions: () => assumptionsSection(overview, context),
    work: () => workSection(overview, context),
    needs: () => needsSection(overview, context),
    said: () => saidBlock(said!, layout.waiting, context),
    answer: () =>
      answerCards(overview.answers ?? [], overview.answered ?? 0, context),
    reply: () =>
      replyCards(
        layout.replies,
        overview.earlierUnread ?? 0,
        layout.previous,
        context,
      ),
    progress: () => progressSection(overview.turn!, context),
  };
  const bottom = new Set(["answer", "said", "reply"]);
  return html`
    <section class="overview ${given.session.kind ?? ""}">
      ${context.family ?? nothing} ${goalSection(overview, context)}
      ${context.spare ?? nothing} ${context.since ?? nothing}
      ${context.decisions}
      <div class="ov-status" role="status" title="${waitingOnTitle(
        context.session.statusDetail,
        context.session.wait ?? null,
      ) ?? nothing}">
        <span class="dot ${overview.status.status}"></span>
        ${line.map((part, index) =>
          html`
            ${index > 0 ? html`<span class="sep">·</span>` : nothing}<span
            >${part}</span>
          `
        )}
        ${notes
          ? html`<span class="notes-tag">${notesMark()}Ideas</span>`
          : question
          ? html`<span class="notes-tag question-tag">${questionMark()}Question</span>`
          : nothing}
      </div>
      ${lifecycleStrip(
        context.landing?.members.find((each) =>
          each.sessionId === context.session.id
        ),
      )}
      ${overview.board && !question
        ? boardSection(
          overview.board,
          context.open,
          context.toggle,
          context.session.archived,
        )
        : nothing}
      ${waitSection(context)}
      ${layout.sections.filter((each) => !bottom.has(each)).map((each) =>
        parts[each]()
      )}
      ${context.panels.length > 0
        ? html`<div class="ov-panels">${context.panels}</div>`
        : nothing}
      <div class="ov-latest">
        ${layout.sections.filter((each) => bottom.has(each)).map((each) =>
          parts[each]()
        )}
      </div>
      <button class="pill small unread-pill" title="Show what it said that you have not read"
        @click="${context.showUnread ?? (() => {})}">Unread reply ↓</button>
    </section>
  `;
}
