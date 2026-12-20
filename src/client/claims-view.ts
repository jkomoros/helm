/**
 * The claims view: what helm takes the human to have said about how agents
 * should work, the words behind each claim, how claims bear on each other,
 * and the questions only the human can settle. Every button here is a
 * command through the one socket, like a prompt; the page decides nothing.
 *
 * It renders into the app's own tree (no element of its own), so its fields
 * keep their drafts across a reload like every other field.
 */

import { html, nothing, svg, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import type {
  Claim,
  ClaimLink,
  ClaimsSnapshot,
  ClaimsSummary,
  ContextNote,
  Decision,
  Effect,
  LinkType,
  NextItem,
  OptionEffect,
  Proposal,
  Question,
  Reply,
  Resolution,
  Scope,
  Score,
  Source,
  Wording,
} from "../host/claims/types.ts";
import {
  classedByHuman,
  isAside,
  looksOutward,
  REPLY_AGENT,
  SENT_TAG,
} from "../host/claims/policy.ts";
import { repeatsAfterTold, saidOf, saidText } from "../host/claims/score.ts";
import type { Receipt } from "../host/types.ts";
import { byPriority, clusterOf, layoutGraph } from "./claims-graph.ts";
import type { NewCommand } from "./connection.ts";
import type { Drafts } from "./drafts.ts";
import { keycap } from "./keycaps.ts";
import type { AnyShortcutId } from "./shortcuts.ts";

/** Where the page shows something: the four places, and the rest under More. */
type Tab =
  | "next"
  | "told"
  | "waiting"
  | "aside"
  | "record"
  | "questions"
  | "hotspots"
  | "gone"
  | "suggestions"
  | "instructions";

/**
 * Where a claim stands, finer than the page's places: the cards' buttons
 * differ by it. The person sees only `stateWord`'s four words.
 */
type State =
  | "proposed"
  | "held"
  | "active"
  | "unsettled"
  | "aside"
  | "gone";

/** How many cards a round of Next holds; it shows them one at a time. */
const NEXT_SHOWN = 5;

/** The two answers to "which kind is it", in words for the human. */
const TEACH_WHY =
  "It is about how agents work. Agents are taught it from their next session.";
const RECORD_WHY =
  "It would let agents act on their own (push, post, delete…), so helm " +
  "records it as yours but doesn't tell agents.";

/** What each kind of set-aside item is, in words for the human. */
const CLASS_WORDS = {
  feature: "a feature request",
  mechanism: "something to enforce mechanically",
} as const;
/** Which agent did something, in words for the human. */
function agentWords(by: string): string {
  return by === REPLY_AGENT ? "a model, from your note" : `the ${by}, a model`;
}
const FEATURE_WHY =
  "It asks for a product to change (helm, say), not for agents to work " +
  "differently. It is set aside, told to no agent and not proposed again; " +
  "you can send it to be built from the Not a claim tab.";
const MECHANISM_WHY =
  "It should be enforced by a mechanism (a hook, a guard, a check), not " +
  "left to an agent remembering. It is set aside, told to no agent and not " +
  "proposed again; you can send it to be built from the Not a claim tab.";

/**
 * What a set-aside item becomes when sent to be built: the human's own
 * quotes under a tag, for them to read and change in the feedback box
 * before it goes to the orchestrator as their message.
 */
export function buildRequest(claim: Claim): string {
  const quotes = claim.sources.filter((source) => source.stance === "for")
    .slice(-4).map((source) =>
      source.quote.split("\n").map((line) => `> ${line}`).join("\n")
    );
  return [
    `${SENT_TAG}: ${
      claim.class === "mechanism"
        ? "a rule to enforce mechanically (a hook, a guard or a check), not to leave to agents remembering"
        : "a feature request"
    }.`,
    ...(quotes.length > 0 ? ["What I typed:", ...quotes] : []),
    `${
      claim.integrity === "owner"
        ? "As I put it in Claims"
        : "As helm summed it up (a model's wording)"
    }: “${claim.text}” [claim ${claim.id}, #/claims]`,
  ].join("\n\n");
}

/** The ⓘ beside "Yes, just record it", for screens that show no title. */
const recordInfo = () =>
  html`<helm-info .label="${"Why just record it"}" .content="${RECORD_WHY}"></helm-info>`;

/**
 * The page's places. The first four are the tab row; the rest sit under
 * More, for when the person wants to look around.
 */
const TABS: { tab: Tab; label: string; about: string; more?: true }[] = [
  {
    tab: "next",
    label: "Next",
    about: "One card at a time, five to a round. Nothing reaches an agent " +
      "until you press the button on its card.",
  },
  {
    tab: "told",
    label: "Told",
    about: "Told to agents: what new sessions are told.",
  },
  {
    tab: "waiting",
    label: "Waiting",
    about: "Waiting for you: on record, and told to no agent yet. Some were " +
      "worded by a model from what you typed, some prepared from your " +
      "earlier transcripts, some said two ways. Each comes to Next when it " +
      "is worth asking; you can also decide one here.",
  },
  {
    tab: "aside",
    label: "Not a claim",
    about: "Things you typed that ask for a product to change, or for a " +
      "mechanism to enforce something. Kept with your words, offered on " +
      "Next no more and told to no agent. Say one is a claim after all, or " +
      "send it to be built.",
  },
  {
    tab: "record",
    label: "On record only",
    more: true,
    about: "Yours, kept, and told to no agent, because each would let " +
      "agents act on their own (pushing, merging, posting, deleting). A " +
      "claim must not stand in for your go on each such act.",
  },
  {
    tab: "questions",
    label: "Questions",
    more: true,
    about: "Where what you have said points two ways, or is not yet clear. " +
      "The ones that matter most and are most in doubt come first. An " +
      "answer can be taken back.",
  },
  {
    tab: "hotspots",
    label: "Hotspots",
    more: true,
    about: "Every claim in play, ranked by how much rides on it times how " +
      "likely it is to be wrong as written. Pick one to see why.",
  },
  {
    tab: "gone",
    label: "Gone",
    more: true,
    about: "Turned down or replaced. Kept so they are not proposed again.",
  },
  {
    tab: "suggestions",
    label: "Gardener",
    more: true,
    about: "An agent that reads the claims most in doubt and drafts " +
      "resolutions, links, merges, scopes and questions. It only proposes: " +
      "nothing here changes a claim until you accept it.",
  },
  {
    tab: "instructions",
    label: "Instructions",
    more: true,
    about: "The document helm generates from the claims told to agents. " +
      "Each session is given a fixed preamble and the lines that reach its " +
      "repository and provider. helm never writes to your CLAUDE.md or " +
      "AGENTS.md.",
  },
];

const LINK_WORDS: Record<LinkType, string> = {
  restsOn: "rests on",
  refines: "refines",
  conflictsWith: "conflicts with",
  related: "is related to",
};

const EFFECT_WORDS: Record<Effect, string> = {
  keep: "Keep it as written",
  withdraw: "Drop it",
  narrow: "Replace it with words I type",
  replace: "Replace it with another claim",
};

type Reach = "inward" | "outward";

export interface ClaimsPaneOptions {
  command(command: NewCommand, busyKey?: string): Promise<Receipt>;
  /** Asks helm for the claims again, with one claim's whole record if named. */
  ask(claimId?: string): void;
  /**
   * Opens the feedback box holding `text`, for the human to read, change
   * and send to the orchestrator. `claimId` is the set-aside item it is for.
   */
  send(text: string, claimId: string): void;
  update(): void;
  drafts: Drafts;
  busy: Set<string>;
}

function stateOf(claim: Claim): State {
  if (claim.status === "superseded" || claim.status === "retracted") {
    return "gone";
  }
  if (isAside(claim)) return "aside";
  if (claim.integrity === "unscreened") return "proposed";
  if (claim.active) return "active";
  if (claim.status === "standing") return "held";
  return "unsettled";
}

/** The place a claim is listed in. */
export function placeOf(claim: Claim): Tab {
  const state = stateOf(claim);
  switch (state) {
    case "gone":
    case "aside":
      return state;
    case "active":
      return "told";
    case "held":
      return claim.outward === true ? "record" : "waiting";
    default:
      return "waiting";
  }
}

/**
 * The one word a card uses for where a claim stands: four for the places,
 * and Gone. The finer states (proposed, held, unsettled) are all "waiting
 * for you" to the person; the title says which, for whoever asks.
 */
export function stateWord(claim: Claim): { word: string; title: string } {
  switch (placeOf(claim)) {
    case "told":
      return {
        word: "told to agents",
        title: "In the instructions new sessions are given.",
      };
    case "record":
      return {
        word: "on record only",
        title: "Yours, kept, and told to no agent: it would let agents act " +
          "on their own.",
      };
    case "aside":
      return {
        word: "not a claim",
        title: "A feature request or something to enforce mechanically, " +
          "kept with your words.",
      };
    case "gone":
      return {
        word: "gone",
        title: "Turned down or replaced. Kept so it is not proposed again.",
      };
    default:
      return {
        word: "waiting for you",
        title: claim.integrity === "unscreened"
          ? "Worded by a model from what you typed. Told to no agent until you say yes."
          : claim.status === "standing"
          ? "On record and told to no agent until you say yes."
          : "Not clear or consistent enough to tell agents yet.",
      };
  }
}

function day(date: string | null | undefined): string {
  return date ? date.slice(0, 10) : "";
}

function when(date: string | null): string {
  return date ? date.slice(0, 16).replace("T", " ") : "never";
}

/** A scope as the line the scope field reads back. */
export function scopeLine(scope: Scope): string {
  const names = [
    ...(scope.repos ?? []).map((name) => `repo:${name}`),
    ...(scope.providers ?? []).map((name) => `provider:${name}`),
  ].join(", ");
  if (!names) return scope.when ? `everywhere (${scope.when})` : "everywhere";
  return scope.when ? `${names} (${scope.when})` : names;
}

interface Answering {
  option?: number;
  decisions: Map<
    string,
    {
      effect: Effect;
      by?: string;
      reach?: Reach;
      /** What the option picked drafted for a narrowing, to start from. */
      draft?: string;
      draftScope?: Scope;
    }
  >;
}

/** One claim's part in a resolution or an answer, as a card shows it. */
interface ChangeRow {
  /** Where its fields keep their drafts. */
  key: string;
  claimId: string;
  effect: "keep" | "withdraw" | "revise" | "add" | "replace";
  /** Drafted words and scope, for `revise` and `add`. */
  text?: string;
  scope?: Scope;
  /** For `replace`: the claim that takes its place. */
  by?: string;
}

function nextKey(item: NextItem): string {
  switch (item.kind) {
    case "affirm":
      return `a:${item.claimId}`;
    case "resolution":
      return `r:${item.resolutionId}`;
    case "question":
      return `q:${item.questionId}`;
    case "proposal":
      return `p:${item.proposalId}`;
    case "link":
      return `l:${item.linkId}`;
    case "wording":
      return `w:${item.wordingId}`;
  }
}

export class ClaimsPane {
  snapshot: ClaimsSnapshot | null = null;
  #options: ClaimsPaneOptions;
  #tab: Tab | null = null;
  #editing: string | null = null;
  /** Claims whose whole record is shown. */
  #open = new Set<string>();
  /** The claim picked in the hotspot view. */
  #picked: string | null = null;
  #answering = new Map<string, Answering>();
  /**
   * The round of Next being worked through: the keys of its cards, fixed
   * when it starts, so deciding one does not reshuffle the rest.
   */
  #round: string[] = [];
  /** The key of the card shown. */
  #at: string | null = null;
  /** Cards an agent's reply set aside that the person has carried on past. */
  #passed = new Set<string>();
  /** The alternative shown on each resolution's card. */
  #alternative = new Map<number, number>();
  #graph = true;
  /**
   * An agent's words the user may turn into a claim, shown beside the add
   * box and never put in it: a claim counts only words the user typed.
   */
  #beside: string | null = null;
  /** The add box is open. */
  #adding = false;

  constructor(options: ClaimsPaneOptions) {
    this.#options = options;
  }

  /** Shows the add box with `text`, the agent's words, beside it. */
  startFrom(text: string): void {
    this.#beside = text;
    this.#adding = true;
  }

  /** Shows the queue of things to decide. */
  showNext(): void {
    this.#tab = "next";
  }

  /** Whether Next is what shows, so its keys are live. */
  onNext(): boolean {
    return this.snapshot !== null && (this.#tab ?? "next") === "next";
  }

  /**
   * A Next key: presses the button on the card shown that carries it, as a
   * click would, so the card's template stays the one place that says what
   * "yes" means there. `note` goes into the card's note box.
   */
  key(what: "yes" | "no" | "next" | "previous" | "note"): void {
    const pane = document.querySelector("main.claims");
    if (!pane) return;
    if (what === "note") {
      pane.querySelector<HTMLInputElement>(
        ".next-current .claim-context input",
      )?.focus();
      return;
    }
    const data = { yes: "y", no: "x", next: "j", previous: "k" }[what];
    const scope = what === "next" || what === "previous"
      ? pane
      : pane.querySelector(".next-current");
    const button = scope?.querySelector<HTMLButtonElement>(
      `button[data-key="${data}"]`,
    );
    if (button && !button.disabled) button.click();
  }

  /** A key's cap on a button, shown only on Next, where the key works. */
  #cap(id: AnyShortcutId): TemplateResult | typeof nothing {
    return (this.#tab ?? "next") === "next" ? keycap(id) : nothing;
  }

  /** A newer summary than the claims held: they are asked for again. */
  summarized(summary: ClaimsSummary): void {
    if (this.snapshot?.summary.revision !== summary.revision) {
      this.#options.ask(this.snapshot?.detail?.claimId);
    }
  }

  #draft(key: string): string {
    const value = this.#options.drafts.get(key);
    return typeof value === "string" ? value : "";
  }

  #redraw(): void {
    this.#options.update();
  }

  async #run(command: NewCommand, busyKey: string, drafts?: string) {
    const receipt = await this.#options.command(command, busyKey);
    if (receipt.status === "succeeded" && drafts) {
      this.#options.drafts.clear(drafts);
      // The fields are filled from their drafts only when new.
      this.#editing = null;
    }
    this.#redraw();
    return receipt;
  }

  /** A field's draft if the human has typed in it, else what it started with. */
  #field(key: string, kept: string): string {
    const typed = this.#options.drafts.get(key);
    return typeof typed === "string" ? typed : kept;
  }

  /** Loading the seed tells agents nothing, so it is one step. */
  #seedBanner(count: number): TemplateResult {
    const busy = this.#options.busy.has("claims:import");
    return html`
      <button
        class="primary"
        ?disabled="${busy}"
        @click="${async () => {
          const receipt = await this.#run(
            { kind: "claims-import" },
            "claims:import",
          );
          if (receipt.status === "succeeded") {
            this.#tab = "next";
            this.#redraw();
          }
        }}"
      >Load the ${count > 0
        ? `${count} `
        : ""}prepared claims to review</button>
    `;
  }

  #claimOf(id: string): Claim | undefined {
    return this.snapshot?.claims.find((claim) => claim.id === id);
  }

  // Small pieces

  /**
   * The two answers to "which kind is it". Whatever was flagged only decides
   * which of the two is drawn as the likelier; the human still picks one.
   */
  #reachButtons(
    claim: Pick<Claim, "id" | "flagged">,
    send: (reach: Reach) => void,
    busy: boolean,
  ): TemplateResult {
    return html`
      <button
        class="${claim.flagged ? "" : "primary"}"
        ?disabled="${busy}"
        title="${TEACH_WHY}"
        @click="${() => send("inward")}"
      >Yes, teach agents</button>
      <button
        class="${claim.flagged ? "primary" : ""}"
        ?disabled="${busy}"
        title="${RECORD_WHY}"
        @click="${() => send("outward")}"
      >Yes, just record it</button>
      ${recordInfo()}
    `;
  }

  #source(source: Source, withContext: boolean): TemplateResult {
    return html`
      <blockquote class="${source.stance === "against" ? "against" : ""}">
        ${withContext && source.context
          ? html`
            <p class="agent-turn"
              title="Shown so you can judge the quote. It is not evidence.">
              <span class="chip">the agent had said</span>
              <span class="context">${source.context}</span>
            </p>
          `
          : nothing} ${source.stance === "against"
          ? html`
            <span class="chip">against</span>
          `
          : nothing}<span class="quote">${source.quote}</span>
        <footer>
          ${[
            day(source.statedAt),
            source.repo,
            source.kind === "seed"
              ? "you typed, found in earlier transcripts"
              : source.kind === "typed"
              ? "you typed into a session"
              : "you typed here",
          ].filter(Boolean).join(" · ")} ${source.sessionId
            ? html`
              · <a href="#/s/${source.sessionId}">session</a>
            `
            : nothing}
        </footer>
      </blockquote>
    `;
  }

  #sources(claim: Claim): TemplateResult {
    const all = this.#open.has(claim.id);
    const shown = all ? claim.sources : claim.sources.slice(0, 2);
    // A model's wording is judged against what it was reading.
    const withContext = all || claim.integrity === "unscreened";
    return html`
      ${claim.sources.length === 0
        ? html`
          <p class="claim-note">Nothing you typed is on record for this.</p>
        `
        : shown.map((source) => this.#source(source, withContext))}
    `;
  }

  /**
   * What the human has typed about something, each message with the reply
   * an agent gave it, and the box to say more. The reply is an agent's
   * words and is marked so; only the human's messages are ever evidence.
   */
  #notes(
    target: ContextNote["target"],
    placeholder: string,
    /** The resolution whose card this is on, which needs no pointer to itself. */
    onCard?: number,
  ): TemplateResult {
    const key = `claims:note:${target.kind}:${target.id}`;
    const snapshot = this.snapshot;
    const notes = (snapshot?.context ?? []).filter((note) =>
      note.target.kind === target.kind && note.target.id === target.id
    );
    const replies = new Map(
      (snapshot?.replies ?? []).map((reply) => [reply.noteId, reply]),
    );
    const spent = snapshot?.summary.replies;
    const answered = target.kind === "claim" || target.kind === "question" ||
      target.kind === "resolution";
    const answers = answered && (spent?.max ?? 0) > 0;
    return html`
      <div class="claim-context">
        ${notes.map((note) => {
          const reply = replies.get(note.id);
          const drafted = reply?.resolutionId != null &&
            reply.resolutionId !== onCard &&
            snapshot?.resolutions.some((resolution) =>
              resolution.id === reply.resolutionId
            );
          return html`
            <p class="claim-note typed">
              <span class="chip">you</span> ${note.text}
              <span class="muted">${day(note.ts)}</span>
            </p>
            ${!reply ? nothing : reply.state === "waiting"
              ? html`
                <p class="claim-note reply">
                  ${spent && spent.today >= spent.max
                    ? `Kept. Today's ${spent.max} replies are spent, so an agent will answer when there is room.`
                    : "Kept. An agent is reading it…"}
                </p>
              `
              : reply.state === "failed"
              ? html`
                <p class="claim-note reply">
                  ${reply.text ?? "No answer came back. Your note is kept."}
                </p>
              `
              : html`
                <p class="claim-note reply"
                  title="An agent's words. Shown to help you decide; never evidence, never a claim.">
                  <span class="chip">an agent's reply</span> ${reply.text}
                  ${drafted
                    ? html`
                      <button
                        class="plain"
                        @click="${() => {
                          this.#focus(`r:${reply.resolutionId}`);
                          this.#tab = "next";
                          this.#redraw();
                        }}"
                      >See what it drafted</button>
                    `
                    : nothing}
                </p>
                ${this.#outcome(reply)}
              `}
          `;
        })}
        <form
          class="claim-actions"
          @submit="${(event: Event) => {
            event.preventDefault();
            const text = this.#draft(key);
            if (!text.trim()) return;
            const field = (event.target as Element).querySelector("input");
            this.#run({ kind: "claim-context", target, text }, key, key)
              .then((receipt) => {
                if (receipt.status === "succeeded" && field) field.value = "";
              });
          }}"
        >
          <input
            data-draft="${key}"
            placeholder="${placeholder}"
            title="${answers || !answered
              ? ""
              : "Kept as your note: no agent is on to answer it."}"
          >
          <button ?disabled="${this.#options.busy.has(key)}">
            ${answers ? "Say" : "Add note"}
          </button>
        </form>
      </div>
    `;
  }

  /**
   * What helm did with an agent's answer beyond showing it, in helm's own
   * words: the agent's reply cannot be trusted to say what happened. Where
   * it set a proposal aside, the press that takes that back is here.
   */
  #outcome(reply: Reply): TemplateResult | typeof nothing {
    const outcome = reply.outcome;
    if (!outcome) return nothing;
    if (outcome.kind === "no-drop") {
      return html`
        <p class="claim-note reply outcome">
          <span class="chip">helm</span> Nothing was drafted or changed. No
          agent is told this proposal: to drop it, press “No” on its card.
        </p>
      `;
    }
    const what = CLASS_WORDS[outcome.class];
    if (outcome.kind === "suggested") {
      return html`
        <p class="claim-note reply outcome">
          <span class="chip">helm</span> Nothing has changed: this claim is
          yours, or agents are told it. A suggestion to set it aside as ${what}
          is waiting for your yes or no.
        </p>
      `;
    }
    const claim = this.#claimOf(outcome.claimId);
    const stands = claim !== undefined && isAside(claim) &&
      claim.classBy === REPLY_AGENT;
    return html`
      <p class="claim-note reply outcome">
        <span class="chip">helm</span>
        ${stands
          ? html`
            Not a claim: <b>${what}</b>. No agent was ever told it, so nothing
            they are told changed. It is kept under Not a claim.
            <button
              ?disabled="${this.#options.busy.has(outcome.claimId)}"
              title="It is about how agents work after all. It comes back as a proposal for you to affirm, and no agent sets it aside again."
              @click="${() =>
                this.#run({
                  kind: "claim-update",
                  claimId: outcome.claimId,
                  action: "reclaim",
                }, outcome.claimId)}"
            >Undo: it is a claim after all</button>
          `
          : claim && !isAside(claim) && classedByHuman(claim)
          ? `It was set aside as ${what}. You said it is a claim after all, so no agent sets it aside again.`
          : `It was set aside as ${what}.`}
      </p>
    `;
  }

  #score(score: Score | undefined, open: boolean): TemplateResult {
    if (!score) return html``;
    return html`
      <div class="claim-score">
        <span title="How much rides on it, times how likely it is to be wrong as written">
          priority <b>${score.priority}</b> = load ${score.load} × uncertainty
          ${score.uncertainty}
        </span>
        ${open
          ? html`
            <ul>
              ${score.reasons.map((reason) =>
                html`
                  <li>${reason}</li>
                `
              )}
            </ul>
          `
          : nothing}
      </div>
    `;
  }

  #linkRow(link: ClaimLink, from: string): TemplateResult {
    const other = link.from === from ? link.target : link.from;
    const words = link.from === from
      ? LINK_WORDS[link.type]
      : link.type === "restsOn"
      ? "is rested on by"
      : link.type === "refines"
      ? "is refined by"
      : LINK_WORDS[link.type];
    const key = `link:${link.id}`;
    const busy = this.#options.busy.has(key);
    const settle = (state: "confirmed" | "rejected") => () =>
      this.#run({ kind: "claim-link", linkId: link.id, state }, key);
    return html`
      <li class="claim-link ${link.state}">
        <span>
          ${words}
          <a
            href="#/claims"
            @click="${(event: Event) => {
              event.preventDefault();
              this.#pick(other);
            }}"
          >${this.#claimOf(other)?.text ?? other}</a>
        </span>
        <span class="muted">
          ${link.state === "confirmed"
            ? `confirmed · stated by ${link.by}`
            : `${link.state} by ${link.by}`}${link.why ? ` · ${link.why}` : ""}
        </span>
        ${link.state === "proposed"
          ? html`
            <button class="small" data-key="y" ?disabled="${busy}" @click="${settle(
              "confirmed",
            )}">
              Confirm ${this.#cap("claims-yes")}
            </button>
            <button class="plain small" data-key="x" ?disabled="${busy}"
              @click="${settle(
                "rejected",
              )}">No ${this.#cap("claims-no")}</button>
          `
          : link.state === "confirmed"
          ? html`
            <button class="plain small" ?disabled="${busy}"
              @click="${settle(
                "rejected",
              )}">Remove</button>
          `
          : nothing}
      </li>
    `;
  }

  #links(claim: Claim): TemplateResult {
    const links = (this.snapshot?.links ?? []).filter((link) =>
      (link.from === claim.id || link.target === claim.id) &&
      link.state !== "rejected"
    );
    const key = `claims:link:${claim.id}`;
    return html`
      <h3>How it bears on other claims</h3>
      ${links.length === 0
        ? html`
          <p class="claim-note">No links.</p>
        `
        : html`
          <ul class="claim-links">
            ${links.map((link) => this.#linkRow(link, claim.id))}
          </ul>
        `}
      <form
        class="claim-actions"
        @submit="${(event: Event) => {
          event.preventDefault();
          const target = this.#draft(`${key}:target`).trim();
          const type = (this.#draft(`${key}:type`) || "restsOn") as LinkType;
          if (!target) return;
          this.#run(
            {
              kind: "claim-link",
              add: { from: claim.id, type, target },
            },
            key,
            key,
          );
        }}"
      >
        <label>This claim
          <select data-draft="${key}:type">
            ${(Object.keys(LINK_WORDS) as LinkType[]).map((type) =>
              html`
                <option value="${type}">${LINK_WORDS[type]}</option>
              `
            )}
          </select>
        </label>
        <input
          data-draft="${key}:target"
          list="claim-ids"
          placeholder="the id of another claim"
        >
        <button ?disabled="${this.#options.busy.has(key)}">Add link</button>
      </form>
    `;
  }

  #history(claim: Claim): TemplateResult {
    const detail = this.snapshot?.detail;
    if (detail?.claimId !== claim.id) {
      return html`
        <p class="claim-note">Loading its history…</p>
      `;
    }
    return html`
      <h3>History</h3>
      <ol class="claim-history">
        ${detail.history.map((change) =>
          html`
            <li>
              <span class="muted">${when(change.ts)}</span>
              <b>${change.actor}</b> ${change.action}
              ${change.after
                ? html`
                  <code>${Object.entries(change.after).map(([key, value]) =>
                    `${key}: ${JSON.stringify(value)}`
                  ).join(", ").slice(0, 300)}</code>
                `
                : nothing} ${change.note
                ? html`
                  <span class="muted">${change.note}</span>
                `
                : nothing}
            </li>
          `
        )}
      </ol>
    `;
  }

  #toggle(claimId: string): void {
    if (!this.#open.delete(claimId)) {
      this.#open.add(claimId);
      this.#options.ask(claimId);
    }
    this.#redraw();
  }

  #pick(claimId: string): void {
    this.#tab = "hotspots";
    this.#picked = claimId;
    this.#open.add(claimId);
    this.#options.ask(claimId);
    this.#redraw();
  }

  // One claim

  #editForm(claim: Claim, reach: Reach | "" = ""): TemplateResult {
    const key = `claims:edit:${claim.id}`;
    const kind = () => this.#field(`${key}:reach`, reach);
    // A field left alone keeps what the claim has. One emptied is sent
    // empty: no words is refused, and no scope is everywhere.
    const field = (name: string, kept: string) => {
      const typed = this.#options.drafts.get(name);
      return typeof typed === "string" ? typed : kept;
    };
    const fields = () => ({
      text: field(key, claim.text),
      scope: field(`${key}:scope`, scopeLine(claim.scope)).trim() ||
        "everywhere",
    });
    const load = () =>
      (this.#draft(`${key}:load`) || claim.load) as Claim["load"];
    const close = () => {
      this.#options.drafts.clear(key);
      this.#editing = null;
      this.#redraw();
    };
    return html`
      <form
        class="claim-edit"
        @submit="${(event: Event) => {
          event.preventDefault();
          this.#run(
            {
              kind: "claim-update",
              claimId: claim.id,
              action: "edit",
              ...fields(),
              load: load(),
              ...(kind() === "inward" || kind() === "outward"
                ? { reach: kind() as Reach }
                : {}),
            },
            claim.id,
            key,
          );
        }}"
      >
        <textarea rows="2" data-draft="${key}" .value="${claim
          .text}"></textarea>
        <label>
          Reaches
          <input data-draft="${key}:scope" .value="${scopeLine(claim.scope)}">
        </label>
        <label>
          Load
          <select data-draft="${key}:load" .value="${claim.load}">
            ${["low", "medium", "high"].map((value) =>
              html`
                <option value="${value}" ?selected="${value === claim.load}">
                  ${value}
                </option>
              `
            )}
          </select>
        </label>
        <label>
          Which kind
          <select data-draft="${key}:reach">
            ${([
              ["", "Hold it until I say"],
              ["inward", "Teach agents"],
              [
                "outward",
                "Just record it: it would let agents act on their own",
              ],
            ] as const).map(([value, label]) =>
              html`
                <option value="${value}" ?selected="${value === kind()}">
                  ${label}
                </option>
              `
            )}
          </select>
        </label>
        <p class="claim-note">
          New words, or the same words reaching somewhere new, are held again
          until you say which kind they are.
        </p>
        <div class="claim-actions">
          <button class="primary">Save</button>
          <button
            type="button"
            title="Keeps this one on record as replaced, and makes a new claim of the words above"
            @click="${() =>
              this.#run(
                {
                  kind: "claim-update",
                  claimId: claim.id,
                  action: "supersede",
                  ...fields(),
                },
                claim.id,
                key,
              )}"
          >Replace with these words</button>
          <button type="button" class="plain" @click="${close}">Cancel</button>
        </div>
      </form>
    `;
  }

  #actions(claim: Claim, tab: State, busy: boolean): TemplateResult {
    const act = (
      action: "reject" | "hold" | "restore",
      label: string,
      title = "",
    ) =>
      html`
        <button
          title="${title}"
          ?disabled="${busy}"
          @click="${() =>
            this.#run(
              { kind: "claim-update", claimId: claim.id, action },
              claim.id,
            )}"
        >${label}</button>
      `;
    const confirm = this.#reachButtons(claim, (reach) =>
      this.#run({
        kind: "claim-update",
        claimId: claim.id,
        action: "confirm",
        reach,
      }, claim.id), busy);
    const edit = html`
      <button
        ?disabled="${busy}"
        @click="${() => {
          this.#editing = claim.id;
          this.#redraw();
        }}"
      >Edit</button>
    `;
    const no = act(
      "reject",
      tab === "proposed" ? "No" : "Drop",
      "Moves it to Gone. It is kept there so it is not proposed again.",
    );
    if (tab === "aside") {
      const canSend = this.snapshot?.summary.canSend === true;
      return html`
        <button
          ?disabled="${busy}"
          title="It is about how agents work after all. It comes back waiting for your yes."
          @click="${() =>
            this.#run({
              kind: "claim-update",
              claimId: claim.id,
              action: "reclaim",
            }, claim.id)}"
        >It is a claim after all</button>
        ${canSend && !claim.sentAt
          ? html`
            <button
              ?disabled="${busy}"
              title="Opens the feedback box with your quoted words, for you to read and send to helm's orchestrator"
              @click="${() =>
                this.#options.send(buildRequest(claim), claim.id)}"
            >Send it to be built…</button>
          `
          : nothing} ${act(
            "reject",
            "Drop it",
            "Moves it to Gone. It is kept there so it is not proposed again.",
          )}
      `;
    }
    if (tab === "gone") {
      return act(
        "restore",
        "Bring back",
        "Puts it back, waiting for you. No agent is told it until you say which kind it is.",
      );
    }
    if (tab === "active") {
      return html`
        ${claim.integrity === "trusted" ? confirm : nothing} ${act(
          "hold",
          "Stop telling agents",
          "Stop telling agents this, and keep it, waiting for you",
        )} ${edit} ${no}
      `;
    }
    if (tab === "held" && claim.outward === true) {
      // Kept, and told to no agent: there is nothing to release.
      return html`
        <button
          ?disabled="${busy}"
          title="It is about how agents work, and lets them do nothing on their own: teach it to agents"
          @click="${() =>
            this.#run({
              kind: "claim-update",
              claimId: claim.id,
              action: "confirm",
              reach: "inward",
            }, claim.id)}"
        >Teach agents after all</button>
        ${edit} ${no}
      `;
    }
    return html`
      ${confirm} ${edit} ${no}
    `;
  }

  /** How often it was said, and what that means for where the claim is. */
  #said(claim: Claim, tab: State): TemplateResult | typeof nothing {
    const said = saidOf(claim);
    const text = saidText(said);
    const again = repeatsAfterTold(claim);
    const needed = this.snapshot?.summary.offerAfterSessions ?? 1;
    const offered = this.snapshot?.next.some((item) =>
      item.kind === "affirm" && item.claimId === claim.id
    );
    if (tab === "gone" || (!text && again === 0)) return nothing;
    return html`
      <p class="claim-note">
        ${text ? `You said it ${text}.` : nothing} ${tab === "proposed" &&
            !offered && said.sessions < needed
          ? `It comes to Next once you have said it in ${needed} different sessions.`
          : nothing} ${again > 0
          ? html`
            <b>You have had to say it again ${again === 1
              ? "once"
              : `${again} times`} to an agent that had already been told
              it:</b>
            the line may not be clear enough, or may not reach far enough.
          `
          : nothing}
      </p>
    `;
  }

  #claim(claim: Claim): TemplateResult {
    const tab = stateOf(claim);
    const busy = this.#options.busy.has(claim.id);
    const open = this.#open.has(claim.id);
    const replacement = claim.supersededBy && this.#claimOf(claim.supersededBy);
    const against = claim.beside && this.#claimOf(claim.beside);
    const word = stateWord(claim);
    return html`
      <article class="claim">
        <header>
          <p class="claim-statement">${claim.text}</p>
          <div class="claim-facts">
            <span class="chip state-chip ${placeOf(claim)}" title="${word
              .title}">${word.word}</span>
            <span class="chip" title="Where it reaches">${scopeLine(
              claim.scope,
            )}</span>
            ${claim.kind
              ? html`
                <span class="chip" title="What it is about">${claim.kind}</span>
              `
              : nothing} ${claim.integrity === "unscreened"
              ? html`
                <span
                  class="chip held-chip"
                  title="The sentence above is a model's. Only the quotes below are yours."
                >worded by a model</span>
              `
              : nothing} ${isAside(claim)
              ? html`
                <span class="chip held-chip">${CLASS_WORDS[
                  claim.class as keyof typeof CLASS_WORDS
                ]}</span>
                <span class="chip" title="Who said it is not a claim">${classedByHuman(
                    claim,
                  )
                  ? "said by you"
                  : `said by ${agentWords(claim.classBy ?? "")}`}</span>
                ${claim.sentAt
                  ? html`
                    <span class="chip" title="Sent to helm's orchestrator as your feedback">sent
                      to be built ${day(claim.sentAt)}</span>
                  `
                  : nothing}
              `
              : nothing} ${claim.flagged && claim.outward === null &&
                placeOf(claim) === "waiting"
              ? html`
                <span class="chip"
                  title="Its words read as letting agents act on their own (push, post, delete…). You decide whether to teach it or just record it.">
                  may be on record only
                </span>
              `
              : nothing}
            <code title="The id its line in the instructions ends with">${claim
              .id}</code>
          </div>
        </header>
        ${this.#score(this.snapshot?.scores[claim.id], open)} ${this.#said(
          claim,
          tab,
        )} ${claim
                .outward === true && tab !== "gone"
          ? html`
            <p class="claim-note">
              You said to just record this: it would let agents act on their
              own (pushing, merging, posting, deleting and the like). It is
              recorded as yours and told to no agent: a claim must not stand in for your go on each such act,
              and helm cannot yet hold those acts for you in every session mode.
            </p>
          `
          : nothing} ${claim.notes
          ? html`
            <p class="claim-note">${claim.notes}</p>
          `
          : nothing} ${replacement
          ? html`
            <p class="claim-note">Replaced by: ${replacement.text}</p>
          `
          : nothing} ${against && claim.status === "disputed"
          ? html`
            <p class="claim-note">Said both ways. Against: ${against.text}</p>
          `
          : nothing} ${this.#sources(claim)} ${this.#editing === claim.id
          ? this.#editForm(claim)
          : html`
            <div class="claim-actions">
              ${this.#actions(claim, tab, busy)}
              <button class="plain" @click="${() => this.#toggle(claim.id)}">
                ${open
                  ? "Less"
                  : `Details (${claim.sources.length} quote${
                    claim.sources
                        .length === 1
                      ? ""
                      : "s"
                  }, links, history)`}
              </button>
            </div>
          `} ${open
          ? html`
            <div class="claim-detail">
              ${this.#links(claim)}
              <h3>Your notes</h3>
              ${this.#notes(
                { kind: "claim", id: claim.id },
                "Say something about this claim",
              )} ${this.#history(claim)}
            </div>
          `
          : nothing}
      </article>
    `;
  }

  // Questions

  #answeringFor(question: Question): Answering {
    let state = this.#answering.get(question.id);
    if (!state) {
      state = { decisions: new Map() };
      this.#answering.set(question.id, state);
    }
    return state;
  }

  #decisionRow(question: Question, claimId: string): TemplateResult {
    const claim = this.#claimOf(claimId);
    const state = this.#answeringFor(question);
    const decision = state.decisions.get(claimId);
    const key = `claims:q:${question.id}:${claimId}`;
    const set = (
      change: Partial<{ effect: Effect | ""; by: string; reach: Reach | "" }>,
    ) => {
      const next = { ...(decision ?? { effect: "keep" as Effect }), ...change };
      if (change.effect === "") state.decisions.delete(claimId);
      else {
        state.decisions.set(claimId, {
          effect: next.effect as Effect,
          ...(next.by ? { by: next.by } : {}),
          ...(next.reach ? { reach: next.reach as Reach } : {}),
        });
      }
      this.#redraw();
    };
    const others = (this.snapshot?.claims ?? []).filter((other) =>
      other.id !== claimId && stateOf(other) !== "gone"
    );
    return html`
      <div class="decision">
        <p class="claim-statement">
          ${claim?.text ?? claimId}
          ${claim
            ? html`
              <span class="chip state-chip ${placeOf(claim)}">${stateWord(claim)
                .word}</span>
            `
            : nothing}
        </p>
        <div class="claim-actions">
          <select
            .value="${decision?.effect ?? ""}"
            @change="${(event: Event) =>
              set({
                effect: (event.target as HTMLSelectElement).value as
                  | Effect
                  | "",
              })}"
          >
            <option value="" ?selected="${!decision}">Leave it as it is</option>
            ${(Object.keys(EFFECT_WORDS) as Effect[]).map((effect) =>
              html`
                <option
                  value="${effect}"
                  ?selected="${decision?.effect === effect}"
                >${EFFECT_WORDS[effect]}</option>
              `
            )}
          </select>
          ${decision?.effect === "replace"
            ? html`
              <select
                @change="${(event: Event) =>
                  set({ by: (event.target as HTMLSelectElement).value })}"
              >
                <option value="">Which claim?</option>
                ${others.map((other) =>
                  html`
                    <option
                      value="${other.id}"
                      ?selected="${decision.by === other.id}"
                    >${other.text.slice(0, 90)}</option>
                  `
                )}
              </select>
            `
            : nothing} ${decision?.effect === "keep" ||
              decision?.effect === "narrow"
            ? html`
              <select
                title="Which kind the kept words are"
                @change="${(event: Event) =>
                  set({
                    reach: (event.target as HTMLSelectElement).value as
                      | Reach
                      | "",
                  })}"
              >
                <option value="" ?selected="${!decision.reach}">
                  ${decision.effect === "keep"
                    ? "held or not, as it is now"
                    : "held until I say which kind"}
                </option>
                <option value="inward" ?selected="${decision.reach ===
                  "inward"}">teach agents</option>
                <option value="outward"
                  ?selected="${decision.reach ===
                    "outward"}">just record it</option>
              </select>
            `
            : nothing}
        </div>
        ${decision?.effect === "narrow"
          ? html`
            <textarea
              rows="2"
              data-draft="${key}"
              .value="${decision.draft ?? ""}"
              placeholder="What holds instead, in your words"
            ></textarea>
            ${decision.draft || decision.draftScope
              ? html`
                <p class="claim-note">
                  A model drafted this${decision.draftScope
                    ? `, to reach ${scopeLine(decision.draftScope)}`
                    : ""}. It becomes your claim as it stands when you apply;
                  change it first if it is not right.
                </p>
              `
              : nothing}
          `
          : nothing}
      </div>
    `;
  }

  /** What the answer as it stands would do, in a sentence per claim. */
  #preview(question: Question): string[] {
    const state = this.#answeringFor(question);
    return [...state.decisions].map(([claimId, decision]) => {
      const text = `“${
        (this.#claimOf(claimId)?.text ?? claimId).slice(0, 80)
      }”`;
      const reach = decision.reach === "inward"
        ? ", and agents are taught it"
        : decision.reach === "outward"
        ? ", and it is just recorded: kept as yours and told to no agent"
        : "";
      const claim = this.#claimOf(claimId);
      switch (decision.effect) {
        case "keep":
          if (claim && stateOf(claim) === "gone") {
            return `${text} was dropped or replaced, and is brought back${
              reach || ", waiting for you to say which kind it is"
            }.`;
          }
          return `${text} is confirmed as written${reach}.`;
        case "withdraw":
          return `${text} is dropped.`;
        case "narrow":
          return `${text} is replaced by the words you type${
            reach || ", which wait for you to say which kind they are"
          }.`;
        case "replace":
          return `${text} is replaced by “${
            (this.#claimOf(decision.by ?? "")?.text ?? "a claim you pick")
              .slice(0, 80)
          }”.`;
      }
    });
  }

  #question(question: Question): TemplateResult {
    const busy = this.#options.busy.has(question.id);
    const state = this.#answeringFor(question);
    // A question ranks as its most pressing claim does, and says why.
    const top = question.claimIds
      .map((id) => this.snapshot?.scores[id])
      .filter((score): score is Score => score !== undefined)
      .sort((a, b) => b.priority - a.priority)[0];
    const worth = top?.priority ?? 0;
    const pickOption = (option: Question["options"][number]) => {
      state.option = option.n;
      // What the option says it does is filled in, to read before applying,
      // in place of whatever another option had filled in.
      state.decisions.clear();
      for (const effect of option.effects ?? []) {
        state.decisions.set(effect.claimId, {
          effect: effect.effect,
          ...(effect.by ? { by: effect.by } : {}),
          ...(effect.text ? { draft: effect.text } : {}),
          ...(effect.scope ? { draftScope: effect.scope } : {}),
        });
      }
      this.#redraw();
    };
    const apply = () => {
      const decisions: Decision[] = [...state.decisions].map((
        [claimId, { draft, draftScope, ...decision }],
      ) => ({
        claimId,
        ...decision,
        ...(decision.effect === "narrow"
          ? {
            text: this.#field(
              `claims:q:${question.id}:${claimId}`,
              draft ?? "",
            ),
            ...(draftScope ? { scope: scopeLine(draftScope) } : {}),
          }
          : {}),
      }));
      this.#run(
        {
          kind: "claim-answer",
          questionId: question.id,
          ...(state.option !== undefined ? { option: state.option } : {}),
          decisions,
        },
        question.id,
        `claims:q:${question.id}`,
      ).then((receipt) => {
        if (receipt.status === "succeeded") {
          this.#answering.delete(question.id);
          this.#redraw();
        }
      });
    };
    const preview = this.#preview(question);
    return html`
      <article class="claim question-card" data-chord>
        <header>
          <p class="claim-statement">${question.question}</p>
          <div class="claim-facts">
            <span class="chip">asked by ${question.by}</span>
            <span class="chip" title="The highest priority among its claims: load × uncertainty">
              priority ${worth}
            </span>
          </div>
        </header>
        ${top
          ? html`
            <details class="claim-score">
              <summary>
                Asked because its most pressing claim scores load ${top.load} ×
                uncertainty ${top.uncertainty}
              </summary>
              <ul>
                ${top.reasons.map((reason) =>
                  html`
                    <li>${reason}</li>
                  `
                )}
              </ul>
            </details>
          `
          : nothing} ${this.#sides(question)} ${question.options.length > 0
          ? html`
            <div class="options">
              ${question.options.map((option) =>
                html`
                  <button
                    class="${state.option === option.n ? "current" : ""}"
                    ?disabled="${busy}"
                    title="${option.effects?.length
                      ? "Fills in what this answer does, below, for you to read"
                      : "Records that this is your answer. Say below what it does to each claim."}"
                    @click="${() => pickOption(option)}"
                  >${option.n}. ${option.text}</button>
                `
              )}
            </div>
            <p class="claim-note">
              An option is a label for your decision. Its words never become a
              claim; what changes is what you set for each claim below, and
              any new words are the ones in the box there.
              ${question.options.some((option) => option.effectsBy)
                ? `Picking one fills that in as the ${
                  question.options.find((option) => option.effectsBy)?.effectsBy
                } read it: check it before you apply.`
                : nothing}
            </p>
          `
          : nothing}
        <h3>What happens to each claim</h3>
        ${question.claimIds.map((id) => this.#decisionRow(question, id))}
        ${preview.length > 0
          ? html`
            <ul class="preview">
              ${preview.map((line) =>
                html`
                  <li>${line}</li>
                `
              )}
            </ul>
          `
          : html`
            <p class="claim-note">
              ${state.option === undefined
                ? "Nothing"
                : "Your pick is noted, but nothing"}
              changes until you choose, above, what happens to at least one of
              these claims.
            </p>
          `}
        <div class="claim-actions">
          <button
            class="primary"
            data-sends
            ?disabled="${busy || preview.length === 0}"
            @click="${apply}"
          >Apply this answer</button>
          <button
            class="plain"
            ?disabled="${busy}"
            title="Set it aside without changing any claim"
            @click="${() =>
              this.#run({
                kind: "claim-answer",
                questionId: question.id,
                dismiss: true,
              }, question.id)}"
          >Not worth asking</button>
        </div>
        ${this.#notes(
          { kind: "question", id: question.id },
          "Say something about this question",
        )}
      </article>
    `;
  }

  #settled(question: Question): TemplateResult {
    const answer = question.answer;
    return html`
      <li>
        <b>${question.question}</b>
        <span class="muted">
          ${question.state} ${day(question.answeredAt)}${answer?.option
            ? ` · ${answer.option.n}. ${answer.option.text}`
            : ""}
        </span>
        ${(answer?.decisions ?? []).map((decision) =>
          html`
            <div class="muted">
              ${decision.effect}: ${this.#claimOf(decision.claimId)?.text ??
                decision.claimId}
            </div>
          `
        )}
        <button
          class="plain"
          ?disabled="${this.#options.busy.has(question.id)}"
          title="Puts each claim back as it was, where nothing has changed it since, and opens the question again"
          @click="${() =>
            this.#run(
              { kind: "claim-reopen", questionId: question.id },
              question.id,
            )}"
        >Take it back</button>
      </li>
    `;
  }

  #questions(questions: Question[]): TemplateResult {
    const open = questions.filter((question) => question.state === "open");
    const settled = questions.filter((question) => question.state !== "open")
      .sort((a, b) => (b.answeredAt ?? "").localeCompare(a.answeredAt ?? ""));
    return html`
      ${open.length === 0
        ? html`
          <p class="claim-note">No open questions.</p>
        `
        : open.map((question) => this.#question(question))} ${settled.length > 0
        ? html`
          <details class="runs">
            <summary>${settled.length} settled</summary>
            <ul class="settled">
              ${settled.slice(0, 40).map((question) => this.#settled(question))}
            </ul>
          </details>
        `
        : nothing}
    `;
  }

  // Hotspots

  #hotspots(snapshot: ClaimsSnapshot): TemplateResult {
    const ranked = byPriority(snapshot.claims, snapshot.scores);
    const picked = this.#picked ? this.#claimOf(this.#picked) : undefined;
    const graph = layoutGraph(snapshot.claims, snapshot.scores, snapshot.links);
    const clusters = [...new Set(ranked.map(clusterOf))];
    const cluster = picked ? clusterOf(picked) : null;
    return html`
      <div class="claim-actions">
        <button
          class="${this.#graph ? "current" : ""}"
          @click="${() => {
            this.#graph = true;
            this.#redraw();
          }}"
        >Graph</button>
        <button
          class="${this.#graph ? "" : "current"}"
          @click="${() => {
            this.#graph = false;
            this.#redraw();
          }}"
        >List</button>
        <span class="muted">
          Bigger: more rides on it. Fuller: more in doubt. Solid line: a link
          you confirmed; dashed: one suggested; red: a conflict.
        </span>
      </div>
      ${this.#graph
        ? html`
          <svg
            class="claim-graph"
            viewBox="0 0 ${graph.width} ${graph.height}"
            role="img"
            aria-label="Claims by priority, grouped by what they are about"
          >
            ${graph.clusters.map((group) =>
              svg`
                <circle class="cluster" cx="${group.x}" cy="${group.y}"
                  r="${group.r}"></circle>
                <text class="cluster-name" x="${group.x}" y="${group.y -
                  group.r - 4}"
                  text-anchor="middle">${group.name}</text>
              `
            )}
            ${graph.edges.map((edge) =>
              svg`
                <line
                  class="edge ${edge.link.type} ${edge.link.state}"
                  x1="${edge.from.x}" y1="${edge.from.y}"
                  x2="${edge.to.x}" y2="${edge.to.y}"
                >
                  <title>${LINK_WORDS[edge.link.type]} (${edge.link
                    .state})</title>
                </line>
              `
            )}
            ${graph.nodes.map((node) => {
              const claim = this.#claimOf(node.id);
              const score = snapshot.scores[node.id];
              return svg`
                <circle
                  class="node ${claim?.active
                    ? "active"
                    : ""} ${node.id === this.#picked ? "picked" : ""}"
                  cx="${node.x}" cy="${node.y}" r="${node.r}"
                  fill-opacity="${0.15 + 0.85 * node.doubt}"
                  tabindex="0"
                  @click="${() => this.#pick(node.id)}"
                  @keydown="${(event: KeyboardEvent) => {
                    if (event.key === "Enter") this.#pick(node.id);
                  }}"
                >
                  <title>${claim?.text ?? node.id}
                priority ${score?.priority} = load ${score
                  ?.load} × uncertainty ${score?.uncertainty}</title>
                </circle>
              `;
            })}
          </svg>
          ${graph.hidden > 0
            ? html`
              <p class="claim-note">
                ${graph.hidden} less pressing claims are in the list only.
              </p>
            `
            : nothing}
        `
        : html`
          <table class="claim-rank">
            <thead>
              <tr>
                <th>Priority</th>
                <th>Load</th>
                <th>Uncertainty</th>
                <th>Claim</th>
              </tr>
            </thead>
            <tbody>
              ${ranked.slice(0, 200).map((claim) => {
                const score = snapshot.scores[claim.id];
                return html`
                  <tr
                    class="${claim.id === this.#picked ? "picked" : ""}"
                    @click="${() => this.#pick(claim.id)}"
                  >
                    <td><b>${score.priority}</b></td>
                    <td>${score.load}</td>
                    <td>${score.uncertainty}</td>
                    <td>
                      ${claim.text}
                      <span class="muted">${clusterOf(claim)} · ${stateWord(
                        claim,
                      ).word}</span>
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table>
        `} ${picked
        ? html`
          <h3>Why it ranks here</h3>
          ${this.#claim(picked)}
          <h3>About the group “${cluster}”</h3>
          ${this.#notes(
            { kind: "cluster", id: cluster! },
            "Say something about this whole group of claims",
          )}
        `
        : html`
          <p class="claim-note">
            Pick a claim to see its quotes, links, history and why it ranks
            where it does.
          </p>
          <details class="runs">
            <summary>Notes on a whole group</summary>
            ${clusters.map((name) =>
              html`
                <h3>${name}</h3>
                ${this.#notes(
                  { kind: "cluster", id: name },
                  `Say something about the “${name}” claims`,
                )}
              `
            )}
          </details>
        `}
    `;
  }

  // The gardener, and what agents suggested

  #proposal(proposal: Proposal): TemplateResult {
    const claim = this.#claimOf(proposal.claimId);
    const into = proposal.into ? this.#claimOf(proposal.into) : undefined;
    const key = `proposal:${proposal.id}`;
    const busy = this.#options.busy.has(key);
    const decide = (accept: boolean) => () =>
      this.#run(
        { kind: "claim-proposal", proposalId: proposal.id, accept },
        key,
      );
    return html`
      <article class="claim">
        <p class="claim-note">
          <span class="chip">suggested by ${agentWords(proposal.by)}</span>
          ${proposal.kind === "aside"
            ? html`
              This reads as <b>${CLASS_WORDS[proposal.class ?? "feature"]}</b>,
              not as a claim about how agents work. Accepting makes it not a
              claim: agents are no longer told it, and it is kept on the Not a
              claim tab. No keeps it a claim, and it is not asked again.
            `
            : proposal.kind === "merge"
            ? "These two say the same thing: keep the second, and mark the first as replaced by it."
            : proposal.kind === "scope"
            ? html`
              Change where it reaches to <b>${scopeLine(
                proposal.scope ?? {},
              )}</b>. It will be held again until you say which kind it is
              there.
            `
            : html`
              Change its load to <b>${proposal.load}</b>.
            `}
        </p>
        <p class="claim-statement">${claim?.text ?? proposal.claimId}</p>
        ${claim
          ? html`
            <div class="claim-facts">
              <span class="chip">${scopeLine(claim.scope)}</span>
              <span class="chip">load ${claim.load}</span>
            </div>
          `
          : nothing} ${into
          ? html`
            <p class="claim-statement">→ ${into.text}</p>
          `
          : nothing}
        <p class="claim-note">Why (a model's words): ${proposal.why}</p>
        <div class="claim-actions">
          <button data-key="y" ?disabled="${busy}" @click="${decide(
            true,
          )}">Accept ${this.#cap("claims-yes")}</button>
          <button class="plain" data-key="x" ?disabled="${busy}" @click="${decide(
            false,
          )}">
            No ${this.#cap("claims-no")}
          </button>
        </div>
      </article>
    `;
  }

  #wording(wording: Wording): TemplateResult {
    const claim = this.#claimOf(wording.claimId);
    const key = `wording:${wording.id}`;
    const busy = this.#options.busy.has(key);
    const decide = (approve: boolean) => () =>
      this.#run(
        { kind: "claim-wording", wordingId: wording.id, approve },
        key,
      );
    return html`
      <article class="claim">
        <p class="claim-note">
          <span class="chip">a model's rewording</span> Agents are given your
          words until you approve this line.
        </p>
        <div class="wording-diff">
          <div><span class="muted">Yours</span> ${claim?.text}</div>
          <div><span class="muted">Line</span> ${wording.line}</div>
        </div>
        <div class="claim-actions">
          <button data-key="y" ?disabled="${busy}" @click="${decide(true)}">
            Use this line ${this.#cap("claims-yes")}
          </button>
          <button class="plain" data-key="x" ?disabled="${busy}"
            @click="${decide(
              false,
            )}">
            Keep my words ${this.#cap("claims-no")}
          </button>
        </div>
      </article>
    `;
  }

  #suggestions(snapshot: ClaimsSnapshot): TemplateResult {
    const { summary } = snapshot;
    const gardener = summary.gardener;
    const proposals = snapshot.proposals.filter((proposal) =>
      proposal.state === "open"
    );
    const links = snapshot.links.filter((link) => link.state === "proposed");
    const wordings = snapshot.wordings.filter((wording) =>
      wording.state === "proposed"
    );
    const run = (kind: "extract" | "wording" | "garden", label: string) =>
      html`
        <button
          ?disabled="${!summary.agents ||
            this.#options.busy.has(`run:${kind}`)}"
          @click="${() =>
            this.#run({ kind: "claims-run", run: kind }, `run:${kind}`)}"
        >${label}</button>
      `;
    return html`
      <section class="gardener">
        <div class="claim-actions">
          <b>The gardener is ${gardener.enabled ? "on" : "off"}</b>
          ${gardener.off
            ? html`
              <span class="muted">(${gardener.off})</span>
            `
            : nothing}
          <button
            ?disabled="${!summary.agents}"
            @click="${() =>
              this.#run(
                { kind: "claims-gardener", on: !gardener.enabled },
                "gardener",
              )}"
          >${gardener.enabled ? "Switch off" : "Switch on"}</button>
          ${run("garden", "Look now")}
        </div>
        <p class="claim-note">
          Last ran ${when(gardener.lastRanAt)} · next run ${gardener.nextRunAt
            ? when(gardener.nextRunAt)
            : "not scheduled"} · spent in the last 24 hours: ${gardener
            .runsToday} of ${gardener.maxRunsPerDay} runs, ${gardener
            .tokensToday.toLocaleString()} of ${gardener.maxTokensPerDay
            .toLocaleString()} tokens
        </p>
        ${summary.agents ? nothing : html`
          <p class="claim-note">
            This helm is not set to run agents for claims (<code
            >claims.agents</code> in the config). Typed messages still queue,
            and everything here still works by hand.
          </p>
        `}
        <div class="claim-actions">
          <span class="muted">${summary.queued} typed messages waiting to be
            read</span>
          ${run("extract", "Read them now")} ${run(
            "wording",
            "Draft tighter lines",
          )}
        </div>
      </section>
      ${proposals.length + links.length + wordings.length === 0
        ? html`
          <p class="claim-note">Nothing suggested is waiting.</p>
        `
        : nothing} ${proposals.map((proposal) => this.#proposal(proposal))}
      ${links.length > 0
        ? html`
          <article class="claim">
            <p class="claim-note">
              Links nobody has confirmed. They count for nothing until you do.
            </p>
            <ul class="claim-links">
              ${links.map((link) =>
                html`
                  <li class="claim-link proposed">
                    <span>${this.#claimOf(link.from)?.text ?? link.from}</span>
                    <ul class="claim-links">
                      ${this.#linkRow(link, link.from)}
                    </ul>
                    ${this.#notes(
                      { kind: "link", id: String(link.id) },
                      "Say something about this link",
                    )}
                  </li>
                `
              )}
            </ul>
          </article>
        `
        : nothing} ${wordings.map((wording) => this.#wording(wording))}
      ${snapshot.runs.length > 0
        ? html`
          <details class="runs">
            <summary>What helm's agents last did for claims</summary>
            <ul>
              ${snapshot.runs.map((run) =>
                html`
                  <li>
                    ${when(run.startedAt)} · ${run.kind} · ${run.state} ·
                    ${run.tokens.toLocaleString()} tokens ${run.outcome
                      ? html`
                        · ${run.outcome}
                      `
                      : nothing} ${run.sessionId
                      ? html`
                        · <a href="#/s/${run.sessionId}">session</a>
                      `
                      : nothing}
                  </li>
                `
              )}
            </ul>
          </details>
        `
        : nothing}
    `;
  }

  // Next: the queue of things to decide

  /**
   * Which kind a claim's words most likely are, to pre-select. Decides
   * nothing: the human's press on the card, with this showing, is the word.
   */
  #likelyReach(claim: Claim | undefined, text?: string, scope?: Scope): Reach {
    if (claim?.outward === true) return "outward";
    const drafted = looksOutward(text ?? "") ||
      looksOutward(scope?.when ?? "");
    // What they already called inward stays so, unless the new words are
    // the first to read as outward.
    if (claim?.outward === false) {
      return drafted && !looksOutward(claim.text) ? "outward" : "inward";
    }
    return claim?.flagged || drafted ? "outward" : "inward";
  }

  #reachSelect(key: string, likely: Reach): TemplateResult {
    const current = this.#field(key, likely);
    return html`
      <select data-draft="${key}" title="Which kind these words are">
        ${([
          ["inward", "teach agents"],
          ["outward", "just record it: it would let agents act on their own"],
          ["", "hold until I say which kind"],
        ] as const).map(([value, label]) =>
          html`
            <option value="${value}" ?selected="${value === current}">
              ${label}
            </option>
          `
        )}
      </select>
    `;
  }

  /** What a row would send: the words and scope as they stand, and the kind. */
  #rowEdit(row: ChangeRow): { text?: string; scope?: string; reach?: Reach } {
    const claim = this.#claimOf(row.claimId);
    const drafts = row.effect === "revise" || row.effect === "add";
    const reach = row.effect === "withdraw" || row.effect === "replace" ||
        (row.effect === "keep" && claim?.active)
      ? ""
      : this.#field(
        `${row.key}:reach`,
        this.#likelyReach(
          row.effect === "add" ? undefined : claim,
          row.text,
          row.scope,
        ),
      );
    return {
      ...(drafts
        ? {
          text: this.#field(row.key, row.text ?? claim?.text ?? ""),
          scope: this.#field(
            `${row.key}:scope`,
            scopeLine(row.scope ?? claim?.scope ?? {}),
          ).trim() || "everywhere",
        }
        : {}),
      ...(reach === "inward" || reach === "outward" ? { reach } : {}),
    };
  }

  /** One claim as it is, and what the change would make of it. */
  #changeRow(row: ChangeRow): TemplateResult {
    const claim = this.#claimOf(row.claimId);
    const drafts = row.effect === "revise" || row.effect === "add";
    const text = row.text ?? claim?.text ?? "";
    const scope = row.scope ?? claim?.scope ?? {};
    const state = claim ? stateWord(claim).word : "";
    const likely = this.#likelyReach(
      row.effect === "add" ? undefined : claim,
      row.text,
      row.scope,
    );
    return html`
      <div class="change-row ${row.effect}">
        ${row.effect === "add"
          ? html`
            <p class="change-effect">A new claim, split from the one above</p>
          `
          : html`
            <p class="claim-statement">${claim?.text ?? row.claimId}</p>
            <div class="claim-facts">
              <span class="chip" title="Where it reaches">${scopeLine(
                claim?.scope ?? {},
              )}</span>
              <span class="chip">${state}</span>
            </div>
            ${(claim?.sources ?? []).slice(0, 2).map((source) =>
              this.#source(source, false)
            )}
            <p class="change-effect">
              ${row.effect === "keep"
                ? claim?.active
                  ? "Stays as it is."
                  : "Stays as written, and is yours:"
                : row.effect === "withdraw"
                ? "Is withdrawn."
                : row.effect === "replace"
                ? html`
                  Is replaced by: “${this.#claimOf(row.by ?? "")?.text ??
                    row.by}”
                `
                : "Becomes:"}
            </p>
          `} ${drafts
          ? html`
            <textarea rows="2" data-draft="${row
              .key}" .value="${text}"></textarea>
            <div class="claim-actions">
              <label>Reaches
                <input data-draft="${row.key}:scope" .value="${scopeLine(
                  scope,
                )}">
              </label>
              ${this.#reachSelect(`${row.key}:reach`, likely)}
            </div>
          `
          : row.effect === "keep" && !claim?.active
          ? html`
            <div class="claim-actions">
              ${this.#reachSelect(`${row.key}:reach`, likely)}
            </div>
          `
          : nothing}
      </div>
    `;
  }

  #affirmCard(
    item: Extract<NextItem, { kind: "affirm" }>,
    claim: Claim,
  ): TemplateResult {
    const busy = this.#options.busy.has(claim.id);
    const open = this.#open.has(claim.id);
    const likely = this.#likelyReach(claim);
    // Where it should apply, pre-selected from where it was said. Sent only
    // when it is not where the claim applies already.
    const scopeKey = `claims:affirm:${claim.id}:scope`;
    const current = scopeLine(claim.scope);
    const suggested = item.scope ? scopeLine(item.scope) : null;
    const scope = () => suggested ? this.#field(scopeKey, suggested) : current;
    const affirm = (reach: Reach) => () =>
      this.#run(
        {
          kind: "claim-update",
          claimId: claim.id,
          action: "confirm",
          reach,
          ...(scope() !== current ? { scope: scope() } : {}),
        },
        claim.id,
        scopeKey,
      );
    const notAClaim = (kind: "feature" | "mechanism") => () =>
      this.#run({
        kind: "claim-update",
        claimId: claim.id,
        action: "set-aside",
        class: kind,
      }, claim.id);
    return html`
      <article class="claim next-card">
        <p class="next-kind">
          ${claim.integrity === "owner"
            ? "Your words. Which kind are they?"
            : "Is this how you want agents to work?"}
        </p>
        <p class="claim-statement">${claim.text}</p>
        <div class="claim-facts">
          <span class="chip" title="Where it reaches">${scopeLine(
            claim.scope,
          )}</span>
          ${claim.integrity === "unscreened"
            ? html`
              <span
                class="chip held-chip"
                title="The sentence above is a model's. Only the quotes below are yours."
              >worded by a model</span>
            `
            : nothing} ${claim.flagged
            ? html`
              <span class="chip held-chip"
                title="Its words read as letting agents act on their own (push, post, delete…). You decide whether to teach it or just record it.">
                may be on record only
              </span>
            `
            : nothing}
        </div>
        ${item.recommended
          ? html`
            <p class="claim-note">
              <span class="chip">the gardener, a model</span>
              ${item.recommended}
            </p>
          `
          : nothing} ${item.said
          ? html`
            <p class="claim-note said">You said it <b>${item.said}</b>.</p>
          `
          : nothing} ${item.conflicts.map((id) => {
            const other = this.#claimOf(id);
            return html`
              <p class="claim-note conflict">
                <span class="chip held-chip">conflicts with</span>
                “${other?.text ?? id}”
                ${other?.active
                  ? "(told to agents now)"
                  : other?.integrity === "owner"
                  ? "(yours)"
                  : "(not yet settled)"}
              </p>
            `;
          })} ${claim.notes
          ? html`
            <p class="claim-note">${claim.notes}</p>
          `
          : nothing} ${this.#sources(claim)} ${claim.sources.length > 2
          ? html`
            <button class="plain" @click="${() => this.#toggle(claim.id)}">
              ${open ? "Fewer quotes" : `All ${claim.sources.length} quotes`}
            </button>
          `
          : nothing} ${this.#editing === claim.id
          ? this.#editForm(claim, likely)
          : html`
            ${suggested
              ? html`
                <div class="claim-actions">
                  <label
                    title="Suggested from the repositories you said it in. A yes below applies it there.">
                    Applies
                    <select data-draft="${scopeKey}">
                      ${[
                        [suggested, `${suggested} (where you said it)`],
                        [current, `${current} (as proposed)`],
                      ].map(([value, label]) =>
                        html`
                          <option
                            value="${value}"
                            ?selected="${value === scope()}"
                          >${label}</option>
                        `
                      )}
                    </select>
                  </label>
                </div>
              `
              : nothing}
            <div class="claim-actions">
              <button
                class="primary"
                data-key="y"
                ?disabled="${busy}"
                title="${likely === "inward" ? TEACH_WHY : RECORD_WHY}"
                @click="${affirm(likely)}"
              >${likely === "inward"
                ? "Yes, teach agents"
                : "Yes, just record it"} ${this.#cap("claims-yes")}</button>
              ${likely === "outward" ? recordInfo() : nothing}
              <button
                data-key="x"
                ?disabled="${busy}"
                title="Moves it to Gone, where it is kept so it is not proposed again."
                @click="${() =>
                  this.#run({
                    kind: "claim-update",
                    claimId: claim.id,
                    action: "reject",
                  }, claim.id)}"
              >No ${this.#cap("claims-no")}</button>
            </div>
            <div class="claim-actions not-a-claim">
              <button
                class="plain"
                ?disabled="${busy}"
                title="${likely === "inward" ? RECORD_WHY : TEACH_WHY}"
                @click="${affirm(likely === "inward" ? "outward" : "inward")}"
              >${likely === "inward"
                ? "Yes, but just record it"
                : "Yes, and teach agents"}</button>
              ${likely === "inward" ? recordInfo() : nothing}
              <button
                class="plain"
                ?disabled="${busy}"
                @click="${() => {
                  this.#editing = claim.id;
                  this.#redraw();
                }}"
              >Edit the words</button>
              <span class="muted">· Not a claim:</span>
              <button
                class="plain"
                ?disabled="${busy}"
                title="${FEATURE_WHY}"
                @click="${notAClaim("feature")}"
              >it is a feature request</button>
              <button
                class="plain"
                ?disabled="${busy}"
                title="${MECHANISM_WHY}"
                @click="${notAClaim("mechanism")}"
              >enforce it mechanically</button>
            </div>
          `} ${this.#notes(
            { kind: "claim", id: claim.id },
            "Say more about this claim",
          )}
      </article>
    `;
  }

  #resolutionCard(resolution: Resolution): TemplateResult {
    const key = `claims:r:${resolution.id}`;
    const busyKey = `resolution:${resolution.id}`;
    const busy = this.#options.busy.has(busyKey);
    const alternative =
      resolution.alternatives.find((alternative) =>
        alternative.n === this.#alternative.get(resolution.id)
      ) ?? resolution.alternatives[0];
    const rows: ChangeRow[] = alternative.changes.map((change, index) => ({
      key: `${key}:${alternative.n}:${index}`,
      ...change,
    }));
    // The thread stays where the human started it.
    const thread = resolution.about ??
      { kind: "resolution" as const, id: String(resolution.id) };
    const dropOnly = resolution.alternatives.length === 1 &&
      rows.every((row) => {
        const claim = this.#claimOf(row.claimId);
        return row.effect === "withdraw" && claim !== undefined &&
          !claim.active && claim.integrity !== "owner";
      });
    if (dropOnly) return this.#dropCard(resolution, rows, thread);
    // Boxes to edit, or a kind to say: only then is there anything to check
    // before pressing Apply.
    const boxes = rows.some((row) =>
      row.effect === "revise" || row.effect === "add" ||
      (row.effect === "keep" && !this.#claimOf(row.claimId)?.active)
    );
    return html`
      <article class="claim next-card resolution-card" data-chord>
        <p class="next-kind">
          ${resolution.about
            ? "Drafted from what you said"
            : resolution.claimIds.length > 1
            ? "These pull apart. A way to settle them:"
            : "A drafted change to this claim"}
        </p>
        <p class="claim-note">
          <span class="chip">drafted by ${agentWords(resolution.by)}</span>
          ${resolution.why}
        </p>
        ${this.#notes(thread, "Say what should be different", resolution.id)}
        ${resolution.alternatives.length > 1
          ? html`
            <div class="options">
              ${resolution.alternatives.map((option) =>
                html`
                  <button
                    class="${option.n === alternative.n ? "current" : ""}"
                    ?disabled="${busy}"
                    @click="${() => {
                      this.#alternative.set(resolution.id, option.n);
                      this.#redraw();
                    }}"
                  >${option.n}. ${option.summary || "Another reading"}</button>
                `
              )}
            </div>
          `
          : alternative.summary
          ? html`
            <p class="claim-note">${alternative.summary}</p>
          `
          : nothing} ${rows.map((row) => this.#changeRow(row))}
        ${boxes
          ? html`
            <p class="claim-note">
              Apply changes all of it at once, with the words as they stand in
              the boxes. ${resolution.about
                ? "Your note above is kept as a quote under them."
                : nothing}
            </p>
          `
          : nothing}
        <div class="claim-actions">
          <button
            class="primary"
            data-key="y"
            data-sends
            ?disabled="${busy}"
            @click="${() =>
              this.#run(
                {
                  kind: "claim-resolve",
                  resolutionId: resolution.id,
                  alternative: alternative.n,
                  edits: rows.map((row, index) => ({
                    index,
                    ...this.#rowEdit(row),
                  })),
                },
                busyKey,
                key,
              )}"
          >Apply ${this.#cap("claims-yes")}</button>
          <button
            class="plain"
            data-key="x"
            ?disabled="${busy}"
            title="Set it aside. Nothing changes, and it is not drafted again while these claims stay as they are."
            @click="${() =>
              this.#run({
                kind: "claim-resolve",
                resolutionId: resolution.id,
                dismiss: true,
              }, busyKey)}"
          >Dismiss ${this.#cap("claims-no")}</button>
        </div>
      </article>
    `;
  }

  /**
   * A drafted resolution that only drops proposals nobody affirmed and no
   * agent is told: dropping one changes nothing agents are told, so the card
   * is one question, with the answers "not a claim" offers beside it.
   */
  #dropCard(
    resolution: Resolution,
    rows: ChangeRow[],
    thread: ContextNote["target"],
  ): TemplateResult {
    const busyKey = `resolution:${resolution.id}`;
    const busy = this.#options.busy.has(busyKey);
    const only = rows.length === 1 ? this.#claimOf(rows[0].claimId) : undefined;
    const notAClaim = (kind: "feature" | "mechanism") => () =>
      only && this.#run({
        kind: "claim-update",
        claimId: only.id,
        action: "set-aside",
        class: kind,
      }, busyKey);
    return html`
      <article class="claim next-card resolution-card" data-chord>
        <p class="next-kind">
          Drop ${rows.length === 1 ? "this proposal" : "these proposals"}? No
          agent was ever told ${rows.length === 1 ? "it" : "them"}.
        </p>
        ${rows.map((row) =>
          html`
            <div class="change-row withdraw drop">
              <p class="claim-statement">${this.#claimOf(row.claimId)?.text ??
                row.claimId}</p>
            </div>
          `
        )} ${resolution.about ? nothing : html`
          <p class="claim-note">
            <span class="chip">drafted by ${agentWords(resolution.by)}</span>
            ${resolution.why}
          </p>
        `} ${this.#notes(thread, "Say what should be different", resolution.id)}
        <div class="claim-actions">
          <button
            class="primary"
            data-key="y"
            data-sends
            ?disabled="${busy}"
            title="Moves it to Gone, where it is kept so it is not proposed again."
            @click="${() =>
              this.#run(
                {
                  kind: "claim-resolve",
                  resolutionId: resolution.id,
                  alternative: resolution.alternatives[0].n,
                  edits: rows.map((row, index) => ({
                    index,
                    ...this.#rowEdit(row),
                  })),
                },
                busyKey,
              )}"
          >Drop it ${this.#cap("claims-yes")}</button>
          <button
            class="plain"
            data-key="x"
            ?disabled="${busy}"
            title="Keep it as a proposal. Nothing changes, and this is not drafted again while it stays as it is."
            @click="${() =>
              this.#run({
                kind: "claim-resolve",
                resolutionId: resolution.id,
                dismiss: true,
              }, busyKey)}"
          >Keep it ${this.#cap("claims-no")}</button>
        </div>
        ${only
          ? html`
            <div class="claim-actions not-a-claim">
              <span class="muted">Not a claim:</span>
              <button
                class="plain"
                ?disabled="${busy}"
                title="${FEATURE_WHY}"
                @click="${notAClaim("feature")}"
              >it is a feature request</button>
              <button
                class="plain"
                ?disabled="${busy}"
                title="${MECHANISM_WHY}"
                @click="${notAClaim("mechanism")}"
              >enforce it mechanically</button>
            </div>
          `
          : nothing}
      </article>
    `;
  }

  #sides(question: Question): TemplateResult[] {
    return question.sides.map((side) =>
      html`
        <div class="side">
          ${side.label
            ? html`
              <h3>${side.label}</h3>
            `
            : nothing} ${side.quotes.map((quote) =>
              html`
                <blockquote>
                  <span class="quote">${quote.quote}</span>
                  <footer>
                    ${[day(quote.date), quote.origin].filter(Boolean).join(
                      " · ",
                    )}
                  </footer>
                </blockquote>
              `
            )}
        </div>
      `
    );
  }

  /** A question in the queue: each answer that says what it does is one press. */
  #questionCard(question: Question): TemplateResult {
    const busy = this.#options.busy.has(question.id);
    const ready = question.options.filter((option) => option.effects?.length);
    const unread = question.options.filter((option) => !option.effects?.length);
    const rowsOf = (option: Question["options"][number]): ChangeRow[] =>
      (option.effects ?? []).map((effect: OptionEffect) => ({
        key: `claims:q:${question.id}:o${option.n}:${effect.claimId}`,
        claimId: effect.claimId,
        effect: effect.effect === "narrow" ? "revise" : effect.effect,
        ...(effect.text ? { text: effect.text } : {}),
        ...(effect.scope ? { scope: effect.scope } : {}),
        ...(effect.by ? { by: effect.by } : {}),
      }));
    const apply = (option: Question["options"][number]) => () => {
      const rows = rowsOf(option);
      const decisions: Decision[] = (option.effects ?? []).map((
        effect,
        index,
      ) => ({
        claimId: effect.claimId,
        effect: effect.effect,
        ...(effect.by ? { by: effect.by } : {}),
        ...this.#rowEdit(rows[index]),
      }));
      this.#run(
        {
          kind: "claim-answer",
          questionId: question.id,
          option: option.n,
          decisions,
        },
        question.id,
        `claims:q:${question.id}`,
      );
    };
    return html`
      <article class="claim next-card question-card">
        <p class="next-kind">Only you can settle this</p>
        <p class="claim-statement">${question.question}</p>
        ${this.#sides(question)} ${ready.map((option) =>
          html`
            <section class="answer" data-chord>
              <h3>
                ${option.n}. ${option.text}
                ${option.effectsBy
                  ? html`
                    <span class="chip"
                      title="What this answer does to each claim is a model's reading. Check it before you apply.">
                      as the ${option.effectsBy} read it
                    </span>
                  `
                  : nothing}
              </h3>
              ${rowsOf(option).map((row) => this.#changeRow(row))}
              <div class="claim-actions">
                <button
                  class="${ready.length === 1 ? "primary" : ""}"
                  data-key="${ready.length === 1 ? "y" : nothing}"
                  data-sends
                  ?disabled="${busy}"
                  @click="${apply(option)}"
                >Apply answer ${option.n} ${ready.length === 1
                  ? this.#cap("claims-yes")
                  : nothing}</button>
              </div>
            </section>
          `
        )} ${ready.length === 0
          ? html`
            <p class="claim-note">
              Nobody has yet said what each answer would do to each claim, so
              this one is settled by hand.
              ${this.snapshot?.summary.gardener.enabled
                ? "The gardener fills that in as it reads the questions."
                : nothing}
            </p>
          `
          : unread.length > 0
          ? html`
            <p class="claim-note">
              Other answers, with nothing yet said of what they do:
              ${unread.map((option) => `${option.n}. ${option.text}`).join(
                " · ",
              )}
            </p>
          `
          : nothing}
        <div class="claim-actions">
          <button
            ?disabled="${busy}"
            @click="${() => {
              this.#tab = "questions";
              this.#redraw();
            }}"
          >Decide claim by claim</button>
          <button
            class="plain"
            data-key="x"
            ?disabled="${busy}"
            title="Set it aside without changing any claim"
            @click="${() =>
              this.#run({
                kind: "claim-answer",
                questionId: question.id,
                dismiss: true,
              }, question.id)}"
          >Not worth asking ${this.#cap("claims-no")}</button>
        </div>
        ${this.#notes(
          { kind: "question", id: question.id },
          "Say more about this question",
        )}
      </article>
    `;
  }

  #nextCard(item: NextItem, snapshot: ClaimsSnapshot): TemplateResult {
    let card: TemplateResult | null = null;
    switch (item.kind) {
      case "affirm": {
        const claim = this.#claimOf(item.claimId);
        card = claim ? this.#affirmCard(item, claim) : null;
        break;
      }
      case "resolution": {
        const resolution = snapshot.resolutions.find((resolution) =>
          resolution.id === item.resolutionId
        );
        card = resolution ? this.#resolutionCard(resolution) : null;
        break;
      }
      case "question": {
        const question = snapshot.questions.find((question) =>
          question.id === item.questionId
        );
        card = question ? this.#questionCard(question) : null;
        break;
      }
      case "proposal": {
        const proposal = snapshot.proposals.find((proposal) =>
          proposal.id === item.proposalId
        );
        card = proposal ? this.#proposal(proposal) : null;
        break;
      }
      case "link": {
        const link = snapshot.links.find((link) => link.id === item.linkId);
        card = link
          ? html`
            <article class="claim">
              <p class="claim-note">
                A link nobody has confirmed. It counts for nothing until you do.
              </p>
              <p class="claim-statement">
                ${this.#claimOf(link.from)?.text ?? link.from}
              </p>
              <ul class="claim-links">
                ${this.#linkRow(link, link.from)}
              </ul>
            </article>
          `
          : null;
        break;
      }
      case "wording": {
        const wording = snapshot.wordings.find((wording) =>
          wording.id === item.wordingId
        );
        card = wording ? this.#wording(wording) : null;
        break;
      }
    }
    if (!card) return html``;
    return html`
      <div class="next-item">
        ${card}
        <div class="next-foot">
          <details class="claim-score">
            <summary>Why this is here</summary>
            <ul>
              ${item.reasons.map((reason) =>
                html`
                  <li>${reason}</li>
                `
              )}
            </ul>
          </details>
        </div>
      </div>
    `;
  }

  /**
   * Puts a card in the round, where the person is, and shows it: what an
   * agent drafted in answer to their note, which they asked to see.
   */
  #focus(key: string): void {
    if (!this.#round.includes(key)) {
      const at = this.#at ? this.#round.indexOf(this.#at) : -1;
      this.#round.splice(at < 0 ? this.#round.length : at, 0, key);
    }
    this.#at = key;
  }

  /** Starts the next round: the first few cards still waiting. */
  #nextRound(snapshot: ClaimsSnapshot): void {
    this.#round = snapshot.next.slice(0, NEXT_SHOWN).map(nextKey);
    this.#at = this.#round[0] ?? null;
  }

  /**
   * The round as it stands. A card the person was talking on that an agent
   * has since replaced (their note drafted a resolution, which now decides
   * the claim) is swapped for the new card in its place, so the
   * conversation stays where it was.
   */
  #roundItems(snapshot: ClaimsSnapshot): Map<string, NextItem> {
    const live = new Map(snapshot.next.map((item) => [nextKey(item), item]));
    this.#round = this.#round.map((key) => {
      if (live.has(key)) return key;
      const [kind, id] = [key.slice(0, 1), key.slice(2)];
      const target = kind === "a"
        ? "claim"
        : kind === "q"
        ? "question"
        : kind === "r"
        ? "resolution"
        : null;
      // A drop card whose one proposal a reply set aside: the claim's own
      // card, which says so, takes its place.
      const dropped = kind === "r"
        ? snapshot.resolutions.find((resolution) =>
          String(resolution.id) === id && resolution.claimIds.length === 1
        )?.claimIds[0]
        : undefined;
      if (
        dropped && this.#lingers(`a:${dropped}`) &&
        !this.#round.includes(`a:${dropped}`)
      ) {
        if (this.#at === key) this.#at = `a:${dropped}`;
        return `a:${dropped}`;
      }
      const drafted = target &&
        snapshot.resolutions.find((resolution) =>
          resolution.state === "open" && resolution.about?.kind === target &&
          resolution.about.id === id && live.has(`r:${resolution.id}`) &&
          !this.#round.includes(`r:${resolution.id}`)
        );
      if (!drafted) return key;
      const swapped = `r:${drafted.id}`;
      if (this.#at === key) this.#at = swapped;
      return swapped;
    });
    return live;
  }

  /**
   * Whether a card that has left the queue is still shown in its place:
   * the proposal on it was set aside by the agent that answered the
   * person's note. They did not press anything, so the card stays, saying
   * what happened and offering the undo, until they carry on.
   */
  #lingers(key: string): boolean {
    if (!key.startsWith("a:") || this.#passed.has(key)) return false;
    const claim = this.#claimOf(key.slice(2));
    return claim !== undefined && isAside(claim) &&
      claim.classBy === REPLY_AGENT;
  }

  /** The card for a proposal an agent's reply set aside. */
  #asideCard(claim: Claim): TemplateResult {
    const snapshot = this.snapshot;
    // The thread the note was typed on: the claim's own, or a drop card's.
    const reply = (snapshot?.replies ?? []).findLast((reply) =>
      reply.outcome?.kind === "aside" && reply.outcome.claimId === claim.id
    );
    const target =
      snapshot?.context.find((note) => note.id === reply?.noteId)?.target ??
        { kind: "claim" as const, id: claim.id };
    return html`
      <article class="claim next-card">
        <p class="next-kind">Not a claim, from what you said</p>
        <p class="claim-statement">${claim.text}</p>
        <div class="claim-facts">
          <span class="chip held-chip">${CLASS_WORDS[
            claim.class as keyof typeof CLASS_WORDS
          ]}</span>
          <span class="chip">said by ${agentWords(claim.classBy ?? "")}</span>
        </div>
        ${this.#notes(target, "Say more about this")}
        <div class="claim-actions">
          <button
            class="primary"
            data-key="y"
            @click="${() => {
              this.#passed.add(`a:${claim.id}`);
              this.#redraw();
            }}"
          >Carry on → ${this.#cap("claims-yes")}</button>
        </div>
      </article>
    `;
  }

  #next(snapshot: ClaimsSnapshot): TemplateResult {
    if (this.#round.length === 0) this.#nextRound(snapshot);
    const live = this.#roundItems(snapshot);
    const shown = (key: string) => live.has(key) || this.#lingers(key);
    if (snapshot.next.length === 0 && !this.#round.some(shown)) {
      this.#round = [];
      this.#at = null;
      return html`
        <p class="claim-note">
          ${snapshot.summary.seedAvailable
            ? "Nothing is waiting yet. Load the prepared claims above to start."
            : "Nothing is waiting for you. Claims proposed from what you type, and anything that pulls apart, will come here."}
        </p>
      `;
    }
    const waiting = this.#round.filter(shown);
    const after = snapshot.next.length -
      waiting.filter((key) => live.has(key)).length;
    if (waiting.length === 0) {
      return html`
        <div class="next-done">
          <p>
            That's ${this.#round.length === 1
              ? "the one"
              : `all ${this.#round.length}`} in this round. ${after} more
            ${after === 1 ? "is" : "are"} waiting.
          </p>
          <button
            class="primary"
            data-key="j"
            @click="${() => {
              this.#nextRound(snapshot);
              this.#redraw();
            }}"
          >Next ${Math.min(NEXT_SHOWN, after)} ${this.#cap(
            "claims-next",
          )}</button>
        </div>
      `;
    }
    // The card shown: the one picked, or the next one still waiting after
    // it, going round.
    if (!this.#at || !shown(this.#at)) {
      const from = this.#at ? this.#round.indexOf(this.#at) : -1;
      this.#at = [
        ...this.#round.slice(from + 1),
        ...this.#round.slice(0, from + 1),
      ].find(shown) ?? waiting[0];
    }
    const at = this.#at;
    const step = (by: number) => () => {
      const index = waiting.indexOf(at);
      this.#at = waiting[(index + by + waiting.length) % waiting.length];
      this.#redraw();
    };
    return html`
      <div class="next-strip">
        <span>${this.#round.indexOf(at) + 1} of ${this.#round.length}</span>
        <span class="dots">
          ${this.#round.map((key) =>
            html`
              <span
                class="dot ${key === at ? "current" : shown(key) ? "" : "done"}"
              ></span>
            `
          )}
        </span>
        ${after > 0
          ? html`
            <span>· ${after} more waiting after this round</span>
          `
          : nothing}
        <span class="spacer"></span>
        ${waiting.length > 1
          ? html`
            <button
              class="plain"
              data-key="k"
              title="The card before"
              @click="${step(-1)}"
            >← ${this.#cap("claims-previous")}</button>
            <button
              class="plain"
              data-key="j"
              title="Skip it for now. It comes round again in this round."
              @click="${step(1)}"
            >Skip → ${this.#cap("claims-next")}</button>
          `
          : nothing}
      </div>
      <p class="claim-note next-line">
        ${TABS[0].about}${(snapshot.summary.replies?.max ?? 0) > 0
          ? nothing
          : " No agent is on to answer notes, so a note you type is kept."}
      </p>
      <div class="next-current">
        ${live.has(at)
          ? this.#nextCard(live.get(at)!, snapshot)
          : this.#asideCard(this.#claimOf(at.slice(2))!)}
      </div>
    `;
  }

  // The whole pane

  #add(event: Event): void {
    event.preventDefault();
    const text = this.#draft("claims:new");
    if (!text.trim()) return;
    const scope = this.#draft("claims:new:scope");
    const reach = this.#draft("claims:new:reach");
    const box = (event.target as Element).closest("form")
      ?.querySelector("textarea");
    this.#run(
      {
        kind: "claim-add",
        text,
        scope: scope || undefined,
        ...(reach === "inward" || reach === "outward" ? { reach } : {}),
      },
      "claims:new",
      "claims:new",
    ).then((receipt) => {
      if (receipt.status !== "succeeded") return;
      if (box) box.value = "";
      this.#beside = null;
      this.#adding = false;
      this.#tab = (receipt.result as { held?: boolean })?.held
        ? reach === "outward" ? "record" : "waiting"
        : "told";
      this.#redraw();
    });
  }

  render(): TemplateResult {
    const snapshot = this.snapshot;
    if (!snapshot) {
      return html`
        <main class="pane empty">Loading claims…</main>
      `;
    }
    const { summary } = snapshot;
    const byTab = new Map<Tab, Claim[]>();
    for (const claim of snapshot.claims) {
      const tab = placeOf(claim);
      byTab.set(tab, [...(byTab.get(tab) ?? []), claim]);
    }
    const priority = (claim: Claim) => snapshot.scores[claim.id]?.priority ?? 0;
    for (const list of byTab.values()) {
      list.sort((a, b) =>
        priority(b) - priority(a) || a.id.localeCompare(b.id)
      );
    }
    const openQuestions = snapshot.questions.filter((question) =>
      question.state === "open"
    );
    const waiting = summary.suggestions +
      snapshot.links.filter((link) => link.state === "proposed").length;
    const count = (tab: Tab): number | null =>
      tab === "next"
        ? snapshot.next.length
        : tab === "questions"
        ? openQuestions.length
        : tab === "suggestions"
        ? waiting
        : tab === "instructions" || tab === "hotspots"
        ? null
        : byTab.get(tab)?.length ?? 0;
    const tab = this.#tab ?? "next";
    const about = TABS.find((entry) => entry.tab === tab)!.about;
    const places = (["told", "waiting", "record", "aside"] as const).map((
      place,
    ) => [place, byTab.get(place)?.length ?? 0] as const);
    const words = {
      told: "told to agents",
      waiting: "waiting for you",
      record: "on record only",
      aside: "not a claim",
    };
    const tabButton = (entry: (typeof TABS)[number]) =>
      html`
        <button
          class="${entry.tab === tab ? "current" : ""}"
          @click="${(event: Event) => {
            this.#tab = entry.tab;
            (event.target as Element).closest("details")?.removeAttribute(
              "open",
            );
            this.#redraw();
          }}"
        >
          ${entry.label} ${count(entry.tab) !== null
            ? html`
              <span class="count">${count(entry.tab)}</span>
            `
            : nothing}
        </button>
      `;
    const inMore = TABS.find((entry) => entry.tab === tab)?.more === true;
    const adding = this.#adding || this.#beside !== null;
    const instructions = snapshot.instructions;
    return html`
      <main class="pane claims">
        <header class="pane-head">
          <a class="back" href="#">Sessions</a>
          <h1>Claims</h1>
          <span class="muted">
            ${places.filter(([place, n]) =>
              n > 0 || place === "told" || place === "waiting"
            ).map(([place, n]) => `${n} ${words[place]}`).join(" · ")}
          </span>
        </header>
        <div class="claims-body">
          <datalist id="claim-ids">
            ${snapshot.claims.filter((claim) => stateOf(claim) !== "gone").map((
              claim,
            ) =>
              html`
                <option value="${claim.id}">${claim.text.slice(0, 80)}</option>
              `
            )}
          </datalist>
          ${summary.seedAvailable
            ? html`
              <div class="banner seed">
                ${summary.seedClaims > 0 ? summary.seedClaims : "Some"} claims
                prepared from your earlier transcripts are waiting. Loading
                them tells agents nothing: each is held until you affirm it,
                and the likeliest come to you first, a few at a time.
                ${this.#seedBanner(summary.seedClaims)}
              </div>
            `
            : nothing}
          <nav class="claim-tabs">
            ${TABS.filter((entry) => !entry.more).map(tabButton)}
            <details class="claim-more">
              <summary class="${inMore ? "current" : ""}">
                ${inMore
                  ? TABS.find((entry) => entry.tab === tab)!.label
                  : "More"} ▾
              </summary>
              <div class="claim-more-menu">
                ${TABS.filter((entry) => entry.more).map(tabButton)}
              </div>
            </details>
            <span class="spacer"></span>
            <button
              class="plain"
              aria-expanded="${adding ? "true" : "false"}"
              @click="${() => {
                this.#adding = !adding;
                if (!this.#adding) this.#beside = null;
                this.#redraw();
              }}"
            >${adding ? "Close the add box" : "+ Add a claim"}</button>
          </nav>
          ${adding
            ? html`
              ${this.#beside === null ? nothing : html`
                <div class="claim-beside">
                  <span class="muted">A locked assumption, in the agent's words.
                    Say it as you want agents to hold it, in your own words
                    below:</span>
                  <q>${this.#beside}</q>
                  <button
                    class="plain"
                    aria-label="Put it away"
                    @click="${() => {
                      this.#beside = null;
                      this.#redraw();
                    }}"
                  >${icon("x")}</button>
                </div>
              `}
              <form class="claim-new" @submit="${(event: Event) =>
                this.#add(event)}">
                <textarea
                  rows="2"
                  data-draft="claims:new"
                  placeholder="Say how you want agents to work, in a sentence or two"
                ></textarea>
                <div class="claim-actions">
                  <label>Reaches
                    <input
                      data-draft="claims:new:scope"
                      placeholder="everywhere, or repo:app, provider:codex (when …)"
                    >
                  </label>
                  <select data-draft="claims:new:reach" title="Which kind it is">
                    <option value="">Wait until I say which kind</option>
                    <option value="inward">Teach agents</option>
                    <option
                      value="outward">Just record it: it would let agents act on their own</option>
                  </select>
                  <button
                    class="primary"
                    ?disabled="${this.#options.busy.has("claims:new")}"
                  >Add claim</button>
                </div>
              </form>
            `
            : nothing}
          ${tab === "next" ? nothing : html`
            <p class="claim-note">${about}</p>
          `}
          ${tab === "next"
            ? this.#next(snapshot)
            : tab === "questions"
            ? this.#questions(snapshot.questions)
            : tab === "hotspots"
            ? this.#hotspots(snapshot)
            : tab === "suggestions"
            ? this.#suggestions(snapshot)
            : tab === "instructions"
            ? instructions && instructions.content
              ? html`
                <p class="claim-note">
                  Version ${instructions.version}, ${when(instructions.ts)}.
                  Also written to <code>claims/instructions.md</code> in the
                  data directory.
                  ${snapshot.wordings.some((wording) =>
                      wording.state === "proposed"
                    )
                    ? "Shorter wordings of some lines are waiting for your yes or no on the Gardener tab."
                    : nothing}
                </p>
                <pre class="instructions">${instructions.content}</pre>
                ${(snapshot.dropped ?? []).map((note) =>
                  html`
                    <p class="claim-note">
                      Left out for ${note.provider} sessions in
                      <code>${note.cwd}</code>, because a hand-written file
                      there already says it (helm read it and did not change
                      it):
                    </p>
                    <ul class="claim-note">
                      ${note.lines.map((line) =>
                        html`
                          <li>
                            ${line.line} <code>[${line.claimId}]</code>, in
                            <code>${line.path}</code>
                          </li>
                        `
                      )}
                    </ul>
                  `
                )}
              `
              : html`
                <p class="claim-note">No claim is told to agents yet.</p>
              `
            : (byTab.get(tab) ?? []).length === 0
            ? html`
              <p class="claim-note">None.</p>
            `
            : (byTab.get(tab) ?? []).slice(0, 200).map((claim) =>
              this.#claim(claim)
            )}
        </div>
      </main>
    `;
  }
}
