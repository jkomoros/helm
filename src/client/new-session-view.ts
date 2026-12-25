/**
 * The new-session area of the page: the form, its agent switch and
 * Advanced (template, profile, model, permissions) with the chips that show
 * what is set there, the templates and sessions that match what is typed,
 * the router's card, the suggested templates, the directory field and the
 * worktree option. Moved out of `HelmApp` (docs/design/split-host.md) so
 * app.ts keeps the state and this file only draws it: each function reads a
 * narrow `NewSessionCtx` and calls back for every action, state change and
 * DOM lookup.
 */

import { html, nothing, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type {
  DirectoryInfo,
  HostDescription,
  ModelDescription,
  ProviderDescription,
  ProviderId,
  SessionRecord,
  SessionTemplate,
  TemplateSuggestion,
} from "../host/types.ts";
import type { Attachments } from "./attachments.ts";
import { autosize, autosizeAll, formFieldMax } from "./autosize.ts";
import type { DraftValue } from "./drafts.ts";
import { type FormModel, formModel } from "./form-model.ts";
import {
  attachButton,
  attachedList,
  type AttachTarget,
  dropped,
  dropTarget,
  pasted,
} from "./attach-view.ts";
import { keycap, tip } from "./keycaps.ts";
import { ago } from "./details.ts";
import { rankTemplates } from "../shared/template-match.ts";
import { rankSessions } from "../shared/session-match.ts";
import { type AdvancedChip, advancedChips } from "./advanced-summary.ts";
import type { LastDirectory } from "./last-directory.ts";
import { worktreeTicked } from "./worktree-choice.ts";
import {
  pickedProfileLabel,
  type ProfilePick,
  resetFull,
  resetGlance,
} from "../shared/usage.ts";
import { choiceLabel } from "../shared/top-tier.ts";
import { providerClass } from "./identity-colors.ts";
import { RESERVE_TOGGLE } from "./reserve.ts";
import type { Routed } from "./quick-route.ts";
import { icon } from "./icons.ts";
import {
  type LimitsCtx,
  providerBlocked,
  providerMark,
} from "./limits-view.ts";

/** The folder list's last choice, a path to type: no path is relative. */
export const OTHER_FOLDER = "other";

/**
 * What the new-session area reads of the page's state, and the actions it
 * offers. `HelmApp` owns all of it; nothing here keeps state of its own.
 */
export interface NewSessionCtx {
  readonly description: HostDescription | null;
  readonly sessions: ReadonlyMap<string, SessionRecord>;
  readonly busy: ReadonlySet<string>;
  readonly newProvider: ProviderId | null;
  readonly newProfile: string | null;
  readonly showingReserve: ReadonlySet<string>;
  readonly otherFolder: boolean;
  readonly folderNote: string | null;
  readonly folderSuggestions: readonly string[];
  readonly choosingFolder: boolean;
  readonly directoryAsked: string;
  readonly directoryAnswered: boolean;
  readonly directory: DirectoryInfo | null;
  readonly onThisMachine: boolean;
  readonly routed: Routed | null;
  readonly routeTitle: string | null;
  readonly formKey: number;
  readonly newFiles: Attachments;
  draft(key: string): DraftValue | undefined;
  lastDirectory(): LastDirectory | null;
  providerOf(id: string | null | undefined): ProviderDescription | undefined;
  pickProfile(provider: ProviderDescription): ProfilePick | null;
  pickedTemplate(): SessionTemplate | null;
  editedSuggestion(): TemplateSuggestion | null;
  directoryFor(cwd: string): DirectoryInfo | null;
  isReserve(profile: string): boolean;
  isPaused(profile: string): boolean;
  accountLabel(profile: string): string | null;
  profileTone(profile: string): string;
  modelTone(
    model: string | null | undefined,
    models: ModelDescription[],
  ): string;
  topTier(
    model: string | null | undefined,
    models: ModelDescription[],
  ): boolean;
  profileOptions(
    profiles: readonly string[],
    where: string,
    keep: (profile: string) => boolean,
    option: (profile: string) => TemplateResult,
  ): TemplateResult;
  limitsCtx(): LimitsCtx;
  target(into: Attachments): AttachTarget;
  /** Draws the page again. */
  refresh(): void;
  askDirectory(cwd: string): void;
  toggleReserve(where: string, show: boolean): void;
  setProfile(profile: string): void;
  /** The model chosen in the form, for whichever profile shows it. */
  setModel(model: string): void;
  pickProvider(id: string): void;
  start(event: Event): void;
  close(): void;
  routeNews(): void;
  clearRoute(): void;
  clearRouteTitle(): void;
  startRouted(
    proposed: Routed["proposed"],
    related: string[],
    go: boolean,
  ): void;
  continueThere(session: SessionRecord): void;
  pickTemplate(id: string): void;
  /** Picks a template, then puts the caret at the end of the prompt. */
  useTemplate(id: string): void;
  saveTemplate(): void;
  deleteTemplate(template: SessionTemplate): void;
  makeTemplate(): void;
  openAdvanced(field: string): void;
  suggestTemplates(): void;
  acceptSuggestion(suggestion: TemplateSuggestion): void;
  editSuggestion(suggestion: TemplateSuggestion): void;
  dismissSuggestion(suggestion: TemplateSuggestion): void;
  pickFolder(value: string): void;
  /** The typed path changed: it stays a path to type. */
  typeFolder(cwd: string): void;
  chooseFolder(cwd: string): void;
  useFolder(dir: string): void;
  setRepoWorktree(repoRoot: string, on: boolean, busy: string): void;
}

/**
 * The model a new session starts on, named outright so what is shown is
 * what runs. Until the profile's models are known, the provider chooses.
 * The choice is the form's, not the profile's (`formModel`): another
 * profile shows it too, or says it does not offer it.
 */
function newModelSelect(
  ctx: NewSessionCtx,
  provider: ProviderDescription,
  profile: string,
  shown: FormModel,
): TemplateResult {
  const models = ctx.description?.models[profile] ?? [];
  const option = (model: ModelDescription) =>
    html`
      <option
        value="${model.id}"
        ?selected="${model.id === shown.id}"
        title="${model.description}"
        class="${ctx.modelTone(model.id, models)}"
      >${choiceLabel(
        model.label,
        ctx.topTier(model.id, models),
      )}${model.default ? " (default)" : ""}</option>
    `;
  const secondary = models.filter((model) => model.secondary);
  const fallback = models.find((model) => model.default);
  // Keyed, so another profile's list is drawn afresh, on the choice.
  return html`
    ${keyed(
      `${profile} ${models.map((model) => model.id).join(" ")}`,
      html`
        <select
          name="model"
          @change="${(event: Event) =>
            ctx.setModel((event.currentTarget as HTMLSelectElement).value)}"
        >
          ${!fallback
            ? html`<option value="" ?selected="${!shown
              .id}">${provider.agent}'s default</option>`
            : nothing}
          ${models.filter((model) => !model.secondary).map(option)}
          ${secondary.length > 0
            ? html`<optgroup label="More models">${
              secondary.map(option)
            }</optgroup>`
            : nothing}
        </select>
      `,
    )}
    ${shown.missing
      ? html`
        <span class="model-note"
          role="status">${shown
            .missing} isn't offered on this account; using ${fallback?.label ??
            `${provider.agent}'s default`}</span>
      `
      : nothing}
  `;
}

export function newSessionView(ctx: NewSessionCtx): TemplateResult {
  const description = ctx.description;
  const provider = ctx.providerOf(ctx.newProvider);
  if (!description || !provider) return html`<main class="pane"></main>`;
  // A reserve profile is chosen only by hand, never kept as the choice.
  // Left unchosen, the everyday profile whose quota is most at risk of
  // going unused (`chooseProfile`, as helm picks for every new session).
  const chosen = ctx.newProfile &&
      provider.profiles.includes(ctx.newProfile) &&
      !ctx.isReserve(ctx.newProfile)
    ? ctx.newProfile
    : null;
  const pick = ctx.pickProfile(provider);
  const auto = pick?.profile ?? null;
  const profile = chosen ?? auto ?? provider.defaultProfile;
  const pickedLabel = pickedProfileLabel(
    chosen !== null,
    provider.profiles.length,
    pick?.reason ?? null,
  );
  const pickedDetail = chosen === null ? pick?.detail ?? null : null;
  const newReserve = `new:${provider.id}`;
  const folders = description.recentDirectories;
  const cwd = String(
    ctx.draft("new:cwd") ??
      ctx.lastDirectory()?.cwd ??
      folders[0] ?? "",
  );
  ctx.askDirectory(cwd);
  const other = ctx.otherFolder || folders.length === 0 ||
    !folders.includes(cwd);
  const instructions = ctx.draft("new:instructions");
  const shownModel = formModel(
    description.models[profile] ?? [],
    ctx.draft("new:model"),
    provider.profiles.flatMap((each) => description.models[each] ?? []),
  );
  const changed = advancedChips({
    template: ctx.pickedTemplate()?.name ?? null,
    provider,
    profile,
    autoProfile: auto ?? provider.defaultProfile,
    models: description.models[profile] ?? [],
    model: shownModel.id,
    missingModel: shownModel.missing,
    mode: ctx.draft(`new:mode:${provider.id}`),
    sandbox: ctx.draft("new:sandbox"),
    defaultSandbox: description.defaultSandbox,
    instructions,
    untilReset: ctx.draft("new:untilReset"),
  });
  const advanced = html`
    ${keyed(
      provider.id,
      html`
        <div class="row">
          <label>
            Profile
            <select
              name="profile"
              data-draft="new:profile:${provider.id}"
              title="${pickedDetail ?? nothing}"
              @change="${(event: Event) => {
                const select = event
                  .currentTarget as HTMLSelectElement;
                if (select.value === RESERVE_TOGGLE) {
                  // Not a choice: puts the last one back.
                  select.value = ctx.newProfile &&
                      provider.profiles.includes(ctx.newProfile)
                    ? ctx.newProfile
                    : profile;
                  ctx.toggleReserve(
                    newReserve,
                    !ctx.showingReserve.has(newReserve),
                  );
                  return;
                }
                ctx.setProfile(select.value);
              }}"
            >
              ${ctx.profileOptions(
                provider.profiles,
                newReserve,
                (each) => each === profile,
                (each) =>
                  html`
                    <option
                      value="${each}"
                      title="${each === profile && pickedDetail
                        ? pickedDetail
                        : nothing}"
                      ?selected="${each === profile}"
                      class="${ctx.isReserve(each) ? "reserve" : ""} ${ctx
                        .profileTone(each)}"
                    >${[
                      // First, so a narrow select still shows that helm
                      // picked it, not the user.
                      each === profile && pickedLabel,
                      each,
                      ctx.accountLabel(each),
                      ctx.isReserve(each) && "reserve",
                      ctx.isPaused(each) && "paused",
                    ].filter(Boolean).join(" · ")}</option>
                  `,
              )}
            </select>
          </label>
          <label>
            Model
            ${newModelSelect(ctx, provider, profile, shownModel)}
          </label>
          <label>
            Permissions
            <select name="mode" data-draft="new:mode:${provider.id}">
              ${provider.modes.map((mode) =>
                html`
                  <option
                    value="${mode.id}"
                    ?selected="${mode.id === provider.defaultMode}"
                    title="${mode.description}"
                  >${mode.label}</option>
                `
              )}
            </select>
          </label>
        </div>
        ${provider.sandbox
          ? html`
            <label class="check">
              <input
                type="checkbox"
                name="sandbox"
                data-draft="new:sandbox"
                ?checked="${description.defaultSandbox}"
              >
              Sandbox commands (Claude Code's own sandbox)
            </label>
          `
          : html`<p class="hint">${provider.confinement}</p>`}
      `,
    )}
    <label
      class="check"
      title="It works on what is left of its account's quota until the next reset (the window that resets soonest): told to wrap up 15 minutes before, then held with what it started until you write to it."
    >
      <input type="checkbox" name="untilReset" data-draft="new:untilReset">
      Pause when its account's quota resets
    </label>
    <details
      class="system-prompt"
      ?open="${typeof instructions === "string" &&
        instructions !== ""}"
      @toggle="${(event: Event) =>
        autosizeAll(event.currentTarget as HTMLDetailsElement)}"
    >
      <summary>System prompt</summary>
      <label>
        Added to ${provider.agent}'s own, for the whole session
        <textarea
          name="instructions"
          data-draft="new:instructions"
          rows="5"
          placeholder="You review code for…"
        ></textarea>
      </label>
    </details>
  `;
  // Files go with the first prompt as with any later one: dropped on the
  // form, pasted into the prompt, or picked.
  const promptFiles = html`
    <div class="prompt-files">
      ${attachButton(
        ctx.target(ctx.newFiles),
      )} ${ctx.newFiles.files.length >
          0
        ? attachedList(ctx.newFiles)
        : html`<span class="hint">Attach files, or paste or drop them</span>`}
    </div>
  `;
  // Made anew when a template is put in, so every field is filled again.
  return html`
    <main class="pane">
      ${keyed(
        ctx.formKey,
        html`
          <form
            class="new-session"
            @submit="${ctx.start}"
            @change="${() => ctx.refresh()}"
            @input="${(event: Event) => {
              // The bigger fields grow as they are typed in.
              if (event.target instanceof HTMLTextAreaElement) {
                autosize(event.target, formFieldMax());
              }
            }}"
            @dragover="${dropTarget}"
            @drop="${(event: DragEvent) =>
              dropped(event, ctx.target(ctx.newFiles))}"
          >
            <div class="pane-head">
              <button
                type="button"
                class="plain back"
                @click="${() => ctx.close()}"
              >Sessions</button>
              <h1>New intention</h1>
            </div>
            ${folderField(ctx, folders, cwd, other)}
            ${worktreeOption(ctx, cwd)}
            <label>
                  What do you want?
                  <textarea
                    name="prompt"
                    data-draft="new:prompt"
                    required
                    rows="4"
                    placeholder="The outcome, not the steps"
                    @input="${() => {
                      // The branch it proposes, and the templates it
                      // offers, follow the want.
                      ctx.refresh();
                    }}"
                    @paste="${(event: ClipboardEvent) =>
                      pasted(event, ctx.target(ctx.newFiles))}"
                  ></textarea>
                </label>
                ${promptFiles}
                <label>
                  How <span class="muted">(optional: context, constraints, where to look)</span>
                  <textarea name="how" data-draft="new:how" rows="3"></textarea>
                </label>
                ${agentSwitch(ctx, description.providers, provider)}
                <details class="advanced">
                  <summary>Advanced: template, model, permissions</summary>
                  ${templateBar(ctx, description.templates)} ${advanced}
                </details>
                ${advancedChipsView(ctx, changed)}
            ${templateMatches(ctx, description.templates, cwd)}
            ${sessionMatches(ctx, cwd)}
            ${routeCard(ctx)}
            <div class="start-row">
              <button
                class="primary large"
                title="${tip("Start", "send")}"
                ?disabled="${ctx.busy.has("start")}"
              >
                ${ctx.busy.has("start")
                  ? "Starting…"
                  : html`Start ${keycap("send")}`}
              </button>
              <button
                type="button"
                class="large route-button"
                title="Something happened (a message, a screenshot, a link)? Find the session that should hear it, or one to start"
                ?disabled="${ctx.busy.has("route")}"
                @click="${() => void ctx.routeNews()}"
              >${ctx.busy.has("route")
                ? "Finding its session…"
                : "Find its session"}</button>
            </div>
            ${suggestionsView(ctx)}
          </form>
        `,
      )}
    </main>
  `;
}

/**
 * Which agent the form starts, always in sight: one tap switches it. A
 * provider whose every profile is paused says so, and can still be chosen,
 * as its profiles can.
 */
function agentSwitch(
  ctx: NewSessionCtx,
  providers: ProviderDescription[],
  chosen: ProviderDescription,
): TemplateResult {
  if (providers.length < 2) {
    return html`<input type="hidden" name="provider" value="${chosen.id}">`;
  }
  return html`
    <div class="agent-switch" role="radiogroup" aria-label="Agent">
      ${providers.map((each) => {
        const paused = each.profiles.length > 0 &&
          each.profiles.every((profile) => ctx.isPaused(profile));
        const blocked = paused
          ? null
          : providerBlocked(ctx.limitsCtx(), each.id);
        return html`
          <label
            class="${providerClass(each.id)} ${paused
              ? "paused"
              : ""} ${blocked !== null ? "blocked" : ""}"
            title="${paused
              ? `${each.agent}: every profile is paused`
              : blocked !== null
              ? `${each.agent}: every account is at its usage limit ` +
                `until ${resetFull(blocked / 1000)}`
              : each.agent}"
          >
            <input
              type="radio"
              name="provider"
              value="${each.id}"
              .checked="${each.id === chosen.id}"
              @change="${() => ctx.pickProvider(each.id)}"
            >
            <span class="mark">${providerMark(each.id)}</span>
            ${each.label}${paused
              ? html`<span class="paused-note">paused</span>`
              : blocked !== null
              ? html`<span class="blocked-note">blocked · lifts ${
                resetGlance(
                  blocked / 1000,
                )
              }</span>`
              : nothing}
          </label>
        `;
      })}
    </div>
  `;
}

/**
 * What is set under Advanced and not its default, shown while it is
 * folded: a chip opens it at that field; the template's also clears it.
 */
function advancedChipsView(
  ctx: NewSessionCtx,
  chips: AdvancedChip[],
): TemplateResult | typeof nothing {
  if (chips.length === 0) return nothing;
  return html`
    <div class="advanced-chips">
      ${chips.map((chip) =>
        html`
          <span class="advanced-chip">
            <button
              type="button"
              class="plain"
              title="Change in Advanced"
              @click="${() => ctx.openAdvanced(chip.field)}"
            >${chip.label}</button>
            ${chip.field === "template"
              ? html`
                <button
                  type="button"
                  class="plain clear"
                  title="Use no template"
                  aria-label="Use no template"
                  @click="${() => ctx.pickTemplate("")}"
                >${icon("x")}</button>
              `
              : nothing}
          </span>
        `
      )}
    </div>
  `;
}

/** Picking a saved template, saving the form as one, or making one. */
function templateBar(
  ctx: NewSessionCtx,
  templates: SessionTemplate[],
): TemplateResult {
  const picked = ctx.pickedTemplate();
  const about = html`
    <p>A template fills in this form: the directory, agent, profile,
      model, permissions, and a system prompt. You add your own first
      prompt.</p>
    <p><strong>Save as template</strong> keeps the form as it is now.
      <strong>Make one with an agent</strong> starts a Claude session in
      the directory above that works one out with you and saves it.</p>
  `;
  return html`
    <div class="template-bar">
      <label>
        Template
        <select
          @change="${(event: Event) =>
            ctx.pickTemplate(
              (event.currentTarget as HTMLSelectElement).value,
            )}"
        >
          <option value="" ?selected="${!picked}">None</option>
          ${templates.map((each) =>
            html`
              <option
                value="${each.id}"
                ?selected="${each.id === picked?.id}"
                title="${each.description}"
              >${each.name}</option>
            `
          )}
        </select>
      </label>
      <div class="template-actions">
        <button
          type="button"
          class="plain"
          ?disabled="${ctx.busy.has("template")}"
          @click="${() => ctx.saveTemplate()}"
        >Save as template…</button>
        ${picked
          ? html`
            <button
              type="button"
              class="plain"
              ?disabled="${ctx.busy.has("template")}"
              @click="${() => ctx.deleteTemplate(picked)}"
            >Delete</button>
          `
          : nothing}
        <button
          type="button"
          class="plain"
          ?disabled="${ctx.busy.has("start")}"
          @click="${() => ctx.makeTemplate()}"
        >Make one with an agent</button>
        <helm-info
          .label="${"About templates"}"
          .content="${about}"
        ></helm-info>
      </div>
    </div>
    ${picked?.description
      ? html`<p class="hint">${picked.description}</p>`
      : nothing}
  `;
}

/**
 * Saved templates that fit the first prompt typed so far, offered as chips
 * while none is picked. Not while a suggestion is being edited: picking
 * would overwrite it.
 */
function templateMatches(
  ctx: NewSessionCtx,
  templates: SessionTemplate[],
  cwd: string,
): TemplateResult | typeof nothing {
  if (ctx.pickedTemplate() || ctx.editedSuggestion()) return nothing;
  const prompt = ctx.draft("new:prompt");
  if (typeof prompt !== "string") return nothing;
  const found = rankTemplates(prompt, templates, cwd || null);
  if (found.length === 0) return nothing;
  return html`
    <div class="template-matches">
      <span class="hint">Use a template?</span>
      ${found.map(({ template: each, strong }) =>
        html`
          <button
            type="button"
            class="pill template-chip${strong ? " primary" : ""}"
            title="${[each.description, each.cwd].filter(Boolean).join(
              "\n",
            )}"
            @click="${() => ctx.useTemplate(each.id)}"
          >${each.name}</button>
        `
      )}
    </div>
  `;
}

/**
 * Sessions of the form's repository that seem to own what is typed
 * already: one tap sends the want to that session instead, bringing it
 * back if archived. A hint only: Start still starts a new one.
 */
function sessionMatches(
  ctx: NewSessionCtx,
  cwd: string,
): TemplateResult | typeof nothing {
  const prompt = ctx.draft("new:prompt");
  if (typeof prompt !== "string" || !cwd) return nothing;
  const found = rankSessions(prompt, ctx.sessions.values(), cwd);
  if (found.length === 0) return nothing;
  return html`
    <div class="session-matches">
      ${found.map(({ session, strong }) =>
        html`
          <div class="session-match${strong ? " strong" : ""}">
            <span class="hint">Looks like</span>
            <a href="#/s/${session.id}" title="Open it">${session.title}</a>
            <span class="muted">(${session.archived
              ? "archived"
              : session.status} · ${ago(session.updatedAt)})</span>
            <button
              type="button"
              class="pill template-chip${strong ? " primary" : ""}"
              title="Send what you typed to that session instead of starting a new one${session
                  .archived
                ? "; it is brought back from the archive"
                : ""}"
              ?disabled="${ctx.busy.has("continue")}"
              @click="${() => ctx.continueThere(session)}"
            >Continue there</button>
          </div>
        `
      )}
    </div>
  `;
}

/**
 * The router's answer in the form: the session to send the news to, with
 * its reason, and any others that might fit; or a new session to start.
 * Nothing goes anywhere until the user taps.
 */
function routeCard(ctx: NewSessionCtx): TemplateResult | typeof nothing {
  const routed = ctx.routed;
  if (!routed) {
    return ctx.routeTitle
      ? html`<p class="hint route-title">
        Titled <strong>${ctx.routeTitle}</strong>
        <button
          type="button"
          class="plain"
          title="Let helm name it from what you typed"
          @click="${() => ctx.clearRouteTitle()}"
        >${icon("x")}</button>
      </p>`
      : nothing;
  }
  const typed = ctx.draft("new:prompt");
  const stale = typeof typed === "string" && typed.trim() !== routed.text;
  const busy = ctx.busy.has("continue") || ctx.busy.has("start");
  const line = (
    pick: { sessionId: string; reason: string },
    first: boolean,
  ) => {
    const session = ctx.sessions.get(pick.sessionId)!;
    return html`
      <div class="route-pick${first ? " first" : ""}">
        <span>
          ${first ? "Send to" : "Or"}
          <a href="#/s/${session.id}" title="Open it">${session.title}</a>
          <span class="muted">(${session.archived
            ? "archived"
            : session.status} · ${ago(session.updatedAt)})</span>
          ${pick.reason
            ? html`<span class="route-reason">— ${pick.reason}</span>`
            : nothing}
        </span>
        <button
          type="button"
          class="${first ? "primary" : "pill template-chip"}"
          title="Send what you typed, and the files, to that session as your message${session
              .archived
            ? "; it is brought back from the archive"
            : ""}"
          ?disabled="${busy}"
          @click="${() => ctx.continueThere(session)}"
        >Send</button>
      </div>
    `;
  };
  const via = routed.via === "words"
    ? html`<p class="hint">Matched by words only${
      routed.why ? `: ${routed.why}` : ""
    }</p>`
    : nothing;
  const staleNote = stale
    ? html`<p class="hint">You changed the text since: find again to be sure.</p>`
    : nothing;
  const dismiss = html`
    <button
      type="button"
      class="plain route-dismiss"
      title="Put this away"
      @click="${() => ctx.clearRoute()}"
    >${icon("x")}</button>
  `;
  if (routed.picks.length > 0) {
    return html`
      <div class="route-card" role="status">
        ${dismiss}
        ${routed.picks.map((pick, i) => line(pick, i === 0))}
        <div class="route-actions">
          <button
            type="button"
            class="plain"
            title="Start a new session with it instead; it is told of these"
            ?disabled="${busy}"
            @click="${() =>
              void ctx.startRouted(
                null,
                routed.picks.map((pick) => pick.sessionId),
                true,
              )}"
          >New session instead</button>
        </div>
        ${via} ${staleNote}
      </div>
    `;
  }
  const proposed = routed.proposed;
  const where = proposed?.cwd ?? null;
  return html`
    <div class="route-card" role="status">
      ${dismiss}
      <p>
        No session owns this. Start ${proposed?.title
          ? html`<strong>${proposed.title}</strong>`
          : "a new one"}${where
          ? html`
            in <code>${where}</code>
          `
          : nothing}?
        ${proposed?.reason
          ? html`<span class="route-reason">${proposed.reason}</span>`
          : nothing}
      </p>
      <div class="route-actions">
        <button
          type="button"
          class="primary"
          ?disabled="${busy}"
          @click="${() => void ctx.startRouted(proposed, [], true)}"
        >Start</button>
        <button
          type="button"
          title="Put its directory and title in the form, to change before you start"
          @click="${() => void ctx.startRouted(proposed, [], false)}"
        >Edit</button>
      </div>
      ${via} ${staleNote}
    </div>
  `;
}

/**
 * Templates an agent suggested from how sessions were started, each to
 * add as it is, put in the form to edit first, or dismiss.
 */
function suggestionsView(ctx: NewSessionCtx): TemplateResult | typeof nothing {
  const suggestions = ctx.description?.suggestions;
  if (!suggestions) return nothing;
  const { pending, looking, lastLook } = suggestions;
  const edited = ctx.editedSuggestion();
  const settings = (each: TemplateSuggestion) => {
    const t = each.template;
    const provider = t.provider
      ? ctx.providerOf(t.provider)?.label ?? t.provider
      : null;
    const mode = t.mode
      ? ctx.providerOf(t.provider ?? ctx.newProvider)?.modes.find((m) =>
        m.id === t.mode
      )?.label ?? t.mode
      : null;
    return [
      t.cwd,
      provider,
      t.profile,
      t.model,
      mode,
      t.sandbox === null ? null : t.sandbox ? "sandboxed" : "no sandbox",
      t.worktree === null ? null : t.worktree ? "new worktree" : "in place",
    ].filter(Boolean).join(" · ");
  };
  return html`
    <section class="template-suggestions" aria-label="Suggested templates">
      <div class="suggestions-head">
        <h2>Suggested templates</h2>
        <button
          type="button"
          class="plain"
          ?disabled="${looking || ctx.busy.has("suggest")}"
          title="Have an agent read the sessions you started lately and suggest templates for what repeats"
          @click="${() => ctx.suggestTemplates()}"
        >${looking ? "Looking for patterns…" : "Look for patterns now"}</button>
      </div>
      ${pending.length === 0
        ? html`<p class="hint">${
          looking
            ? "An agent is reading the sessions you started lately."
            : lastLook?.error
            ? `The last look failed: ${lastLook.error}`
            : lastLook
            ? "Nothing repeats enough to suggest a template yet."
            : "After every few sessions you start, an agent looks for " +
              "patterns in how you set them up and suggests templates here."
        }</p>`
        : pending.map((each) =>
          html`
            <div
              class="suggestion ${each.id === edited?.id ? "editing" : ""}"
            >
              <div class="suggestion-name">
                <strong>${each.template.name}</strong>
                ${each.template.description
                  ? html`<span>${each.template.description}</span>`
                  : nothing}
              </div>
              ${each.reason
                ? html`<p class="hint">${each.reason}</p>`
                : nothing}
              ${settings(each)
                ? html`<p class="suggestion-settings">${settings(each)}</p>`
                : nothing}
              ${each.template.instructions
                ? html`
                  <details>
                    <summary>System prompt</summary>
                    <p class="suggestion-prompt">${each.template
                      .instructions}</p>
                  </details>
                `
                : nothing}
              <div class="suggestion-actions">
                <button
                  type="button"
                  ?disabled="${ctx.busy.has(`suggestion:${each.id}`)}"
                  @click="${() => ctx.acceptSuggestion(each)}"
                >Add template</button>
                <button
                  type="button"
                  class="plain"
                  @click="${() => ctx.editSuggestion(each)}"
                >${each.id === edited?.id
                  ? "Editing above"
                  : "Edit first"}</button>
                <button
                  type="button"
                  class="plain"
                  ?disabled="${ctx.busy.has(`suggestion:${each.id}`)}"
                  @click="${() => ctx.dismissSuggestion(each)}"
                >Dismiss</button>
              </div>
            </div>
          `
        )}
    </section>
  `;
}

/**
 * The new session's directory: one of the folders sessions have run in,
 * or another typed in. Only the hidden or typed `cwd` is sent.
 */
function folderField(
  ctx: NewSessionCtx,
  folders: string[],
  cwd: string,
  other: boolean,
): TemplateResult {
  const pick = (event: Event) =>
    ctx.pickFolder((event.currentTarget as HTMLSelectElement).value);
  // Told at the field once helm has said there is no such folder.
  const missing = other && cwd.trim() !== "" &&
    cwd.trim() === ctx.directoryAsked && ctx.directoryAnswered &&
    ctx.directory === null && ctx.folderNote === null;
  return html`
    ${folders.length > 0
      ? html`
        <label>
          Directory
          <span class="folder-line">
          <select class="folder" @change="${pick}">
            ${folders.map((dir) =>
              html`
                <option value="${dir}" .selected="${!other && dir === cwd}">
                  ${dir}
                </option>
              `
            )}
            <option value="${OTHER_FOLDER}" .selected="${other}">
              Type another folder…
            </option>
          </select>
          ${other ? nothing : chooseButton(ctx, cwd)}
          </span>
        </label>
      `
      : nothing}
    ${other
      ? html`
        <label>
          ${folders.length > 0 ? "Path" : "Directory"}
          <span class="folder-line">
          <input
            name="cwd"
            data-draft="new:cwd"
            required
            list="folder-suggestions"
            aria-invalid="${missing ? "true" : "false"}"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="~/Code/project"
            .value="${cwd}"
            @input="${(event: Event) =>
              ctx.typeFolder((event.currentTarget as HTMLInputElement).value)}"
          >
          ${chooseButton(ctx, cwd)}
          </span>
          <datalist id="folder-suggestions">
            ${ctx.folderSuggestions.map((dir) =>
              html`<option value="${dir}"></option>`
            )}
          </datalist>
        </label>
        ${missing ? missingFolder(ctx, cwd) : nothing}
      `
      : html`<input type="hidden" name="cwd" .value="${cwd}">`}
    ${ctx.folderNote ? html`<p class="hint">${ctx.folderNote}</p>` : nothing}
  `;
}

/**
 * Choose…, which opens the Mac's own folder dialog: only on a page on
 * helm's Mac, since the dialog opens on that Mac's screen.
 */
function chooseButton(
  ctx: NewSessionCtx,
  cwd: string,
): TemplateResult | typeof nothing {
  if (!ctx.onThisMachine) return nothing;
  return html`
    <button
      type="button"
      class="choose-folder"
      title="Pick a folder in the Mac's own dialog"
      ?disabled="${ctx.choosingFolder}"
      @click="${() => ctx.chooseFolder(cwd)}"
    >${ctx.choosingFolder ? "Choosing…" : "Choose…"}</button>
  `;
}

/** Says, at the field, that the typed folder is not there, and offers near ones. */
function missingFolder(ctx: NewSessionCtx, cwd: string): TemplateResult {
  const typed = cwd.trim();
  const near = ctx.folderSuggestions.slice(0, 4);
  return html`
    <div class="folder-missing" role="alert">
      <p>${/^[~/]/.test(typed)
        ? `There is no folder at ${typed}.`
        : "Give the whole path, starting with / or ~/."}</p>
      ${near.length > 0
        ? html`
          <p class="folder-near">
            Did you mean ${near.map((dir) =>
              html`
                <button
                  type="button"
                  class="text-link small flush"
                  @click="${() => ctx.useFolder(dir)}"
                >${dir}</button>
              `
            )}
          </p>
        `
        : nothing}
    </div>
  `;
}

/**
 * Whether the session starts in a new linked worktree, and on what
 * branch. On by default in a repository's primary checkout, and always in
 * helm's own.
 */
function worktreeOption(
  ctx: NewSessionCtx,
  cwd: string,
): TemplateResult | typeof nothing {
  const info = ctx.directoryFor(cwd);
  if (!info?.repoRoot) return nothing;
  const key = `new:worktree:${info.dir}`;
  // A template's choice stands where the directory has none of its own.
  const saved = ctx.draft(key) ?? ctx.draft("new:worktree");
  const on = worktreeTicked(info, saved);
  const typed = ctx.draft("new:branch");
  const about = html`
    ${info.helm
      ? html`<p>helm runs from this checkout, so a session never works in
        it: it gets a worktree of its own.</p>`
      : nothing}
    ${on
      ? html`
        <p>A linked worktree of ${info.repoRoot}, on a new branch from
                    what it has checked out${info.worktreePlace
                      ? html`, in ${info.worktreePlace}`
                      : nothing}.</p>
        <p>Leave Branch blank and helm names it from a few words of your
                    first message, adding -2, -3 and so on if that name is taken.</p>
      `
      : html`<p>The session works in ${info.dir} itself.</p>`}
  `;
  return html`
    <div class="worktree-option">
      <div class="worktree-line">
        <label class="check">
          <input
            type="checkbox"
            name="worktree"
            data-draft="${key}"
            .checked="${on}"
            ?disabled="${info.helm}"
            @change="${() => ctx.refresh()}"
          >
          New worktree
        </label>
        <helm-info
          .label="${"About the new worktree"}"
          .content="${about}"
        ></helm-info>
        ${worktreeDefaultButton(ctx, info, on)}
      </div>
      ${on
        ? html`
          <label class="branch">
            Branch
            <input
              name="branch"
              data-draft="new:branch"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="named from your first message"
              .value="${typeof typed === "string" ? typed : ""}"
            >
          </label>
        `
        : nothing}
    </div>
  `;
}

/**
 * Where the switch is not the repository's default, a button that makes
 * it so: its next sessions start the same way unless changed on the form.
 */
function worktreeDefaultButton(
  ctx: NewSessionCtx,
  info: DirectoryInfo,
  on: boolean,
): TemplateResult | typeof nothing {
  const repoRoot = info.repoRoot;
  if (!repoRoot || info.helm || on === info.worktreeDefault) return nothing;
  const busy = `repo-worktree:${repoRoot}`;
  return html`
    <button
      type="button"
      class="plain small worktree-default"
      title="${on
        ? `New sessions in ${repoRoot} start in a new worktree, unless you untick it`
        : `New sessions in ${repoRoot} start in it, with no worktree, unless you tick it`}"
      ?disabled="${ctx.busy.has(busy)}"
      @click="${() => ctx.setRepoWorktree(repoRoot, on, busy)}"
    >Make default for this repo</button>
  `;
}
