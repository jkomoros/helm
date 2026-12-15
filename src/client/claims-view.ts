/**
 * The claims view: what helm takes the human to have said about how agents
 * should work, the words behind each claim, and the questions only the human
 * can settle. Every button here is a command through the one socket, like a
 * prompt; the page decides nothing.
 *
 * It renders into the app's own tree (no element of its own), so its fields
 * keep their drafts across a reload like every other field.
 */

import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type {
  Claim,
  ClaimsSnapshot,
  ClaimsSummary,
  Evidence,
  Question,
} from "../host/claims/types.ts";
import type { Receipt } from "../host/types.ts";
import type { NewCommand } from "./connection.ts";
import type { Drafts } from "./drafts.ts";
import { renderMarkdown } from "./markdown.ts";

type Tab =
  | "questions"
  | "proposed"
  | "held"
  | "active"
  | "unsettled"
  | "gone"
  | "instructions";

const TABS: { tab: Tab; label: string; about: string }[] = [
  {
    tab: "questions",
    label: "Questions",
    about: "Where what you have said points two ways, or is not yet clear. " +
      "Your answer becomes the claim.",
  },
  {
    tab: "proposed",
    label: "Proposed",
    about: "Read out of messages you typed into sessions. None of these " +
      "reaches an agent until you say yes.",
  },
  {
    tab: "held",
    label: "Held",
    about: "Claims about pushing, merging, posting, deleting, or what an " +
      "agent may do unasked. Agents are told none of them until you " +
      "release that one claim. Releasing one tells agents your preference; " +
      "it never answers a permission card for you.",
  },
  {
    tab: "active",
    label: "Active",
    about: "What new sessions are told.",
  },
  {
    tab: "unsettled",
    label: "Unsettled",
    about: "On record, and not clear or not consistent enough to tell agents.",
  },
  {
    tab: "gone",
    label: "Gone",
    about: "Replaced or turned down. Kept so they are not proposed again.",
  },
  {
    tab: "instructions",
    label: "Instructions",
    about: "The document generated from the active claims. Each session is " +
      "given the lines that reach its repository.",
  },
];

const LOAD_LABEL = { high: "high load", medium: "", low: "low load" };

export interface ClaimsPaneOptions {
  command(command: NewCommand, busyKey?: string): Promise<Receipt>;
  /** Asks helm for the claims again. */
  ask(): void;
  update(): void;
  drafts: Drafts;
  busy: Set<string>;
  /** Repositories the human has sessions in, to offer as scopes. */
  repositories(): string[];
}

function tabOf(claim: Claim): Tab {
  if (claim.status === "superseded" || claim.status === "rejected") {
    return "gone";
  }
  if (claim.proposed) return "proposed";
  if (claim.active) return "active";
  if (claim.status === "consistent" && claim.held) return "held";
  return "unsettled";
}

function day(date: string | null | undefined): string {
  return date ? date.slice(0, 10) : "";
}

export class ClaimsPane {
  snapshot: ClaimsSnapshot | null = null;
  #options: ClaimsPaneOptions;
  #tab: Tab | null = null;
  #editing: string | null = null;
  #open = new Set<string>();

  constructor(options: ClaimsPaneOptions) {
    this.#options = options;
  }

  /** A newer summary than the claims held: they are asked for again. */
  summarized(summary: ClaimsSummary): void {
    if (this.snapshot?.summary.revision !== summary.revision) {
      this.#options.ask();
    }
  }

  #draft(key: string): string {
    const value = this.#options.drafts.get(key);
    return typeof value === "string" ? value : "";
  }

  async #run(command: NewCommand, busyKey: string, drafts?: string) {
    const receipt = await this.#options.command(command, busyKey);
    if (receipt.status === "succeeded" && drafts) {
      this.#options.drafts.clear(drafts);
      // The fields are filled from their drafts only when new.
      this.#editing = null;
    }
    this.#options.update();
    return receipt;
  }

  #add(event: Event): void {
    event.preventDefault();
    const statement = this.#draft("claims:new");
    if (!statement.trim()) return;
    const scope = this.#draft("claims:new:scope");
    const box = (event.target as Element).closest("form")
      ?.querySelector("textarea");
    this.#run(
      { kind: "claim-add", statement, scope: scope || undefined },
      "claims:new",
      "claims:new",
    ).then((receipt) => {
      if (receipt.status !== "succeeded") return;
      if (box) box.value = "";
      this.#tab = (receipt.result as { held?: boolean })?.held
        ? "held"
        : "active";
      this.#options.update();
    });
  }

  #evidence(claim: Claim): TemplateResult {
    const shown = this.#open.has(claim.id)
      ? claim.evidence
      : claim.evidence.slice(0, 2);
    const quote = (evidence: Evidence) =>
      html`
        <blockquote class="${evidence.stance === "against" ? "against" : ""}">
          ${evidence.stance === "against"
            ? html`
              <span class="chip">against</span>
            `
            : nothing}<span class="quote">${evidence.quote}</span>
          <footer>
            ${[
              day(evidence.date),
              evidence.repo,
              evidence.source === "seed"
                ? "from earlier transcripts"
                : evidence.source === "capture"
                ? "typed into a session"
                : "typed here",
            ].filter(Boolean).join(" · ")}
            ${evidence.sessionId
              ? html`· <a href="#/s/${evidence.sessionId}">session</a>`
              : nothing}
          </footer>
        </blockquote>
      `;
    return html`
      ${claim.evidence.length === 0
        ? html`<p class="claim-note">Nothing you typed is on record for this.</p>`
        : shown.map(quote)}
      ${claim.evidence.length > 2
        ? html`
          <button
            class="plain"
            @click="${() => {
              if (!this.#open.delete(claim.id)) this.#open.add(claim.id);
              this.#options.update();
            }}"
          >
            ${this.#open.has(claim.id)
              ? "Fewer"
              : `All ${claim.evidence.length} quotes`}
          </button>
        `
        : nothing}
    `;
  }

  #editForm(claim: Claim): TemplateResult {
    const key = `claims:edit:${claim.id}`;
    const fields = () => ({
      statement: this.#draft(key) || claim.statement,
      scope: this.#draft(`${key}:scope`) || claim.scope,
    });
    const close = () => {
      this.#options.drafts.clear(key);
      this.#editing = null;
      this.#options.update();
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
            },
            claim.id,
            key,
          );
        }}"
      >
        <textarea rows="2" data-draft="${key}" .value="${claim.statement}"
        ></textarea>
        <label>
          Reaches
          <input data-draft="${key}:scope" .value="${claim.scope}">
        </label>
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

  #claim(claim: Claim): TemplateResult {
    const tab = tabOf(claim);
    const busy = this.#options.busy.has(claim.id);
    const act = (
      action: "confirm" | "reject" | "release-hold" | "hold",
      label: string,
      primary = false,
      title = "",
    ) =>
      html`
        <button
          class="${primary ? "primary" : ""}"
          title="${title}"
          ?disabled="${busy}"
          @click="${() =>
            this.#run(
              { kind: "claim-update", claimId: claim.id, action },
              claim.id,
            )}"
        >${label}</button>
      `;
    const edit = html`
      <button
        ?disabled="${busy}"
        @click="${() => {
          this.#editing = claim.id;
          this.#options.update();
        }}"
      >Edit</button>
    `;
    const replacement = claim.supersededBy &&
      this.snapshot?.claims.find((other) => other.id === claim.supersededBy);
    return html`
      <article class="claim">
        <header>
          <p class="claim-statement">${claim.statement}</p>
          <div class="claim-facts">
            <span class="chip" title="Where it reaches">${claim.scope}</span>
            ${LOAD_LABEL[claim.load]
              ? html`<span class="chip">${LOAD_LABEL[claim.load]}</span>`
              : nothing}
            ${claim.held && tab !== "held"
              ? html`<span class="chip held-chip">held</span>`
              : nothing}
            ${tab === "unsettled" || tab === "gone"
              ? html`<span class="chip">${claim.status}</span>`
              : nothing}
            <code title="The id its line in the instructions ends with"
            >${claim.id}</code>
          </div>
        </header>
        ${claim.notes
          ? html`<p class="claim-note">${claim.notes}</p>`
          : nothing}
        ${replacement
          ? html`<p class="claim-note">Replaced by: ${replacement.statement}</p>`
          : nothing}
        ${this.#evidence(claim)}
        ${this.#editing === claim.id ? this.#editForm(claim) : html`
          <div class="claim-actions">
            ${tab === "proposed"
              ? [
                act(
                  "confirm",
                  "Yes, I hold this",
                  true,
                  claim.held
                    ? "It will still be held, as it touches an outward act"
                    : "",
                ),
                edit,
                act("reject", "No"),
              ]
              : tab === "held"
              ? [
                act(
                  "release-hold",
                  "Tell agents this",
                  true,
                  "Agents are told this as your preference. It grants nothing: permission cards still come to you.",
                ),
                edit,
                act("reject", "Withdraw"),
              ]
              : tab === "active"
              ? [edit, act("hold", "Hold"), act("reject", "Withdraw")]
              : tab === "unsettled"
              ? [
                act("confirm", "Yes, I hold this", true),
                edit,
                act("reject", "No"),
              ]
              : [act("confirm", "Bring back")]}
          </div>
        `}
      </article>
    `;
  }

  #question(question: Question): TemplateResult {
    const key = `claims:answer:${question.id}`;
    const busy = this.#options.busy.has(question.id);
    const answer = (
      command: { option?: number; text?: string; dismiss?: boolean },
    ) =>
      this.#run(
        { kind: "claim-answer", questionId: question.id, ...command },
        question.id,
        key,
      );
    const claims = question.claimIds.flatMap((id) =>
      this.snapshot?.claims.find((claim) => claim.id === id) ?? []
    );
    return html`
      <article class="claim question-card">
        <header>
          <p class="claim-statement">${question.question}</p>
          <div class="claim-facts">
            ${LOAD_LABEL[question.load]
              ? html`<span class="chip">${LOAD_LABEL[question.load]}</span>`
              : nothing}
            ${question.held
              ? html`
                <span
                  class="chip held-chip"
                  title="About an outward act: your answer is recorded, and agents are told it only once you release that claim"
                >held</span>
              `
              : nothing}
          </div>
        </header>
        ${question.sides.map((side) =>
          html`
            <div class="side">
              ${side.label ? html`<h3>${side.label}</h3>` : nothing}
              ${side.quotes.slice(0, 3).map((quote) =>
                html`
                  <blockquote>
                    <span class="quote">${quote.quote}</span>
                    <footer>${[day(quote.date), quote.origin].filter(Boolean)
                      .join(" · ")}</footer>
                  </blockquote>
                `
              )}
            </div>
          `
        )}
        ${question.sides.length === 0
          ? claims.map((claim) =>
            html`<p class="claim-note">On record: ${claim.statement}</p>`
          )
          : nothing}
        <div class="options">
          ${question.options.map((option) =>
            html`
              <button
                ?disabled="${busy}"
                @click="${() => answer({ option: option.n })}"
              >${option.text}</button>
            `
          )}
        </div>
        <form
          class="claim-actions"
          @submit="${(event: Event) => {
            event.preventDefault();
            const text = this.#draft(key);
            if (text.trim()) answer({ text });
          }}"
        >
          <input
            data-draft="${key}"
            placeholder="Or say it in your own words"
          >
          <button ?disabled="${busy}">Answer</button>
          <button
            type="button"
            class="plain"
            ?disabled="${busy}"
            @click="${() => answer({ dismiss: true })}"
          >Not worth settling</button>
        </form>
      </article>
    `;
  }

  #instructions(snapshot: ClaimsSnapshot): TemplateResult {
    const { instructions, runs, summary } = snapshot;
    const busy = this.#options.busy.has("claims:run");
    const run = (run: "extract" | "instructions") => () =>
      this.#run({ kind: "claims-run", run }, "claims:run");
    return html`
      <div class="claim-actions">
        <button ?disabled="${busy}" @click="${run("instructions")}">
          Reword now
        </button>
        <button
          ?disabled="${busy || summary.queued === 0}"
          @click="${run("extract")}"
        >Read ${summary.queued} typed messages now</button>
      </div>
      ${runs.length > 0
        ? html`
          <details class="runs">
            <summary>What helm's agents last did for claims</summary>
            ${runs.map((run) =>
              html`
                <p class="claim-note">
                  ${run.startedAt.slice(0, 16).replace("T", " ")} ·
                  ${run.kind === "extract"
                    ? "read typed messages"
                    : "worded the instructions"} · ${run.state}${run.outcome
                    ? `: ${run.outcome}`
                    : ""}
                  ${run.sessionId
                    ? html`· <a href="#/s/${run.sessionId}">session</a>`
                    : nothing}
                </p>
              `
            )}
          </details>
        `
        : nothing}
      ${instructions
        ? html`
          <p class="claim-note">
            Version ${instructions.version}, ${day(
              instructions.ts,
            )}, ${instructions
                .writer === "opus"
              ? "worded by Opus and checked line by line against the claims"
              : "each claim in its own words"}. Also at
            <code>data/claims/instructions.md</code>.
          </p>
          <div class="md instructions">
            ${unsafeHTML(renderMarkdown(instructions.content, false))}
          </div>
        `
        : html`<p class="claim-note">Nothing yet: no claim is active.</p>`}
    `;
  }

  render(): TemplateResult {
    const snapshot = this.snapshot;
    if (!snapshot) {
      return html`
        <main class="pane claims">
          <div class="pane-head">
            <a class="plain back" href="#">Sessions</a>
            <h1>Claims</h1>
          </div>
          <div class="claims-body">
            <p class="claim-note">Loading…</p>
          </div>
        </main>
      `;
    }
    const { summary } = snapshot;
    const questions = snapshot.questions
      .filter((question) => question.state === "open")
      .sort((a, b) => a.rank - b.rank);
    const byTab = new Map<Tab, Claim[]>();
    for (const claim of snapshot.claims) {
      const tab = tabOf(claim);
      byTab.set(tab, [...(byTab.get(tab) ?? []), claim]);
    }
    const count = (tab: Tab) =>
      tab === "questions"
        ? questions.length
        : tab === "instructions"
        ? null
        : byTab.get(tab)?.length ?? 0;
    const tab = this.#tab ??
      (questions.length > 0
        ? "questions"
        : count("proposed")
        ? "proposed"
        : "active");
    const about = TABS.find((each) => each.tab === tab)!.about;
    const order = { high: 0, medium: 1, low: 2 };
    const claims = [...(byTab.get(tab) ?? [])].sort((a, b) =>
      order[a.load] - order[b.load] ||
      b.updatedAt.localeCompare(a.updatedAt)
    );
    const repositories = this.#options.repositories();
    return html`
      <main class="pane claims">
        <div class="pane-head">
          <a class="plain back" href="#">Sessions</a>
          <h1>Claims</h1>
          <span class="session-facts">
            ${summary.active} active · ${summary.queued} typed messages
            waiting to be read
          </span>
        </div>
        <div class="claims-body">
          ${summary.seedAvailable
            ? html`
              <div class="banner seed">
                Claims mined from your earlier transcripts are waiting in
                <code>data/claims-seed</code>. Loading them makes active only
                the ones that are consistent, in your words, and not about
                an outward act.
                <button
                  ?disabled="${this.#options.busy.has("claims:seed")}"
                  @click="${() =>
                    this.#run({ kind: "claims-import" }, "claims:seed")}"
                >Load the seed</button>
              </div>
            `
            : nothing}
          <form class="claim-new" @submit="${(event: Event) =>
            this.#add(event)}">
            <textarea
              rows="2"
              data-draft="claims:new"
              placeholder="A steer, in your words: how should agents work?"
              @keydown="${(event: KeyboardEvent) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  this.#add(event);
                }
              }}"
            ></textarea>
            <div class="claim-actions">
              <label>
                Reaches
                <select data-draft="claims:new:scope">
                  <option value="">every repository</option>
                  ${repositories.map((name) =>
                    html`<option value="repo:${name}">${name} only</option>`
                  )}
                </select>
              </label>
              <button
                class="primary"
                ?disabled="${this.#options.busy.has("claims:new")}"
              >Add claim</button>
            </div>
          </form>
          <nav class="claim-tabs">
            ${TABS.map((each) =>
              html`
                <button
                  class="${each.tab === tab ? "current" : "plain"}"
                  @click="${() => {
                    this.#tab = each.tab;
                    this.#options.update();
                  }}"
                >
                  ${each.label}${count(each.tab) === null ? nothing : html`
                    <span class="count">${count(each.tab)}</span>
                  `}
                </button>
              `
            )}
          </nav>
          <p class="claim-note about">${about}</p>
          ${tab === "questions"
            ? questions.length > 0
              ? questions.map((question) => this.#question(question))
              : html`<p class="claim-note">Nothing to settle.</p>`
            : tab === "instructions"
            ? this.#instructions(snapshot)
            : claims.length > 0
            ? claims.map((claim) => this.#claim(claim))
            : html`<p class="claim-note">None.</p>`}
        </div>
      </main>
    `;
  }
}
