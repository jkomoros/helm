/**
 * The Dreams page (`#/dreams`): the backlog spare quota is spent on
 * (docs/spare-quota.md). The ranked list, with ↑ and ↓; agents' proposals,
 * each with Accept or Drop; an add box; and what is done, folded. A run may
 * work on any item, but lands only one the user accepted: Accept shows on
 * every item not yet accepted, wherever it is.
 */

import { html, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import { clockWithDay } from "../shared/park-time.ts";
import { inlineMarkdown, markdown } from "./markdown.ts";
import {
  type Dream,
  type DreamKind,
  type DreamRisk,
  type DreamSize,
  type DreamStatus,
  isAccepted,
} from "../host/dreams.ts";
import type { SpareRun } from "../host/spare-run.ts";
import type { Spare } from "../host/spare.ts";
import {
  type OfferItem,
  offerKey,
  type SpareOffer,
} from "../host/spare-offer.ts";

/** What the Dreams page shows beside the dreams. */
export interface DreamsContext {
  /** Each everyday account with a run's worth spare, soonest reset first. */
  spares: readonly Spare[];
  /** The latest runs, newest first. */
  runs: readonly SpareRun[];
  /** The user's switch: helm starts runs by itself. */
  auto: boolean;
  /** Offers now, one per account (docs/spare-quota.md §3½). */
  offers: readonly SpareOffer[];
  /** Accounts the user said not to offer for. */
  never: readonly string[];
  /** A profile's short name. */
  name: (profile: string) => string;
  /** Opens a session. */
  open: (sessionId: string) => void;
  now: number;
}

const END_WORDS = {
  reset: "stopped at the reset",
  spent: "stopped: nothing left spare",
  finished: "finished",
  stopped: "stopped",
} as const;

/** A time, with its day unless it is today ("Sun 9:00 AM"). */
const clock = (ms: number): string => clockWithDay(ms);

export interface DreamsPaneOptions {
  /** Sends a command; resolves true when it succeeded. */
  command: (command: Record<string, unknown>) => Promise<boolean>;
  /**
   * The user's "Land it" on an accepted item left at a PR: starts a session
   * that lands it by its repository's usual rules. Resolves true once it
   * started.
   */
  land: (dream: Dream) => Promise<boolean>;
  update: () => void;
}

const KIND_WORDS: Record<DreamKind, string> = {
  build: "build",
  think: "think",
  review: "review",
};

const STATUS_WORDS: Record<DreamStatus, string> = {
  proposed: "proposed",
  open: "open",
  running: "running",
  ready: "ready to land",
  done: "done",
  dropped: "dropped",
};

/** The page's own state; the dreams come from the host. */
export class DreamsPane {
  #options: DreamsPaneOptions;
  #adding = false;
  #open = new Set<string>();
  /** Each offer's ticks, by its key and reset: what Start these starts. */
  #ticks = new Map<
    string,
    { ticked: Set<string>; keep: Set<string>; more: boolean }
  >();

  constructor(options: DreamsPaneOptions) {
    this.#options = options;
  }

  async #save(
    dreamId: string | undefined,
    fields: Record<string, unknown>,
    status?: DreamStatus,
  ): Promise<boolean> {
    return await this.#options.command({
      kind: "save-dream",
      ...(dreamId ? { dreamId } : {}),
      fields,
      ...(status ? { status } : {}),
    });
  }

  /** Moves a dream one place up or down the ranked list. */
  #move(ranked: readonly Dream[], index: number, by: -1 | 1): void {
    const order = ranked.map((dream) => dream.id);
    const to = index + by;
    if (to < 0 || to >= order.length) return;
    [order[index], order[to]] = [order[to], order[index]];
    void this.#options.command({ kind: "rank-dreams", order });
  }

  #addBox(): TemplateResult {
    if (!this.#adding) {
      return html`
        <button
          class="dreams-add-open"
          @click="${() => {
            this.#adding = true;
            this.#options.update();
          }}"
        >+ Add a dream</button>
      `;
    }
    const submit = async (event: Event) => {
      event.preventDefault();
      const form = event.currentTarget as HTMLFormElement;
      const data = new FormData(form);
      const ok = await this.#save(undefined, {
        title: String(data.get("title") ?? ""),
        body: String(data.get("body") ?? ""),
        kind: String(data.get("kind") ?? "build"),
        size: String(data.get("size") ?? "M"),
        risk: String(data.get("risk") ?? "ask"),
        ...(String(data.get("repo") ?? "").trim()
          ? { repo: String(data.get("repo")) }
          : {}),
      });
      if (ok) {
        form.reset();
        this.#adding = false;
        this.#options.update();
      }
    };
    const choice = <T extends string>(
      name: string,
      values: readonly T[],
      chosen: T,
    ) =>
      html`
        <select name="${name}">
          ${values.map((value) =>
            html`
              <option value="${value}" ?selected="${value ===
                chosen}">${value}</option>
            `
          )}
        </select>
      `;
    return html`
      <form class="dreams-add" @submit="${submit}">
        <input name="title" placeholder="What would be worth doing" required>
        <textarea name="body" rows="3" placeholder="Why, and where to look"
        ></textarea>
        <div class="dreams-add-row">
          ${choice<DreamKind>("kind", ["build", "think", "review"], "build")}
          ${choice<DreamSize>("size", ["S", "M", "L"], "M")}
          ${choice<DreamRisk>("risk", ["ask", "safe"], "ask")}
          <input name="repo" placeholder="Directory (left out: helm)">
          <button type="submit">Add</button>
          <button
            type="button"
            @click="${() => {
              this.#adding = false;
              this.#options.update();
            }}"
          >Cancel</button>
        </div>
      </form>
    `;
  }

  #row(
    dream: Dream,
    actions: TemplateResult | typeof nothing,
  ): TemplateResult {
    const open = this.#open.has(dream.id);
    return html`
      <li class="dream ${dream.status}">
        <div class="dream-line">
          <button
            class="bare dream-title"
            aria-expanded="${open}"
            @click="${() => {
              if (open) this.#open.delete(dream.id);
              else this.#open.add(dream.id);
              this.#options.update();
            }}"
          >${inlineMarkdown(dream.title)}</button>
          <span class="dream-tags muted">
            ${KIND_WORDS[dream.kind]} · ${dream.size} · ${dream.risk === "safe"
              ? "safe"
              : "ask first"}${dream.status === "open" ? nothing : html`
              · ${STATUS_WORDS[dream.status]}
            `}
          </span>
          <span class="dream-actions">${dream.status === "proposed" ||
              dream.status === "done" || dream.status === "dropped" ||
              isAccepted(dream)
            ? nothing
            : html`
              <button
                title="Accept it, so a run may land it"
                @click="${() => this.#save(dream.id, {}, dream.status)}"
              >Accept</button>
            `}${dream.status === "ready" && dream.pr && isAccepted(dream)
            ? html`
              <button
                title="Start a session that lands its pull request by the repository's usual rules"
                @click="${async () => {
                  if (await this.#options.land(dream)) {
                    await this.#save(dream.id, {}, "done");
                  }
                }}"
              >Land it</button>
            `
            : nothing}${actions}</span>
        </div>
        ${open
          ? html`
            <div class="dream-more">
              ${dream.body ? markdown(dream.body) : nothing}
              ${dream.note
                ? html`<p class="muted">${inlineMarkdown(dream.note)}</p>`
                : nothing}
              ${dream.pr
                ? html`<p><a href="${dream.pr}" target="_blank" rel="noopener">${dream.pr}</a></p>`
                : nothing}
              <p class="muted">${dream.repo} · from ${dream.source}</p>
            </div>
          `
          : nothing}
      </li>
    `;
  }

  /** An offer's ticks, the picks ticked when first seen. */
  #ticksOf(offer: SpareOffer) {
    const key = `${offerKey(offer)}|${offer.resetsAt}`;
    let ticks = this.#ticks.get(key);
    if (!ticks) {
      ticks = {
        ticked: new Set(offer.picks.map((item) => item.id)),
        keep: new Set(),
        more: false,
      };
      this.#ticks.set(key, ticks);
    }
    return ticks;
  }

  /**
   * One offer: the account, budget and deadline; the picks, ticked, and
   * more to swap in; a running total; Start these, Not now, Don't offer.
   */
  #offer(offer: SpareOffer, context: DreamsContext): TemplateResult {
    const ticks = this.#ticksOf(offer);
    const name = context.name(offer.profile);
    const window = offer.window === "five_hour" ? "5-hour window" : "week";
    const items = [...offer.picks, ...offer.more];
    const total = items.filter((item) => ticks.ticked.has(item.id))
      .reduce((sum, item) => sum + item.cost, 0);
    const over = total > offer.spendable + 1e-9;
    const percent = (share: number) => `${Math.round(share * 100)}%`;
    const line = (item: OfferItem) => {
      const ticked = ticks.ticked.has(item.id);
      const keep = ticks.keep.has(item.id);
      return html`
        <li class="offer-item ${ticked ? "ticked" : ""}">
          <label>
            <input
              type="checkbox"
              .checked="${ticked}"
              @change="${() => {
                if (ticked) ticks.ticked.delete(item.id);
                else ticks.ticked.add(item.id);
                this.#options.update();
              }}"
            >
            <span class="offer-title">${inlineMarkdown(item.title)}</span>
          </label>
          <span class="dream-tags muted">
            ${item.repo.split("/").filter(Boolean).pop()} · ${item.size} ·
            ${item.ready
              ? "land it"
              : item.risk === "safe"
              ? item.kind === "build" ? "build to a PR" : item.kind
              : "design only"}${item.accepted ? "" : " · not accepted"}
            · ~${percent(item.cost)}
          </span>
          ${ticked
            ? html`
              <button
                class="plain small offer-keep"
                title="${keep
                  ? "Keeps going after " + clock(offer.cutoff) +
                    " as an ordinary session. Tap for bonus only."
                  : "Bonus only: wrapped up and held at " +
                    clock(offer.cutoff) + ". Tap to let it keep going."}"
                @click="${() => {
                  if (keep) ticks.keep.delete(item.id);
                  else ticks.keep.add(item.id);
                  this.#options.update();
                }}"
              >${keep ? "keeps going after" : "bonus only"}</button>
            `
            : nothing}
        </li>
      `;
    };
    const ticked = items.filter((item) => ticks.ticked.has(item.id));
    return html`
      <section class="spare-offer">
        <h2>
          ${icon("spark")} ${name} has ~${percent(
            offer.spendable,
          )} of its ${window} spare
          until ${clock(offer.resetsAt)}
        </h2>
        <p class="muted">
          Quota that would go unused at the reset, even if you came in now
          with your busiest stretch. What you start runs on ${name} only,
          paced together to use it, and stops at ${clock(offer.cutoff)}
          unless you let it keep going.
        </p>
        ${offer.empty
          ? html`<p class="offer-empty">${offer.empty}</p>`
          : nothing}
        ${offer.picks.length > 0
          ? html`<ul class="offer-list">${offer.picks.map(line)}</ul>`
          : nothing}
        ${offer.more.length > 0
          ? ticks.more || offer.picks.length === 0
            ? html`
              <h3>More it could take</h3>
              <ul class="offer-list">${offer.more.map(line)}</ul>
            `
            : html`
              <button
                class="plain flush offer-more"
                @click="${() => {
                  ticks.more = true;
                  this.#options.update();
                }}"
              >More suggestions (${offer.more.length})</button>
            `
          : nothing}
        <div class="offer-actions">
          <span class="offer-total ${over ? "over" : ""}">
            ${ticked.length} ticked · ~${percent(total)} of
            ~${percent(offer.spendable)}${over ? " (over budget)" : ""}
          </span>
          <button
            class="primary"
            ?disabled="${ticked.length === 0}"
            @click="${() =>
              this.#options.command({
                kind: "spare-offer",
                action: "start",
                profile: offer.profile,
                window: offer.window,
                items: ticked.map((item) => ({
                  id: item.id,
                  keepGoing: ticks.keep.has(item.id),
                })),
              })}"
          >Start these</button>
          <button
            title="Not for this ${window}: asked again after its reset, and not within 12 hours"
            @click="${() =>
              this.#options.command({
                kind: "spare-offer",
                action: "snooze",
                profile: offer.profile,
                window: offer.window,
              })}"
          >Not now</button>
          <button
            class="plain"
            title="Never offer spare quota on ${name}; undo it below"
            @click="${() =>
              this.#options.command({
                kind: "spare-offer",
                action: "never",
                profile: offer.profile,
              })}"
          >Don't offer for ${name}</button>
        </div>
      </section>
    `;
  }

  /** Accounts not offered for, each with Offer again. */
  #never(context: DreamsContext): TemplateResult | typeof nothing {
    if (context.never.length === 0) return nothing;
    return html`
      <p class="muted offer-never">
        Not offered for: ${context.never.map((profile) =>
          html`
            ${context.name(profile)}
            <button
              class="plain"
              @click="${() =>
                this.#options.command({
                  kind: "spare-offer",
                  action: "allow",
                  profile,
                })}"
            >Offer again</button>
          `
        )}
      </p>
    `;
  }

  #spare(context: DreamsContext, ranked: number): TemplateResult {
    const going = context.runs.filter((run) => run.endedAt === null);
    // An account with an offer above has its card there instead.
    const offered = context.spares.filter((spare) =>
      !going.some((run) => run.profile === spare.profile) &&
      !context.offers.some((offer) => offer.profile === spare.profile)
    );
    if (going.length === 0 && offered.length === 0) return html``;
    return html`
      <div class="dreams-spare">
        ${going.map((run) =>
          html`
            <div class="dreams-spare-line">
              ${icon("spark")} Spending ${context.name(
                run.profile,
              )}: stops ${clock(
                run.wrappedAt ? run.resetsAt : run.cutoff,
              )}
              <button @click="${() => context.open(run.rootId)}">Open</button>
            </div>
          `
        )} ${offered.map((spare) =>
          html`
            <div class="dreams-spare-line">
              ${icon("spark")} ${context.name(spare.profile)}: ~${Math.round(
                spare.spendable * 100,
              )}% spare until ${clock(spare.resetsAt)}
              <button
                ?disabled="${ranked === 0}"
                title="${ranked === 0
                  ? "Nothing ranked to spend it on"
                  : "Start a run on this account: it works down the list " +
                    "until " + clock(spare.cutoff) +
                    ", and stops at ready pull requests"}"
                @click="${() =>
                  this.#options.command({
                    kind: "spend-spare",
                    profile: spare.profile,
                  })}"
              >Spend it</button>
            </div>
          `
        )}
      </div>
    `;
  }

  #runs(context: DreamsContext): TemplateResult | typeof nothing {
    const past = context.runs.filter((run) => run.endedAt !== null);
    if (past.length === 0) return nothing;
    return html`
      <details class="dreams-past">
        <summary>Last runs (${past.length})</summary>
        <ul class="dream-list">${past.map((run) =>
          html`
            <li class="dream">
              <div class="dream-line">
                <button
                  class="bare dream-title"
                  @click="${() => context.open(run.rootId)}"
                >
                  ${context.name(run.profile)}, ${new Date(run.startedAt)
                    .toLocaleString([], {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                </button>
                <span class="dream-tags muted">
                  ${run.endReason ? END_WORDS[run.endReason] : ""}${run
                          .startUtilization !== null &&
                      run.endUtilization !== null
                    ? ` · used ${
                      Math.round(
                        (run.endUtilization - run.startUtilization) * 100,
                      )
                    }% of ${Math.round(run.budget * 100)}% spare`
                    : ""}
                </span>
              </div>
            </li>
          `
        )}</ul>
      </details>
    `;
  }

  render(dreams: readonly Dream[], context: DreamsContext): TemplateResult {
    const of = (...statuses: DreamStatus[]) =>
      dreams.filter((dream) => statuses.includes(dream.status));
    const ranked = of("open");
    const proposed = of("proposed");
    const going = of("running", "ready");
    const past = of("done", "dropped");
    const drop = (dream: Dream) =>
      html`
        <button
          title="Take it off the list"
          @click="${() => this.#save(dream.id, {}, "dropped")}"
        >Drop</button>
      `;
    return html`
      <main class="pane dreams">
        <header class="pane-head">
          <a class="back" href="#">Sessions</a>
          <h1>Dreams</h1>
          <span class="muted">
            ${ranked.length} ranked${proposed.length
              ? ` · ${proposed.length} proposed`
              : ""}
          </span>
        </header>
        <div class="dreams-body">
          <p class="muted">
            Work worth doing when an account would otherwise reset with quota
            unused. A run takes the highest-ranked item that fits the time
            left. One you accepted may land by the repo's usual rules; any
            other stops at its pull request until you accept it.
          </p>
          ${context.offers.map((offer) => this.#offer(offer, context))}
          ${this.#spare(
            context,
            dreams.filter((d) => d.status === "open").length,
          )}
          <label
            class="dreams-auto"
            title="When an account would reset with quota left over even after your busiest stretch, helm starts a run on it by itself: at most 4 a day, never during quiet or on low battery, never on a reserve or paused account. Runs stop at ready pull requests for you to land."
          >
            <input
              type="checkbox"
              .checked="${context.auto}"
              @change="${(event: Event) =>
                this.#options.command({
                  kind: "set-spare-auto",
                  on: (event.currentTarget as HTMLInputElement).checked,
                })}"
            >
            Spend spare quota by itself
          </label>
          ${this.#addBox()}
          ${going.length
            ? html`
              <h2>Under way</h2>
              <ul class="dream-list">${going.map((dream) =>
                this.#row(dream, nothing)
              )}</ul>
            `
            : nothing}
          <h2>Ranked</h2>
          ${ranked.length === 0
            ? html`<p class="muted">Nothing yet.</p>`
            : html`
              <ol class="dream-list">${ranked.map((dream, index) =>
                this.#row(
                  dream,
                  html`
                    <button
                      title="Up"
                      aria-label="Up"
                      ?disabled="${index === 0}"
                      @click="${() => this.#move(ranked, index, -1)}"
                    >${icon("up")}</button>
                    <button
                      title="Down"
                      aria-label="Down"
                      ?disabled="${index === ranked.length - 1}"
                      @click="${() => this.#move(ranked, index, 1)}"
                    >${icon("down")}</button>
                    ${drop(dream)}
                  `,
                )
              )}</ol>
            `}
          ${proposed.length
            ? html`
              <h2>Proposed by agents</h2>
              <p class="muted">
                A run may work on one, but stops at its pull request until you
                accept it.
              </p>
              <ul class="dream-list">${proposed.map((dream) =>
                this.#row(
                  dream,
                  html`
                    <button
                      @click="${() => this.#save(dream.id, {}, "open")}"
                    >Accept</button>
                    ${drop(dream)}
                  `,
                )
              )}</ul>
            `
            : nothing}
          ${past.length
            ? html`
              <details class="dreams-past">
                <summary>Done and dropped (${past.length})</summary>
                <ul class="dream-list">${past.map((dream) =>
                  this.#row(
                    dream,
                    html`
                      <button
                        title="Put it back on the list"
                        @click="${() => this.#save(dream.id, {}, "open")}"
                      >Reopen</button>
                    `,
                  )
                )}</ul>
              </details>
            `
            : nothing}
          ${this.#never(context)} ${this.#runs(context)}
        </div>
      </main>
    `;
  }
}
