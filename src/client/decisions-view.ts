/**
 * The Needs you area of the page: what a session waits on the user for, in a
 * few words for the rail (`needsOf`), and as cards to answer: the usage
 * credits card, the decision cards (a request to be archived, a session to
 * start, something to do outside helm, a dream to accept, an act to approve,
 * a model or hand-off suggested, a message to send, a wait that ran out, a
 * pitch or plan, a question), the chat's archive line, and the wrappers for
 * held acts and open panels. Moved out of `HelmApp`
 * (docs/design/split-host.md) so app.ts keeps the state and this file only
 * draws it: each function reads a narrow `DecisionsCtx` and calls back for
 * the actions it offers.
 */

import { html, nothing, type TemplateResult } from "lit";
import { proposalTerms, proposalWhere } from "../host/proposal.ts";
import type {
  ApprovalAsk,
  HeldAct,
  HostDescription,
  OpenPanel,
  OverviewMark,
  Receipt,
  SendDraft,
  SessionOverview,
  SessionRecord,
} from "../host/types.ts";
import { type Dream, isAccepted } from "../host/dreams.ts";
import type { RuleSuggestion } from "../host/allow-rules.ts";
import type { Attachment } from "./attachments.ts";
import type { AttachTarget } from "./attach-view.ts";
import {
  askKey,
  type DecisionItem,
  NO,
  questionParts,
  type QuickAnswer,
  readQuestion,
  YES,
} from "./answers.ts";
import {
  type Decision,
  type DecisionAnswer,
  decisionCard,
  type SteerBox,
} from "./decision-view.ts";
import { inlineMarkdown, markdown, plainInline } from "./markdown.ts";
import { ago } from "./details.ts";
import type { NewCommand } from "./connection.ts";
import {
  CONFIG_RESTART_NOTE,
  DECLINED_CONFIG_TEXT,
} from "../shared/config-change.ts";
import { sessionNeeds } from "./held-model.ts";
import { heldCard } from "./held-view.ts";
import {
  decisionsSend,
  pageStep,
  proseDecisionPages,
  proseDecisionsSend,
  type QuestionPage,
  sendLabel,
} from "./question-pages.ts";
import { questionPages } from "./question-pages-view.ts";
import { openPanelCard } from "./panel-view.ts";
import {
  type QuestionFacts,
  questionFacts,
  questionPanel,
  splitPanels,
} from "./panel-question.ts";
import { heldStart, newestReply, type SessionView } from "./overview-model.ts";
import type { Transcript } from "../shared/model.ts";
import {
  archiveAsk,
  archiveHeld,
  DRAFT_FOLDED_ROWS,
  draftRows,
  prefilledLink,
} from "./session-model.ts";
import { copyButton, richFor, writeClipboard } from "./copy.ts";
import { takeOverFromCard } from "./browser-take.ts";
import { DECLINED_HAND_OVER_TEXT } from "../shared/browser-hand-over.ts";
import { icon } from "./icons.ts";

/**
 * What the Needs you area reads of the page's state, and the actions it
 * offers. `HelmApp` owns all of it; nothing here keeps state of its own.
 */
export interface DecisionsCtx {
  readonly description: HostDescription | null;
  readonly sessions: ReadonlyMap<string, SessionRecord>;
  /** Held acts sent to this page, by session. */
  readonly held: ReadonlyMap<string, readonly HeldAct[]>;
  readonly overviews: ReadonlyMap<string, SessionOverview>;
  /** Each session's open panels. */
  readonly panels: ReadonlyMap<string, readonly OpenPanel[]>;
  /** A phone's width: a page question opens as a sheet over its card. */
  readonly compact: boolean;
  /** The open session, and its transcript. */
  readonly currentId: string | null;
  readonly transcript: Transcript | null;
  /** Commands in flight, by busy key. */
  readonly busy: ReadonlySet<string>;
  /** The cards and briefs unfolded, by key. */
  readonly overviewOpen: ReadonlySet<string>;
  /** The parts of held acts and panels the user opened, by key. */
  readonly expandedHeld: ReadonlySet<string>;
  /** A send draft's edits, whether it shows whole, and whether it is being edited, by key. */
  readonly sendEdits: ReadonlyMap<string, string>;
  readonly sendOpen: ReadonlySet<string>;
  readonly sendEditing: ReadonlySet<string>;
  heldCount(session: SessionRecord): number;
  isPaused(profile: string): boolean;
  profileName(profile: string): TemplateResult;
  replyFiles(key: string): AttachTarget;
  draft(key: string): string | boolean | undefined;
  setDraft(key: string, value: string | boolean): void;
  /** Shows the pages of a live panel gone to; none is its entry page. */
  panelGo(panel: OpenPanel, stack: string[]): void;
  /** How a live panel's page stands against its file (`panel-refresh.ts`). */
  panelRefresh(panel: OpenPanel): { reloads: number; updated: boolean };
  /** Loads a panel's page again, at the user's word. */
  panelReload(panel: OpenPanel): void;
  alwaysAllow(act: HeldAct): RuleSuggestion | undefined;
  /** Draws the page again. */
  refresh(): void;
  toggleOpen(key: string): void;
  toggleHeld(key: string): void;
  setSendEdit(key: string, value: string | undefined): void;
  toggleSendOpen(key: string): void;
  /** Starts or stops editing a send draft, focusing it once it shows. */
  toggleSendEditing(key: string): void;
  /** Forgets a send draft's edits and how it showed. */
  forgetSend(key: string): void;
  command(command: NewCommand, busy?: string): Promise<Receipt>;
  tell(
    session: SessionRecord,
    text: string,
    busy: string,
    quoted?: { quote: string; seq?: number; mark?: number },
    files?: Attachment[],
    quick?: boolean,
    /**
     * Sent from a standing Approve card: it answers, and takes it down.
     * The card's seq, when it has one, says which of several.
     */
    answersApproval?: boolean | number | number[],
  ): Promise<boolean>;
  archive(session: SessionRecord, busy: string): Promise<void>;
  setRead(session: SessionRecord, state: "read" | "unread" | "done"): void;
  note(message: string): void;
  setView(sessionId: string, view: SessionView): void;
  approve(sessionId: string, mark: OverviewMark): void;
  pushBack(
    sessionId: string,
    mark: OverviewMark,
    text: string,
    files?: Attachment[],
  ): Promise<boolean>;
  /** Approves the mark with the user's words as its notes; true once sent. */
  approveWith(
    sessionId: string,
    mark: OverviewMark,
    text: string,
    files?: Attachment[],
  ): Promise<boolean>;
  answer(
    act: HeldAct,
    decision: "allow" | "deny",
    card: HTMLElement,
    always?: boolean,
  ): void;
  panelSend(panel: OpenPanel, card: HTMLElement): void;
  /** The pointer went down on a panel's Send. */
  pressSend(panelId: string): void;
  closePanel(panel: OpenPanel): void;
}

/** What a session waits on the human for, in a few words, if anything. */
export function needsOf(
  ctx: Pick<DecisionsCtx, "held" | "heldCount" | "isPaused">,
  session: SessionRecord,
) {
  // A change shipped or its CI broke: a line of its own, not a question.
  if (session.lifecycle && !session.asks && ctx.heldCount(session) === 0) {
    return {
      text: session.lifecycle.text,
      more: 0,
      lifecycle: session.lifecycle.failed ? "failed" as const : "done" as const,
    };
  }
  if (session.overage === "held") {
    return { text: "allow usage credits?", more: 0 };
  }
  const acts = ctx.held.get(session.id) ?? [];
  if (acts.length > 0) return sessionNeeds(acts);
  // Counted by the host, not yet sent to this page.
  if (session.heldCount > 0) {
    return { text: "answer a request", more: session.heldCount - 1 };
  }
  // A message another session sent it, held for the human's yes.
  if (session.busVets) {
    // A session an agent proposed outside its own repository.
    if (session.busVetProposed) {
      return { text: "start a proposed session?", more: 0 };
    }
    // A child's brief held because its account is paused.
    if (ctx.isPaused(session.profile) && session.parentId) {
      return { text: "start on a paused account?", more: 0 };
    }
    return { text: "pass on a message?", more: session.busVets - 1 };
  }
  // Its family burns fast, or was throttled for it.
  return session.burn
    ? {
      text: session.burn.throttled ? "throttled: burning fast" : "burning fast",
      more: 0,
    }
    : null;
}

/**
 * A session stopped for spending usage credits: the human lets it, for
 * this session, or leaves it stopped.
 */
export function overageCard(
  ctx: DecisionsCtx,
  session: SessionRecord,
): TemplateResult {
  const busy = `overage:${session.id}`;
  const answer = (decision: "allow" | "deny") =>
    ctx.command(
      { kind: "answer-overage", sessionId: session.id, decision },
      busy,
    );
  return html`
    <div class="held-list">
      <section class="held overage" tabindex="0" aria-label="Usage credits">
        <div class="held-head">
          <strong>This session started using usage credits (extra usage).
            Allow it for this session?</strong>
        </div>
        <div class="held-reason">
          helm stopped it as soon as ${ctx.profileName(
            session.profile,
          )} said
          so; anything spent before then is spent. Allowed, it may use them
          on this account from now on, and carries on. Not allowed, it stays
          stopped.
        </div>
        <div class="held-actions">
          <span class="spacer"></span>
          <button
            class="held-deny"
            ?disabled="${ctx.busy.has(busy)}"
            @click="${() => answer("deny")}"
          >Keep it stopped</button>
          <button
            class="primary held-allow"
            ?disabled="${ctx.busy.has(busy)}"
            @click="${() => answer("allow")}"
          >Allow for this session</button>
        </div>
      </section>
    </div>
  `;
}

/**
 * What the session waits on the user for, each as a decision card (see
 * `decision-view.ts`): a request to be archived, something to do outside
 * helm, a wait that ran out, a pitch or plan to decide on, a question.
 * On the overview, a pitch or plan is its own mark card, so it is left
 * out here.
 */
function decisionsOf(
  ctx: DecisionsCtx,
  session: SessionRecord,
  view: CardsView,
): Decision[] {
  return [
    // The chat offers it under the closing words instead: `#archiveLine`.
    view !== "chat" ? archiveDecision(ctx, session) : null,
    actionDecision(ctx, session),
    // Each standing Approve card, with its own Approve; two or more
    // decisions, as one card of pages.
    ...cardDecisions(ctx, session),
    deadlineDecision(ctx, session),
    // The dashboard holds no overview: a pitch or plan is opened there.
    view === "chat" ? markDecision(ctx, session) : null,
    // The chat draws it in the transcript, under the brief.
    view === "overview" ? startDecision(ctx, session) : null,
    questionDecision(ctx, session),
  ].filter((each): each is Decision => each !== null);
}

/** Where cards are drawn: a session's two views, or the dashboard. */
export type CardsView = SessionView | "dashboard";

export function decisionCards(
  ctx: DecisionsCtx,
  session: SessionRecord,
  view: CardsView,
): TemplateResult | typeof nothing {
  const decisions = decisionsOf(ctx, session, view);
  // A question whose body is a page: the panel itself is the card.
  const panel = questionPanel(session, ctx.panels.get(session.id) ?? []);
  if (decisions.length === 0 && !panel) return nothing;
  const ui = {
    open: ctx.overviewOpen,
    toggle: (key: string) => ctx.toggleOpen(key),
  };
  return html`<div class="decision-list on-${view}">${
    decisions.map((each) => decisionCard(each, ui))
  }${
    panel
      ? openPanelCardView(ctx, panel, {
        facts: questionFacts(session, panel, Date.now()),
        compact: ctx.compact,
      })
      : nothing
  }</div>`;
}

/**
 * A session's panels left open for steering, drawn: all but the one that
 * is its question, which its decision card draws (`decisionCards`), so a
 * panel has one frame on the page.
 */
export function steeringPanels(
  ctx: DecisionsCtx,
  session: SessionRecord,
): TemplateResult[] {
  // Nor its repository's home, which has a page of its own (`home.ts`).
  return splitPanels(session, ctx.panels.get(session.id) ?? []).rest
    .filter((panel) => !panel.home)
    .map((panel) => openPanelCardView(ctx, panel));
}

/**
 * A session's request to be archived, when it is the user's to answer:
 * Archive, where it can be brought back; or words that say not yet,
 * which give it more to do and then turn the request down. The request
 * stands through later turns otherwise, so a question asked another way
 * leaves it offered.
 */
function archiveDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision | null {
  const reason = archiveAsk(session);
  if (reason === null) return null;
  const busy = `archive-ask:${session.id}`;
  const held = archiveHeld(session);
  return {
    key: `archive:${session.id}`,
    tone: "archive",
    label: held ? "Asked to be archived; helm held it" : "Asks to be archived",
    ask: html`${markdown(reason || "It says its work is done.")}${
      held ? html`<p class="archive-refused">${held}</p>` : nothing
    }`,
    answers: [{
      label: held ? "Archive anyway" : "Archive",
      title: "Archive it. You can unarchive it later.",
      primary: true,
      key: "y",
      run: () => ctx.archive(session, busy),
    }],
    box: {
      placeholder: "Not yet: tell it what is left…",
      send: "Send",
      title: "Keep it, and tell it this",
      attach: ctx.replyFiles(`archive:${session.id}`),
      run: async (text, files) => {
        const sent = await ctx.tell(session, text, busy, undefined, files);
        if (sent) {
          await ctx.command(
            { kind: "dismiss-archive-request", sessionId: session.id },
            busy,
          );
        }
        return sent;
      },
    },
    quiet: [{
      label: "Keep it, say nothing",
      title: "Turn the request down without telling it anything",
      run: () =>
        ctx.command(
          { kind: "dismiss-archive-request", sessionId: session.id },
          busy,
        ),
    }],
    busy: ctx.busy.has(busy),
  };
}

/**
 * In the chat, a session's request to be archived, when it is the user's
 * to answer: one line right under its closing words, where the eye is
 * when the turn ends, with Archive and Keep. Words that say not yet go in
 * the composer; the request stands through them, as on the overview.
 */
export function archiveLine(
  ctx: DecisionsCtx,
  session: SessionRecord,
): TemplateResult | typeof nothing {
  const reason = archiveAsk(session);
  if (reason === null) return nothing;
  const busy = `archive-ask:${session.id}`;
  const working = ctx.busy.has(busy);
  const held = archiveHeld(session);
  return html`
    <div class="item archive-line" role="group" aria-label="Asks to be archived">
      <span
        class="archive-line-text"><strong>${held
          ? "Asked to be archived; helm held it"
          : "Ready to archive"}</strong>${reason
          ? html`
            · <span title="${plainInline(reason)}">${inlineMarkdown(
              reason,
            )}</span>
          `
          : nothing}</span>
      <span class="archive-line-actions">
        <button
          class="primary"
          ?disabled="${working}"
          title="${held
            ? `${held} Archive it anyway; you can unarchive it later.`
            : "Archive it. You can unarchive it later."}"
          @click="${() => ctx.archive(session, busy)}"
        >${held ? "Archive anyway" : "Archive"}</button>
        <button
          ?disabled="${working}"
          title="Keep it: turn the request down"
          @click="${() =>
            ctx.command(
              { kind: "dismiss-archive-request", sessionId: session.id },
              busy,
            )}"
        >Keep</button>
      </span>
    </div>
  `;
}

/**
 * A session held unstarted for the user's yes, on the overview: one an
 * agent proposed outside its own repository, or a child's brief on a
 * paused account. The same question the chat asks under the brief, with
 * the brief folded in. It takes no words: nothing reaches it unstarted.
 */
function startDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision | null {
  if (!session.busVets || ctx.currentId !== session.id) return null;
  const held = heldStart(ctx.transcript);
  if (!held) return null;
  const busy = `vet:${held.messageId}`;
  const vet = (allow: boolean) => () =>
    ctx.command({
      kind: "vet-bus-message",
      sessionId: session.id,
      messageId: held.messageId,
      allow,
    }, busy);
  const who = html`<a href="#/s/${held.from}">${
    held.fromTitle ||
    held.from
  }</a>`;
  const briefKey = `start:${held.messageId}:brief`;
  const briefOpen = ctx.overviewOpen.has(briefKey);
  return {
    key: `start:${held.messageId}`,
    tone: "action",
    label: held.proposed
      ? "Start a proposed session?"
      : "Start it on a paused account?",
    ask: html`
      <p>${held.proposed
        ? html`${who} proposes this session, ${
          proposalWhere(held.proposal, held.proposed)
        }. ${proposalTerms(held.proposal)}${
          held.paused
            ? html`
              It would run on ${held.paused}, an account you paused.
            `
            : nothing
        }`
        : html`${who} asked for this session on ${held.paused}, an account
          you paused. It starts only if you say so; if not, it is archived
          and its parent is told.`}</p>
      ${held.said
        ? html`
          <p class="muted">Your words, which it passed on:</p>
          <blockquote class="start-said">${held.said}</blockquote>
        `
        : nothing}
      ${held.brief
        ? html`
          <button class="plain small flush decision-more" aria-expanded="${briefOpen}"
            @click="${() => ctx.toggleOpen(briefKey)}">${briefOpen
              ? "Hide its brief"
              : "Read its brief"}</button>
          ${briefOpen
            ? html`<div class="start-brief">${markdown(held.brief)}</div>`
            : nothing}
        `
        : nothing}
    `,
    answers: [{
      label: "Start it",
      title: "Give it its brief: it starts now",
      primary: true,
      key: "y",
      run: vet(true),
    }, {
      label: "Don't start",
      title: "Archive it unstarted; the proposer is told",
      key: "x",
      run: vet(false),
    }],
    busy: ctx.busy.has(busy),
  };
}

/**
 * What a session waits on the user to do outside helm (`waiting_on_user`):
 * each command in it with a Copy button, and Done, which tells the agent
 * the user did it.
 */
function actionDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision | null {
  if (!session.asks || session.awaits?.kind !== "action") return null;
  // A guess from its last words, once it asked to be archived, is about
  // that: the archive card answers it.
  if (session.awaits.approve?.guessed && archiveAsk(session) !== null) {
    return null;
  }
  if (session.awaits.send) {
    return sendDecision(ctx, session, session.awaits.send);
  }
  if (session.awaits.approve) {
    // Its standing Approve cards are cards of their own (`decisionsOf`).
    return session.approvals?.length && standing(session.awaits.approve)
      ? null
      : approvalDecision(ctx, session, session.awaits.approve);
  }
  if (session.awaits.browser) {
    return handOverDecision(ctx, session, session.awaits.action);
  }
  const dream = session.awaits.dream
    ? ctx.description?.dreams.find((each) =>
      each.id === (session.awaits as { dream?: string }).dream
    )
    : undefined;
  if (
    dream && !isAccepted(dream) && dream.status !== "done" &&
    dream.status !== "dropped"
  ) {
    return dreamDecision(ctx, session, dream);
  }
  // A page to answer: the panel is the card (`decisionCards`).
  if (questionPanel(session, ctx.panels.get(session.id) ?? [])) return null;
  const action = session.awaits.action;
  const busy = `waiting:${session.id}`;
  const parts = action.split(/`([^`\n]+)`/);
  const words = newestWords(ctx, session);
  return {
    key: `action:${session.id}:${action}`,
    tone: "action",
    label: "Waiting on you to",
    ask: html`<p>${
      parts.map((part, index) =>
        index % 2 === 0
          ? inlineMarkdown(part)
          : html`<code>${part}</code>${copyButton(part, "waiting-copy")}`
      )
    }</p>`,
    answers: [{
      label: "Done",
      title: "Tell it you have done this",
      primary: true,
      key: "y",
      run: () =>
        ctx.command(
          {
            kind: "prompt",
            sessionId: session.id,
            text: `Done: ${action}`,
            quick: true,
          },
          busy,
        ),
    }],
    box: {
      placeholder: "Tell it something different…",
      send: "Send",
      title: "Send, with what it asked quoted",
      attach: ctx.replyFiles(`action:${session.id}`),
      run: (text, files) =>
        ctx.tell(
          session,
          text,
          busy,
          { quote: action, seq: words.seq },
          files,
        ),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A step in helm's browser the session handed the user
 * (`browser_hand_over`): Take over opens the Browser view and takes it over
 * at once, as the user's own tap. Handing it back wakes the session; Not now
 * tells it so.
 */
function handOverDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  action: string,
): Decision {
  const busy = `hand-over:${session.id}`;
  const words = newestWords(ctx, session);
  return {
    key: `hand-over:${session.id}:${action}`,
    tone: "action",
    label: "Hands you the browser",
    ask: html`
      <p>${inlineMarkdown(action)}</p>
      <p class="muted">Its hold and the page are kept. Hand the browser back
              when you are done, and it carries on from there.</p>
    `,
    answers: [{
      label: "Take over",
      title: "Open the browser and take it over",
      primary: true,
      key: "y",
      run: () => takeOverFromCard(),
    }, {
      label: "Not now",
      title: "Tell it you won't do this step now",
      key: "x",
      run: () =>
        void ctx.command(
          {
            kind: "prompt",
            sessionId: session.id,
            text: DECLINED_HAND_OVER_TEXT,
            quick: true,
          },
          busy,
        ),
    }],
    box: {
      placeholder: "Tell it something different…",
      send: "Send",
      title: "Send, with what it asked quoted",
      attach: ctx.replyFiles(`hand-over:${session.id}`),
      run: (text, files) =>
        ctx.tell(
          session,
          text,
          busy,
          { quote: action, seq: words.seq },
          files,
        ),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A dream the session waits on the user to accept (a park on
 * `dream-accepted`, as a spare-quota run's merge refusal suggests): the
 * item itself, with Accept and Drop, which save it as Dreams' own buttons
 * do. Its wait sees the change and wakes it; nothing is said for the user.
 */
function dreamDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  dream: Dream,
): Decision {
  const busy = `dream:${session.id}`;
  const words = newestWords(ctx, session);
  const save = (status: string) => () =>
    void ctx.command(
      { kind: "save-dream", dreamId: dream.id, fields: {}, status },
      busy,
    );
  const answers: DecisionAnswer[] = [{
    label: "Accept",
    title: "Accept it, as in Dreams: it may land, and the session wakes",
    primary: true,
    key: "y",
    // Accept on a proposal is `open`; on one under way, its own status.
    run: save(dream.status === "proposed" ? "open" : dream.status),
  }, {
    label: "Drop",
    title: "Take it off Dreams; the session wakes and is told",
    key: "x",
    run: save("dropped"),
  }];
  if (dream.pr && /^https?:\/\//.test(dream.pr)) {
    const link = dream.pr;
    answers.push({
      label: "Open PR ↗",
      title: `Open ${link}`,
      run: () => void open(link, "_blank", "noopener"),
    });
  }
  return {
    key: `dream:${session.id}:${dream.id}`,
    tone: "pitch",
    label: "Wants you to accept the dream",
    ask: html`<p class="approve-act"><strong>${
      inlineMarkdown(dream.title)
    }</strong></p>${dream.body ? markdown(dream.body) : nothing}`,
    long: dream.body.length > 400,
    answers,
    box: {
      placeholder: "Tell it something else…",
      send: "Send",
      title: "Send it these words",
      attach: ctx.replyFiles(`dream:${session.id}`),
      run: (text, files) =>
        ctx.tell(session, text, busy, {
          quote: dream.title,
          seq: words.seq,
        }, files),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * An act the agent stopped short of for the user's go
 * (`request_approval`), or helm guessed it waits on their go from its
 * last words: Approve, which gives it the user's words "Approved: <act>"
 * and nothing more, Don't, and a box to tell it something else.
 */
/**
 * An Approve card the agent asked for with `request_approval`, which
 * stands until answered from it: not a guess, a hand-off, a model or a
 * config change.
 */
function standing(ask: ApprovalAsk): boolean {
  return !ask.guessed && !ask.step && !ask.handoff && !ask.model &&
    !ask.config;
}

function approvalDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  ask: ApprovalAsk,
  /** A standing card's seq: which of the session's cards it answers. */
  seq?: number,
): Decision {
  if (ask.handoff) return handoffDecision(ctx, session, ask);
  if (ask.model) return modelDecision(ctx, session, ask);
  if (ask.config) return configDecision(ctx, session, ask);
  if (ask.options?.length) return choiceDecision(ctx, session, ask, seq);
  const busy = seq === undefined
    ? `approve:${session.id}`
    : `approve:${session.id}:${seq}`;
  const words = newestWords(ctx, session);
  // A guessed act is the agent's sentence: quoted, not repeated. One it
  // asked for is named in the words themselves.
  const quoted = ask.guessed ? { quote: ask.act, seq: words.seq } : undefined;
  // One it asked for stands until answered from here: whatever else the
  // user tells it leaves the card up.
  const answersCard = !ask.guessed && !ask.step ? (seq ?? true) : false;
  const say = (text: string) => () => {
    ctx.tell(session, text, busy, quoted, [], true, answersCard);
  };
  // A brief left for the user to copy belongs in a proposed session.
  const copy = ask.step === true && /\b(?:copy|paste)\b/i.test(ask.act);
  const answers: DecisionAnswer[] = ask.step
    ? [
      ...(copy
        ? [{
          label: "Propose as a session",
          title: "Ask it to propose the session itself, for your one tap",
          primary: true,
          key: "y" as const,
          run: say(
            "Don't leave it for me to copy: propose it with " +
              "spawn_session, its cwd set to the directory it is for, " +
              "and I'll start it with one tap.",
          ),
        }]
        : []),
      {
        label: "Done",
        title: "Tell it you did it, as your message",
        ...(copy ? {} : { primary: true, key: "y" as const }),
        run: say("Done."),
      },
    ]
    : [{
      label: "Approve",
      title: "Give it your go, as your message",
      primary: true,
      key: "y",
      run: say(ask.guessed ? "Approved: go ahead." : `Approved: ${ask.act}`),
    }, {
      label: "Don't",
      title: "Tell it no",
      key: "x",
      run: say(
        ask.guessed
          ? "Not approved: don't do it."
          : `Not approved: don't ${ask.act}`,
      ),
    }];
  if (ask.link) {
    const link = ask.link;
    answers.push({
      label: "Open ↗",
      title: `Open ${link}`,
      run: () => void open(link, "_blank", "noopener"),
    });
  }
  return {
    key: `approve:${session.id}:${ask.act}`,
    tone: "pitch",
    label: ask.step
      ? "Seems to wait for you"
      : ask.guessed
      ? "Seems to wait for your go"
      : "Wants your go to",
    ask: ask.guessed
      ? html`<blockquote class="approve-act">${markdown(ask.act)}</blockquote>`
      : html`<p class="approve-act"><strong>${ask.act}</strong></p>${
        ask.detail ? markdown(ask.detail) : nothing
      }`,
    answers,
    box: {
      placeholder: "No, or tell it something else…",
      send: "Send",
      title: "Send it these words",
      attach: ctx.replyFiles(busy),
      run: (text, files) =>
        ctx.tell(session, text, busy, quoted, files, false, answersCard),
    },
    ...(ask.guessed
      ? {
        quiet: [{
          label: "Not waiting on me",
          title: "helm read it wrong: mark it done, as Mark as done does",
          run: () => ctx.setRead(session, "done"),
        }],
      }
      : {}),
    busy: ctx.busy.has(busy),
  };
}

/**
 * A decision among options the agent put on a card (`ask_decision`): the
 * decision, why, and each option as a button beside what it means. The
 * card is the whole brief, so it reads cold. An option answers it; words
 * from its box are discussion, and leave it standing.
 */
function choiceDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  ask: ApprovalAsk,
  seq?: number,
): Decision {
  const busy = seq === undefined
    ? `approve:${session.id}`
    : `approve:${session.id}:${seq}`;
  const options = ask.options ?? [];
  const answers: DecisionAnswer[] = options.map((each) => ({
    label: each.label,
    title: `Decide: ${each.label}`,
    means: each.means,
    ...(each.recommended
      ? { recommended: true, primary: true, key: "y" as const }
      : {}),
    run: () => {
      ctx.tell(
        session,
        `Decided: ${ask.act} → ${each.label}`,
        busy,
        undefined,
        [],
        true,
        seq ?? true,
      );
    },
  }));
  if (ask.link) {
    const link = ask.link;
    answers.push({
      label: "Open ↗",
      title: `Open ${link}`,
      run: () => void open(link, "_blank", "noopener"),
    });
  }
  return {
    key: `decide:${session.id}:${ask.id ?? ask.act}`,
    tone: "pitch",
    label: "Decide",
    ask: html`<p class="approve-act"><strong>${
      inlineMarkdown(ask.act)
    }</strong></p>${ask.why ? markdown(ask.why) : nothing}`,
    ...(ask.more ? { context: ask.more, contextBehind: true } : {}),
    answers,
    box: {
      placeholder: "Ask about it, or tell it something else…",
      send: "Send",
      title: "Send it these words: the card stands until you choose",
      attach: ctx.replyFiles(busy),
      run: (text, files) => ctx.tell(session, text, busy, undefined, files),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A session's standing cards, each drawn: an Approve card alone, with its
 * own tap; two or more decision cards as one card of pages, where a tap
 * picks and one Send answers every one picked (`question-pages.ts`).
 */
function cardDecisions(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision[] {
  const cards = session.approvals ?? [];
  const decisions = cards.filter((card) =>
    card.approve.options?.length && standing(card.approve)
  );
  const grouped = decisions.length >= 2;
  const drawn: Decision[] = [];
  for (const card of cards) {
    if (grouped && decisions.includes(card)) {
      if (card === decisions[0]) {
        drawn.push(decisionPages(ctx, session, decisions));
      }
      continue;
    }
    drawn.push(approvalDecision(ctx, session, card.approve, card.seq));
  }
  return drawn;
}

/** The draft keys of a page of decisions, by its card's id. */
const decideKey = (sessionId: string, id: string) =>
  `decide:${sessionId}:${id}`;

function decisionPages(
  ctx: DecisionsCtx,
  session: SessionRecord,
  cards: NonNullable<SessionRecord["approvals"]>,
): Decision {
  const busy = `approve:${session.id}:pages`;
  const root = `decide:${session.id}:pages`;
  // By the card's id, so a card asked again keeps what was entered on it.
  const idOf = (card: (typeof cards)[number]) =>
    card.approve.id ?? card.approve.act;
  const pages: QuestionPage[] = cards.map((card) => ({
    id: idOf(card),
    question: card.approve.act,
    detail: [
      card.approve.why ?? "",
      card.approve.more ?? "",
      card.approve.link ? `[Open ↗](${card.approve.link})` : "",
    ].filter(Boolean).join("\n\n"),
    options: (card.approve.options ?? []).map((option) => ({
      label: option.label,
      means: option.means,
      recommended: option.recommended,
    })),
  }));
  const option = (page: QuestionPage, label: string) =>
    `${decideKey(session.id, page.id)}:option:${label}`;
  const other = (page: QuestionPage) =>
    `${decideKey(session.id, page.id)}:other`;
  const text = (key: string) => {
    const value = ctx.draft(key);
    return typeof value === "string" ? value.trim() : "";
  };
  const answers = pages.map((page) => ({
    picked: page.options.filter((each) =>
      ctx.draft(option(page, each.label)) === true
    ).map((each) => each.label),
    other: text(other(page)),
  }));
  const step = pageStep(ctx.draft(`${root}:step`), pages.length);
  const sent = decisionsSend(
    cards.map((card) => ({
      seq: card.seq,
      act: card.approve.act,
      options: card.approve.options ?? [],
    })),
    answers,
  );
  const send = async () => {
    if (!sent) return;
    // Words of the user's own are theirs, not a button's.
    const quick = answers.every((each) => !each.other);
    const done = await ctx.tell(
      session,
      sent.text,
      busy,
      undefined,
      [],
      quick,
      sent.seqs.length ? sent.seqs : false,
    );
    if (!done) return;
    for (const page of pages) {
      for (const each of page.options) {
        ctx.setDraft(option(page, each.label), false);
      }
      ctx.setDraft(other(page), "");
    }
    ctx.setDraft(`${root}:step`, "0");
    ctx.refresh();
  };
  return {
    key: root,
    tone: "pitch",
    label: "Decide",
    meta: `${cards.length} decisions`,
    ask: html`<p class="approve-act"><strong>${cards.length} separate decisions,
      one a page</strong></p>`,
    answers: [],
    body: questionPages({
      key: root,
      pages,
      answers,
      step,
      go: (index) => {
        ctx.setDraft(`${root}:step`, String(index));
        ctx.refresh();
      },
      refresh: () => ctx.refresh(),
      draftKey: {
        option: (_index, page, label) => option(page, label),
        other: (_index, page) => other(page),
      },
      otherPlaceholder: "Something else, or ask about it…",
      openWord: "Left open: its card stands",
      send: {
        label: sendLabel(answers),
        title: "Send every answer, as one message: a decision left open " +
          "stands",
        busy: ctx.busy.has(busy),
        run: () => void send(),
      },
    }),
    busy: ctx.busy.has(busy),
  };
}

/**
 * A model the agent suggested for itself (`suggest_model`): Switch, which
 * changes its model as the header's picker does and then tells it, as the
 * user's words, which wakes it if idle; Keep, which tells it the user kept
 * the one it is on.
 */
function modelDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  ask: ApprovalAsk,
): Decision {
  const model = ask.model!;
  const busy = `approve:${session.id}`;
  return {
    key: `model:${session.id}:${model.id}`,
    tone: "pitch",
    label: "Suggests another model",
    ask: html`<p class="approve-act"><strong>Switch to ${model.label}?</strong>
        It is on ${model.fromLabel}.</p>${
      ask.detail ? markdown(ask.detail) : nothing
    }`,
    answers: [{
      label: "Switch",
      title: `Switch it to ${model.label}, and tell it`,
      primary: true,
      key: "y",
      run: async () => {
        const receipt = await ctx.command(
          { kind: "set-model", sessionId: session.id, model: model.id },
          busy,
        );
        if (receipt.status !== "succeeded") return;
        await ctx.tell(
          session,
          `Switched you to ${model.label}. Carry on.`,
          busy,
          undefined,
          [],
          true,
        );
      },
    }, {
      label: `Keep ${model.fromLabel}`,
      title: "Tell it you kept the model it is on",
      key: "x",
      run: () =>
        void ctx.tell(
          session,
          `Kept you on ${model.fromLabel}, not ${model.label}. Carry on.`,
          busy,
          undefined,
          [],
          true,
        ),
    }],
    box: {
      placeholder: "Or tell it something else…",
      send: "Send",
      title: "Send it these words",
      attach: ctx.replyFiles(`approve:${session.id}`),
      run: (text, files) => ctx.tell(session, text, busy, undefined, files),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A change to helm.config.json the agent proposed
 * (`propose_config_change`): the reason, a before/after diff of the keys it
 * changes, a warning for each that loosens what agents may do or who can
 * reach helm, and Apply (restart when idle), Apply and restart now, or
 * Decline. Apply is one command: helm backs the file up into its data
 * directory, writes it, tells the agent, and restarts to load it.
 */
function configDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  ask: ApprovalAsk,
): Decision {
  const config = ask.config!;
  const busy = `approve:${session.id}`;
  // As the update banner counts them: a restart now cuts these off, and
  // each is resumed after it.
  const midTurn =
    [...ctx.sessions.values()].filter((one) =>
      !one.archived && one.id !== session.id &&
      (one.status === "working" || one.status === "listening")
    ).length;
  const apply = (now: boolean) => async () => {
    const receipt = await ctx.command(
      {
        kind: "apply-config",
        sessionId: session.id,
        proposal: config.id,
        ...(now ? { now } : {}),
      },
      busy,
    );
    if (receipt.status !== "succeeded") return;
    const restart = receipt.result?.restart;
    ctx.note(
      restart === "by-hand"
        ? "Applied; restart helm to load it"
        : restart === "now"
        ? "Applied; helm restarts now"
        : "Applied; helm restarts once no session is mid-turn",
    );
  };
  return {
    key: `config:${session.id}:${config.id}`,
    tone: "pitch",
    label: "Proposes a change to helm.config.json",
    ask: html`${
      ask.detail
        ? html`<p class="approve-act"><strong>${ask.detail}</strong></p>`
        : nothing
    }
      <table class="config-diff">
        ${
      config.diff.map((row) =>
        html`
          <tr>
            <th scope="row"><code>${row.path}</code></th>
            <td class="before">${row.before === undefined
              ? html`<em>absent</em>`
              : html`<code>${row.before}</code>`}</td>
            <td class="arrow" aria-label="becomes">→</td>
            <td class="after">${row.after === undefined
              ? html`<em>removed</em>`
              : html`<code>${row.after}</code>`}</td>
          </tr>
        `
      )
    }
      </table>
      ${
      config.warnings.map((warning) =>
        html`
          <p class="config-warning"
            role="alert">${icon("warning")} Loosens access: ${warning}</p>
        `
      )
    }
      <p class="config-restart">${CONFIG_RESTART_NOTE}${
      midTurn > 0
        ? ` ${midTurn} ${
          midTurn === 1 ? "session is" : "sessions are"
        } mid-turn now: restarting now cuts ${
          midTurn === 1 ? "it" : "them"
        } off, and each resumes after.`
        : " No session is mid-turn, so it restarts right away."
    }</p>`,
    answers: [
      {
        label: "Apply",
        title: "Back up and write the change, tell it, and restart helm " +
          "once no session is mid-turn",
        primary: true,
        key: "y",
        run: () => void apply(false)(),
      },
      ...(midTurn > 0
        ? [{
          label: "Apply and restart now",
          title:
            `Write the change and restart helm now, cutting off ${midTurn} ` +
            `mid-turn ${midTurn === 1 ? "session" : "sessions"}`,
          run: () => void apply(true)(),
        }]
        : []),
      {
        label: "Decline",
        title: "Tell it no, as your message",
        key: "x",
        run: () =>
          void ctx.tell(
            session,
            DECLINED_CONFIG_TEXT,
            busy,
            undefined,
            [],
            true,
          ),
      },
    ],
    box: {
      placeholder: "Or tell it something else…",
      send: "Send",
      title: "Send it these words",
      attach: ctx.replyFiles(`approve:${session.id}`),
      run: (text, files) => ctx.tell(session, text, busy, undefined, files),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A hand-off the agent proposed (`propose_handoff`): Hand off, which
 * sends the session it named this one's original request as the user's
 * words and archives this one; Keep here, which tells it to carry on.
 */
function handoffDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  ask: ApprovalAsk,
): Decision {
  const handoff = ask.handoff!;
  const busy = `approve:${session.id}`;
  const target = ctx.sessions.get(handoff.to);
  const title = target?.title ?? handoff.toTitle;
  return {
    key: `handoff:${session.id}:${handoff.to}`,
    tone: "pitch",
    label: "Thinks another session should handle this",
    ask: html`<p class="approve-act">
        <strong>${session.title}</strong> thinks
        <a href="#/s/${handoff.to}">${title}</a>${
      target?.archived ? " (archived)" : ""
    } should handle this.
      </p>${ask.detail ? markdown(ask.detail) : nothing}`,
    answers: [{
      label: "Hand off",
      title: `Send ${title} this session's original request, as your ` +
        "words, and archive this one",
      primary: true,
      key: "y",
      run: async () => {
        const receipt = await ctx.command(
          { kind: "handoff", sessionId: session.id },
          busy,
        );
        if (receipt.status === "succeeded") {
          ctx.note(`Handed to ${title}`);
          location.hash = `#/s/${handoff.to}`;
        }
      },
    }, {
      label: "Keep here",
      title: "Tell it to carry on with the task itself",
      key: "x",
      run: () =>
        void ctx.tell(
          session,
          `Keep here: don't hand this off to ${title}; carry on with it ` +
            "yourself.",
          busy,
          undefined,
          [],
          true,
        ),
    }],
    box: {
      placeholder: "Or tell it something else…",
      send: "Send",
      title: "Send it these words",
      attach: ctx.replyFiles(`approve:${session.id}`),
      run: (text, files) => ctx.tell(session, text, busy, undefined, files),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A message the agent drafted for the user to send someone
 * (`ask_user_to_send`): the draft to edit, Copy, Open where it gave a
 * link, and Sent, which takes it out of Needs you. The box passes their
 * reply back to the agent, as the user's own message. helm sends nothing
 * anywhere: the user does.
 */
function sendDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
  draft: SendDraft,
): Decision {
  const busy = `send:${session.id}`;
  const key = `send:${session.id}:${draft.message}`;
  const text = () => ctx.sendEdits.get(key) ?? draft.message;
  const answers: DecisionAnswer[] = [{
    label: "Copy",
    title: "Copy the message, to paste where you send it",
    primary: true,
    key: "y",
    run: () =>
      // The markdown as written, for GitHub, chat or email; beside it the
      // same drawn as bare HTML, for an editor that pastes formatting.
      writeClipboard(text(), richFor(text())).then(
        () => ctx.note("Copied the message"),
        () => ctx.note("Could not copy: select the text and copy it"),
      ),
  }];
  if (draft.link) {
    const link = draft.link;
    answers.push({
      label: "Open ↗",
      title: `Open ${link}`,
      // A new GitHub issue opens with the draft's title and body in it.
      run: () => void open(prefilledLink(link, text()), "_blank", "noopener"),
    });
  }
  answers.push({
    label: "Sent",
    title: "You sent it: take it out of Needs you",
    key: "x",
    run: () => {
      ctx.forgetSend(key);
      ctx.setRead(session, "done");
      ctx.note(`Marked the message to ${draft.to} sent`);
    },
  });
  // The draft shows drawn, as it will read once sent; Edit shows the
  // markdown to change, Done draws it again. A long one shows folded,
  // with More to show it whole; Copy takes it whole either way.
  const rows = draftRows(text());
  const long = rows > DRAFT_FOLDED_ROWS;
  const whole = ctx.sendOpen.has(key);
  const editing = ctx.sendEditing.has(key);
  const toggleEdit = () => ctx.toggleSendEditing(key);
  return {
    key,
    tone: "action",
    label: `Send to ${plainInline(draft.to)} · ${plainInline(draft.via)}`,
    ask: html`
      ${editing
        ? html`
          <textarea
            class="send-draft ${long && whole ? "whole" : ""}"
            data-key="${key}"
            rows="${long && !whole ? DRAFT_FOLDED_ROWS : rows}"
            aria-label="The message to send ${draft.to}, as markdown"
            .value="${text()}"
            @input="${(event: Event) =>
              ctx.setSendEdit(
                key,
                (event.target as HTMLTextAreaElement).value,
              )}"
          ></textarea>
        `
        : markdown(
          text(),
          undefined,
          `md send-draft-view ${long && !whole ? "folded" : ""}`,
        )}
      <div class="send-draft-tools">
        ${long
          ? html`
            <button
              class="plain small flush decision-more"
              title="${whole ? "Fold the message" : "Show the whole message"}"
              @click="${() => ctx.toggleSendOpen(key)}"
            >${whole ? "Less" : "More"}</button>
          `
          : nothing}
        <button
          class="plain small flush decision-more send-draft-edit"
          title="${editing
            ? "Show the message as it will read"
            : "Change the message, as markdown"}"
          @click="${toggleEdit}"
        >${editing ? icon("check") : icon("pencil")}${editing
          ? "Done"
          : "Edit"}</button>
      </div>
    `,
    answers,
    box: {
      placeholder: `${draft.to}'s reply, to pass on…`,
      send: "Pass to agent",
      title: `Send it ${draft.to}'s reply, as your message`,
      run: async (reply) => {
        const sent = await ctx.tell(
          session,
          `${draft.to} replied on ${draft.via}:\n\n${reply}`,
          busy,
        );
        if (sent) ctx.setSendEdit(key, undefined);
        return sent;
      },
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * A wait of the session's own that reached its deadline with nothing it
 * waited on having happened: Wake now, or Stop waiting.
 */
function deadlineDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision | null {
  if (!session.asks || session.awaits?.kind !== "deadline") return null;
  const awaits = session.awaits;
  const busy = `wait:${session.id}`;
  const act = (action: "wake" | "stop") => () =>
    ctx.command({ kind: "wait", sessionId: session.id, action }, busy);
  return {
    key: `deadline:${session.id}`,
    tone: "wait",
    label: `Its wait ran out: nothing happened in ${awaits.days}d`,
    ask: html`<p>It waited for: ${inlineMarkdown(awaits.summary)}</p>`,
    answers: [{
      label: "Wake now",
      title: "Wake it, saying its wait ran out",
      primary: true,
      key: "y",
      run: act("wake"),
    }, {
      label: "Stop waiting",
      title: "Leave it be: it waits on nothing now",
      key: "x",
      run: act("stop"),
    }],
    box: {
      placeholder: "Tell it something different…",
      send: "Send",
      title: "Wake it with these words",
      attach: ctx.replyFiles(`deadline:${session.id}`),
      run: (text, files) => ctx.tell(session, text, busy, undefined, files),
    },
    busy: ctx.busy.has(busy),
  };
}

/**
 * The box on a pitch or plan's card, in the chat and on the overview alike:
 * the user's words go as notes with an Approve, or as a push back, and the
 * button they press is the decision helm records and tells the agent.
 */
export function markBox(
  mark: OverviewMark,
  attach: AttachTarget,
  pushBack: SteerBox["run"],
  approve: SteerBox["run"],
): SteerBox {
  return {
    placeholder: "Notes to approve with, or what to change…",
    send: "Push back",
    title: `Send, and record that you pushed back on this ${mark.label}: ` +
      `it is not approved`,
    attach,
    run: pushBack,
    approve: {
      send: "Approve with notes",
      title: `Approve this ${mark.label}, with these words as your notes`,
      run: approve,
    },
  };
}

/**
 * A pitch or plan the agent marked, waiting on the user's decision, in
 * the chat: what it says (whole behind "Read it all"), Approve, and words
 * that push back on it.
 */
function markDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision | null {
  const awaits = session.awaits;
  if (
    !session.asks || (awaits?.kind !== "pitch" && awaits?.kind !== "plan")
  ) {
    return null;
  }
  const mark = ctx.overviews.get(session.id)?.marks.find((each) =>
    each.seq === awaits.mark
  );
  if (!mark) return null;
  const busy = `decide:${mark.seq}`;
  return {
    key: `mark:${mark.seq}`,
    tone: "pitch",
    label: `Its ${mark.label} v${mark.version} waits on you`,
    ask: markdown(mark.text),
    long: mark.text.length > 500 || mark.text.split("\n").length > 10,
    answers: [{
      label: "Approve",
      title: `Approve this ${mark.label}`,
      primary: true,
      key: "y",
      // With words in the box, Approve sends them as its notes: it never
      // drops what the user wrote.
      draft: "approve",
      run: () => ctx.approve(session.id, mark),
    }],
    box: markBox(
      mark,
      ctx.replyFiles(`mark:${session.id}:${mark.seq}`),
      (text, files) => ctx.pushBack(session.id, mark, text, files),
      (text, files) => ctx.approveWith(session.id, mark, text, files),
    ),
    quiet: [{
      label: "Open the overview",
      title: "See it with its reviews and what changed",
      run: () => ctx.setView(session.id, "overview"),
    }],
    busy: ctx.busy.has(busy),
  };
}

/**
 * The question a session's last words ended on, when that is why it waits
 * on the user: the question whole, the words before it, and answers that
 * fit it: its choices, Yes and No for a plain yes-or-no question, or for
 * an open one only the box. A quiet "Not a question" marks it done when
 * helm read wrong.
 */
function questionDecision(
  ctx: DecisionsCtx,
  session: SessionRecord,
): Decision | null {
  if (!session.asks || session.awaits || !session.question) return null;
  const question = session.question;
  // Away from its own page the chat is not loaded: helm sends the message
  // that asked with the session, so the card reads the same everywhere.
  const shown = newestWords(ctx, session);
  const asked = session.asked;
  const words = shown.text || !asked
    ? shown
    : { text: asked.text, seq: asked.seq };
  const quoted = { quote: question, seq: words.seq };
  const busy = `answer:${session.id}`;
  const read = readQuestion(question, words.text);
  const parts = questionParts(question, words.text);
  const answer = (each: QuickAnswer) => () => {
    ctx.tell(session, each.text, busy, quoted, [], true);
  };
  // Separate decisions, each with its own recommendation: a page each,
  // never one choice among them.
  const body = read.kind === "decisions"
    ? proseDecisions(ctx, session, read.items, busy, quoted)
    : undefined;
  const answers: DecisionAnswer[] = read.kind === "choices"
    ? read.choices.map((each) => ({
      label: plainInline(each.label),
      title: `Answer: ${each.text}`,
      run: answer(each),
    }))
    : read.kind === "yes-no"
    ? [{
      label: YES.label,
      title: "Answer yes, with the question quoted",
      primary: true,
      key: "y",
      run: answer(YES),
    }, {
      label: NO.label,
      title: "Answer no, with the question quoted",
      key: "x",
      run: answer(NO),
    }]
    : [];
  return {
    key: `question:${session.id}:${question}`,
    tone: "asks",
    label: "Asks you",
    ...(asked ? { meta: askedMeta(asked, Date.now()) } : {}),
    ask: markdown(parts.ask),
    lead: parts.lead,
    // Asked before: the message that first asked it is where it was laid
    // out, so its words close the context, which is what shows folded.
    context: asked?.first
      ? `${parts.context}\n\n**When it first asked, ${
        ago(asked.first.at)
      }:**\n\n${
        // All of that message but its closing paragraph, the question.
        asked.first.text.split(/\n\s*\n/).slice(0, -1).join("\n\n") ||
        asked.first.text}`.trim()
      : parts.context,
    answers,
    ...(body ? { body } : {}),
    other: read.kind === "choices",
    box: {
      placeholder: read.kind === "open"
        ? "Your answer…"
        : "Tell it something different…",
      main: read.kind === "open",
      send: read.kind === "open" ? "Answer" : "Send",
      title: "Send, with the question quoted",
      attach: ctx.replyFiles(`question:${session.id}`),
      run: (text, files) => ctx.tell(session, text, busy, quoted, files),
    },
    quiet: [{
      label: "Not a question",
      title: "It asks nothing: mark it done, as Mark as done does",
      run: () => ctx.setRead(session, "done"),
    }],
    busy: ctx.busy.has(busy),
  };
}

/** A prose ask's separate decisions as pages, sent as one message. */
function proseDecisions(
  ctx: DecisionsCtx,
  session: SessionRecord,
  items: DecisionItem[],
  busy: string,
  quoted: { quote: string; seq?: number },
): TemplateResult {
  const root = `prose:${session.id}:${askKey(quoted.quote)}`;
  const pages = proseDecisionPages(items);
  const option = (page: QuestionPage, label: string) =>
    `${root}:${page.id}:option:${label}`;
  const other = (page: QuestionPage) => `${root}:${page.id}:other`;
  const answers = pages.map((page) => {
    const words = ctx.draft(other(page));
    return {
      picked: page.options.filter((each) =>
        ctx.draft(option(page, each.label)) === true
      ).map((each) => each.label),
      other: typeof words === "string" ? words.trim() : "",
    };
  });
  const text = proseDecisionsSend(pages, answers);
  return questionPages({
    key: root,
    pages,
    answers,
    step: pageStep(ctx.draft(`${root}:step`), pages.length),
    go: (index) => {
      ctx.setDraft(`${root}:step`, String(index));
      ctx.refresh();
    },
    refresh: () => ctx.refresh(),
    draftKey: {
      option: (_index, page, label) => option(page, label),
      other: (_index, page) => other(page),
    },
    otherPlaceholder: "Something else…",
    openWord: "Left open",
    send: {
      label: sendLabel(answers),
      title: "Send every answer, as one message, with the question quoted",
      busy: ctx.busy.has(busy),
      run: () => {
        if (!text) return;
        const quick = answers.every((each) => !each.other);
        void ctx.tell(session, text, busy, quoted, [], quick);
      },
    },
  });
}

/**
 * When a question was asked, and how often: "asked 2 h ago", or "asked 23
 * times since 16 h ago", for one restated at the end of later reports.
 */
export function askedMeta(
  asked: NonNullable<SessionRecord["asked"]>,
  now: number,
): string {
  return asked.first && asked.times > 1
    ? `asked ${asked.times} times since ${ago(asked.first.at, now)}`
    : `asked ${ago(asked.at, now)}`;
}

/** The agent's newest words in the open session's chat, if they show. */
function newestWords(
  ctx: DecisionsCtx,
  session: SessionRecord,
): { text: string; seq?: number } {
  const reply = ctx.currentId === session.id
    ? newestReply(ctx.transcript)
    : null;
  return reply && !reply.streaming
    ? { text: reply.text, seq: reply.seq }
    : { text: "" };
}

export function heldCardView(ctx: DecisionsCtx, act: HeldAct): TemplateResult {
  return heldCard(act, {
    busy: ctx.busy.has(act.id),
    expanded: ctx.expandedHeld,
    toggle: (key) => ctx.toggleHeld(key),
    answer: (decision, card, always) => ctx.answer(act, decision, card, always),
    alwaysAllow: ctx.alwaysAllow(act),
    draft: (key) => ctx.draft(key),
    setDraft: (key, value) => ctx.setDraft(key, value),
    refresh: () => ctx.refresh(),
    press: (id) => ctx.pressSend(id),
  });
}

export function openPanelCardView(
  ctx: DecisionsCtx,
  panel: OpenPanel,
  question?: { facts: QuestionFacts; compact: boolean },
  home = false,
): TemplateResult {
  return openPanelCard(panel, {
    ...(question ? { question } : {}),
    home,
    busy: ctx.busy.has(panel.id),
    draft: (key) => ctx.draft(key),
    expanded: ctx.expandedHeld,
    toggle: (key) => ctx.toggleHeld(key),
    send: (card) => ctx.panelSend(panel, card),
    press: () => ctx.pressSend(panel.id),
    close: () => ctx.closePanel(panel),
    go: (stack) => ctx.panelGo(panel, stack),
    ...ctx.panelRefresh(panel),
    reload: () => ctx.panelReload(panel),
  });
}
