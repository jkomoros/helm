/**
 * The limits area of the page: Usage at the foot of the rail (forecast,
 * blocks, risk, each account's windows, spare quota and the resume queue),
 * the machine's load and keep-awake lines, remote machines' CPU chips, and
 * the context gauges. Moved out of `HelmApp` (docs/design/split-host.md) so
 * app.ts keeps the state and this file only draws it: each function reads a
 * narrow `LimitsCtx` and calls back for the few actions it offers.
 */

import { html, nothing, svg, type TemplateResult } from "lit";
import type {
  HostDescription,
  KeepAwakeStatus,
  LoadStatus,
  ProfileLimit,
  ProfileResets,
  ProviderDescription,
  QuietStatus,
  RemoteCpuStatus,
  SessionLoad,
  SessionRecord,
} from "../host/types.ts";
import { type Spare, spareOf } from "../host/spare.ts";
import type { SpareRun } from "../host/spare-run.ts";
import { forecastCoverage } from "../host/forecast.ts";
import { heldFor } from "./quiet-view.ts";
import {
  blockedUntil,
  blockingWindows,
  type ForecastLine,
  forecastLine,
  KIND_TAG,
  loginCommand,
  type LoginState,
  percentOf,
  type ProfileUsage,
  profileUsage,
  PROVIDER_MARK,
  providerBlockedUntil,
  providerGlyph,
  RESET_SOON_MS,
  resetCommand,
  resetConfirmLines,
  resetFull,
  resetGlance,
  resetOfferLine,
  resetRowGlance,
  resetsBadge,
  resetSoon,
  resetSpendLine,
  resetTime,
  resumeQueue,
  shortProfile,
  shortRisk,
  shortRiskGlance,
  shortRiskLine,
  shortRiskTitle,
  shortWindowLabel,
  signInEmail,
  spareLine,
  usageBar,
  usageLevel,
  type UsageLevelShown,
  usageSummary,
  WINDOW_LABEL,
} from "../shared/usage.ts";
import { contextGauge, contextRemaining } from "./session-model.ts";
import { TOP_TIER_MARK } from "../shared/top-tier.ts";
import { SCOPE_WINDOW } from "../host/usage-scope.ts";
import { providerClass } from "./identity-colors.ts";
import { reserveToggleLabel, splitReserve } from "./reserve.ts";
import { runStops } from "./spare-mark.ts";
import { copyable } from "./copy.ts";
import { chipText, chipTitle, machineLine } from "./load.ts";
import { remoteCpuChip } from "./remote-cpu.ts";
import { icon, isIconName } from "./icons.ts";
import { tip } from "./keycaps.ts";

/**
 * What the limits area reads of the page's state, and the actions it offers.
 * `HelmApp` owns all of it; nothing here keeps state of its own.
 */
export interface LimitsCtx {
  readonly description: HostDescription | null;
  readonly limits: readonly ProfileLimit[];
  readonly sessions: ReadonlyMap<string, SessionRecord>;
  readonly load: LoadStatus | null;
  readonly keepAwake: KeepAwakeStatus | null;
  readonly remoteCpu: readonly RemoteCpuStatus[];
  /** How open the Usage panel is. */
  readonly usageLevel: UsageLevelShown;
  /** Whether the open Usage panel lists its reserve accounts. */
  readonly showingReserve: boolean;
  /** The profiles whose resume queue is open. */
  readonly openQueues: ReadonlySet<string>;
  /** The reset the user is asked to confirm spending, if any. */
  readonly confirmingReset: { profile: string; offerId: string | null } | null;
  /** Commands in flight, by busy key. */
  readonly busy: ReadonlySet<string>;
  /** The account's usage-limit resets, or its newest spend of one. */
  resets(profile: string): ProfileResets | null;
  /** Opens the confirm step for one of an account's resets; null closes it. */
  askReset(ask: { profile: string; offerId: string | null } | null): void;
  /** Spends the reset being confirmed. */
  useReset(): void;
  /** Lets an account's paused sessions fall due now. */
  resumeAll(profile: string): void;
  login(profile: string): LoginState;
  isReserve(profile: string): boolean;
  isPaused(profile: string): boolean;
  profileName(profile: string): TemplateResult;
  accountLabel(profile: string): string | null;
  accountTitle(profile: string): string;
  providerOf(id: string | null | undefined): ProviderDescription | undefined;
  showUsage(level: UsageLevelShown): void;
  toggleReserve(show: boolean): void;
  toggleQueue(profile: string): void;
  openSpend(): void;
  openRunning(): void;
  setPaused(profile: string, paused: boolean): void;
  checkProfile(profile: string): void;
  spendSpare(profile: string): void;
  revealSpare(run: SpareRun): void;
  moveQueued(sessionId: string, action: "up" | "down" | "stop"): void;
  lookIntoCpu(prompt: string): void;
}

/** What the usage panel says of a profile it has no figures for. */
const UNUSED_ABOUT = "Figures appear once a session runs on this account, " +
  "or when helm asks its provider: at start, and on Refresh. Neither spends " +
  "any usage.";

/** The forecast line's icon: a warning when a provider runs dry, a spark for spare quota. */
function forecastIcon(level: ForecastLine["level"]): TemplateResult | string {
  if (level === "warn") {
    return html`
      ${icon("warning")}
    `;
  }
  if (level === "spare") {
    return html`
      ${icon("spark")}
    `;
  }
  return "";
}

/** A usage bar's small tag: `5h` as text, the top tier as its spark. */
function tagView(tag: string): TemplateResult | string {
  return tag === TOP_TIER_MARK ? icon("spark") : tag;
}

/** A provider's mark as an icon, or its initial when it has none. */
export function providerMark(provider: string): TemplateResult | string {
  return isIconName(provider) && provider in PROVIDER_MARK
    ? icon(provider)
    : providerGlyph(provider);
}

/**
 * Usage at the foot of the rail, at one of three sizes: one line that says
 * only what is worth a glance; a line per profile with the window that
 * binds it first; or every window with when it resets.
 */
export function limitsView(ctx: LimitsCtx): TemplateResult | typeof nothing {
  const all = profileUsage(
    ctx.description?.providers ?? [],
    ctx.limits,
    undefined,
    ctx.login,
  );
  if (all.length === 0) return nothing;
  // Reserve accounts wait behind one muted line at the foot.
  const { everyday: rows, reserve } = splitReserve(
    all,
    (row) => ctx.isReserve(row.profile),
  );
  const level = ctx.usageLevel;
  const show = (next: UsageLevelShown) => ctx.showUsage(next);
  const forecast = forecastLineOf(ctx);
  const blockedLine = blockedLineOf(ctx);
  const riskLine = riskLineOf(ctx);
  if (level === "compact") return usageCompact(ctx, rows, forecast, show);
  const expanded = level === "detail";
  const fold = usageFold(level);
  const showing = expanded && ctx.showingReserve;
  const reserveLine = reserve.length === 0 ? nothing : html`
    <button
      class="reserve-toggle"
      aria-expanded="${showing}"
      title="Accounts used only with your permission"
      @click="${() => {
        ctx.toggleReserve(!showing);
        if (!expanded) show("detail");
      }}"
    >${reserveToggleLabel(reserve.length, showing)}</button>
  `;
  return html`
    <section
      class="usage open ${expanded ? "expanded" : ""}"
      @keydown="${(event: KeyboardEvent) => {
        if (event.key !== "Escape" || !expanded) return;
        event.stopPropagation();
        collapseUsage(event, show);
      }}"
    >
      <button
        class="usage-head"
        title="${tip(fold.title, "go-usage")}"
        aria-expanded="true"
        @click="${() => show(fold.next)}"
      >
        <span class="usage-title">Usage</span>
        ${foldChevron()}
        ${blockedLine || riskLine || forecast
          ? html`<span class="usage-summary-text">${
            [
              blockedLine
                ? html`
                  <span class="usage-blocked-inline"
                    title="${blockedLine.title}">${icon(
                      "blocked",
                    )} ${blockedLine.text}</span>
                `
                : null,
              riskLine
                ? html`
                  <span class="usage-risk-inline"
                    title="${riskLine.title}">${icon("warning")} ${riskLine
                      .text}</span>
                `
                : null,
              forecast
                ? html`
                  <span
                    class="usage-forecast-inline ${forecast.level}"
                    title="${forecast.title}"
                  >${forecastIcon(forecast.level)}${forecast.text}</span>
                `
                : null,
            ].filter((part) => part !== null).map((part, i) =>
              i === 0 ? part : html`<span class="usage-dot">·</span>${part}`
            )
          }</span>`
          : nothing}
      </button>
      ${expanded && forecast
        ? html`<div class="usage-forecast-detail">${forecast.title}${
          forecast
              .level === "spare"
            ? html`
              <a href="#/dreams">Spend it in Dreams →</a>
            `
            : nothing
        }</div>`
        : nothing}
      ${expanded
        ? html`
          <div class="usage-forecast-detail">
            <a href="#" @click="${(event: Event) => {
              event.preventDefault();
              ctx.openSpend();
            }}">Quota spend (24h) →</a>
          </div>
        `
        : nothing}
      ${rows.map((row) =>
        expanded ? usageDetail(ctx, row) : html`
          <button
            class="usage-line ${row.state === "signed-out"
              ? "signed-out"
              : usageLevel(row.primary)} ${ctx.isPaused(row.profile)
              ? "paused"
              : ""} ${profileBlocked(ctx, row.profile) ? "blocked" : ""}"
            title="${blockedTitle(ctx, row.profile)}${scopeTitle(
              ctx,
              row.profile,
            )}${riskTitle(ctx, row.profile)}${ctx.isPaused(
                row.profile,
              )
              ? "Paused: nothing new goes here unless you ask.\n"
              : ""}${usageTitle(ctx, row)}"
            @click="${() => show("detail")}"
          >
            ${usageName(ctx, row)} ${profileBlocked(
                ctx,
                row.profile,
              )
              ? blockedGlance(ctx, row.profile)
              : profileScopeBlocked(ctx, row.profile)
              ? scopeGlance(ctx, row.profile)
              : profileRisk(ctx, row.profile)
              ? riskGlance(ctx, row.profile)
              : resetGlanceView(
                row.state === "figures" ? row.primary : null,
              )} ${row.state === "signed-out"
              ? html`<span class="usage-signin">Sign in</span>`
              : row.state === "unused"
              ? html`<span class="usage-none">no usage yet</span>`
              : usageBarView(row)}
          </button>
          ${spareOffer(ctx, row.profile)} ${resumeQueueView(ctx, row.profile)}
        `
      )}
      ${reserveLine}
      ${showing
        ? html`
          <div class="reserve-list">${reserve.map((row) =>
            usageDetail(ctx, row)
          )}</div>
        `
        : nothing}
      ${expanded
        ? html`
          <button
            type="button"
            class="plain small usage-collapse"
            title="Back to one line per account (Esc)"
            @click="${(event: Event) => collapseUsage(event, show)}"
          >${foldChevron()} Collapse</button>
        `
        : nothing}
    </section>
  `;
}

/**
 * What the Usage panel's head does at each level, and says it does: open, it
 * collapses a step (the detail to one line per account, those to one line);
 * folded, it expands.
 *
 * Why: the user opened the detail and could not see how to close it. The head
 * read as a label with a tiny glyph, so it says "Collapse" now, beside a
 * chevron that turns, with a second Collapse at the foot of the detail.
 */
export function usageFold(
  level: UsageLevelShown,
): { next: UsageLevelShown; title: string } {
  if (level === "detail") {
    return { next: "rows", title: "Collapse to one line per account" };
  }
  if (level === "rows") {
    return { next: "compact", title: "Collapse to one line" };
  }
  return { next: "rows", title: "Expand" };
}

/** A fold's chevron: right when shut, turned down by CSS when open. */
function foldChevron(): TemplateResult {
  return html`<span class="chevron" aria-hidden="true">${
    icon("chevron")
  }</span>`;
}

/**
 * Collapses the detail to one line per account, and keeps focus on the head,
 * so a keyboard is not dropped at the top of the page.
 */
function collapseUsage(
  event: Event,
  show: (level: UsageLevelShown) => void,
): void {
  const section = (event.currentTarget as HTMLElement | null)?.closest(
    ".usage",
  );
  show("rows");
  requestAnimationFrame(() => {
    const head = section?.querySelector<HTMLElement>(".usage-head");
    head?.focus({ preventScroll: true });
    head?.scrollIntoView({ block: "nearest" });
  });
}

/**
 * The panel folded to one line: the forecast, amber when a provider runs
 * dry; the account nearest its limit; any signed out; and a tiny bar per
 * account. A tap opens the line per profile.
 */
function usageCompact(
  ctx: LimitsCtx,
  rows: readonly ProfileUsage[],
  forecast: ForecastLine | null,
  show: (level: UsageLevelShown) => void,
): TemplateResult {
  const { busiest, signedOut } = usageSummary(rows);
  const parts: TemplateResult[] = [];
  const blockedLine = blockedLineOf(ctx);
  if (blockedLine) {
    parts.push(html`
      <span class="usage-blocked-inline">${icon("blocked")} ${blockedLine
        .text}</span>
    `);
  }
  const riskLine = riskLineOf(ctx);
  if (riskLine) {
    parts.push(html`
      <span class="usage-risk-inline">${icon("warning")} ${riskLine
        .text}</span>
    `);
  }
  if (forecast) {
    parts.push(html`
      <span class="usage-forecast-inline ${forecast.level}"
      >${forecastIcon(forecast.level)}${forecast.text}</span>
    `);
  }
  if (busiest) {
    parts.push(html`
      <span class="usage-busiest ${busiest.level}"
      ><span class="usage-pct">${busiest.percent}%</span> ${ctx.profileName(
        busiest.profile,
      )}</span>
    `);
  }
  if (signedOut > 0) {
    parts.push(
      html`<span class="usage-signin">${signedOut} signed out</span>`,
    );
  }
  const title = [
    blockedLine?.title ?? "",
    riskLine?.title ?? "",
    forecast?.title ?? "",
    "",
    ...rows.map((row) =>
      `${ctx.profileName(row.profile)}: ${
        row.state === "signed-out"
          ? "signed out"
          : row.primary
          ? `${percentOf(row.primary) ?? "—"}%`
          : "no usage yet"
      }`
    ),
  ].join("\n").trim();
  return html`
    <section class="usage compact">
      <button
        class="usage-head usage-summary"
        title="${title ? `${title}\n\n` : ""}Expand"
        aria-expanded="false"
        aria-label="Usage: ${forecast?.text ?? ""}. Show accounts"
        @click="${() => show("rows")}"
      >
        <span class="usage-title">Usage</span>
        ${foldChevron()}
        <span class="usage-summary-text">${parts.map((part, i) =>
          i === 0 ? part : html`<span class="usage-dot">·</span>${part}`
        )}</span>
        <span class="usage-bars" aria-hidden="true">${rows.map((row) => {
          const percent = row.primary
            ? row.primary.status === "allowed"
              ? percentOf(row.primary) ?? 0
              : 100
            : 0;
          const state = row.state === "signed-out"
            ? "signed-out"
            : usageLevel(row.primary);
          return html`
            <span class="usage-bar ${state}"
            ><span style="height:${Math.min(percent, 100)}%"></span></span>
          `;
        })}</span>
      </button>
    </section>
  `;
}

/**
 * Whether, at the pace of the last day, every everyday account of a
 * provider runs dry before a reset. See docs/quota-forecast.md.
 */
function forecastLineOf(ctx: LimitsCtx): ForecastLine | null {
  const forecast = forecastOnly(ctx);
  // A provider running dry outranks spare quota; otherwise spare shows.
  if (forecast?.level === "warn") return forecast;
  const spare = spareLine(
    ctx.limits,
    (profile) => shortProfile(profile),
  );
  if (!spare) return forecast;
  return {
    level: "spare",
    text: spare.text,
    title: forecast ? `${spare.title}\n\n${forecast.title}` : spare.title,
  };
}

/** Each everyday account with a run's worth spare, soonest reset first. */
export function spares(ctx: LimitsCtx): Spare[] {
  const now = Date.now();
  return [...new Set(ctx.limits.map((limit) => limit.profile))]
    .filter((profile) => !ctx.isReserve(profile) && !ctx.isPaused(profile))
    .flatMap((profile) => {
      const spare = spareOf(
        ctx.limits.filter((limit) => limit.profile === profile),
        now,
      );
      return spare ? [spare] : [];
    })
    .sort((a, b) => a.resetsAt - b.resetsAt);
}

/**
 * When the first account of a provider helm may pick lifts its usage
 * limit, ms, if every one is blocked; null when one is free.
 */
export function providerBlocked(
  ctx: LimitsCtx,
  provider: string,
): number | null {
  const profiles = ctx.providerOf(provider)?.profiles ?? [];
  return providerBlockedUntil(
    profiles,
    ctx.limits,
    (profile) => ctx.isReserve(profile) || ctx.isPaused(profile),
    (profile) => ctx.login(profile),
  );
}

/**
 * The Usage head's alarm, ahead of the forecast: each provider whose every
 * account is blocked by its usage limit, and when the first lifts. Null
 * when none is.
 */
function blockedLineOf(ctx: LimitsCtx): { text: string; title: string } | null {
  const blocked = (ctx.description?.providers ?? []).flatMap((each) => {
    const until = providerBlocked(ctx, each.id);
    return until === null ? [] : [{ label: each.label, until }];
  });
  if (blocked.length === 0) return null;
  return {
    text: blocked.map((each) =>
      `${each.label} blocked until ${resetGlance(each.until / 1000)}`
    ).join(" · "),
    title: blocked.map((each) =>
      `Every ${each.label} account is at its usage limit until ` +
      `${resetFull(each.until / 1000)}. helm sends no new work there ` +
      "until then, and resumes sessions the limit stopped."
    ).join("\n"),
  };
}

function forecastOnly(ctx: LimitsCtx): ForecastLine | null {
  return forecastLine(
    forecastCoverage(
      ctx.description?.providers ?? [],
      ctx.limits,
      (profile) =>
        !ctx.isReserve(profile) && ctx.login(profile) !== "signed-out",
      Date.now(),
    ),
    (provider) => ctx.providerOf(provider)?.label ?? provider,
  );
}

function usageName(ctx: LimitsCtx, row: ProfileUsage): TemplateResult {
  const provider = row.provider && ctx.providerOf(row.provider);
  return html`
    <span class="usage-glyph ${row.provider ?? ""} ${providerClass(
      row.provider,
    )}" title="${provider ? provider.label : ""}"
    >${row.provider ? providerMark(row.provider) : "·"}</span>
    <span class="usage-name">${ctx.profileName(
      row.profile,
    )}${ctx.isReserve(
        row.profile,
      )
      ? html`
        <span
          class="usage-reserve"
          title="A reserve account, used only with your permission"
        >reserve</span>
      `
      : nothing}${ctx.isPaused(row.profile)
      ? html`
        <span
          class="usage-paused"
          title="Paused: nothing new goes here unless you ask for it"
        >paused</span>
      `
      : nothing}${resetsMark(ctx, row.profile)}</span>
  `;
}

/** Pauses or resumes an account, in the open usage panel. */
function pauseToggle(ctx: LimitsCtx, profile: string): TemplateResult {
  const paused = ctx.isPaused(profile);
  const busy = ctx.busy.has(`pause:${profile}`);
  return html`
    <button
      type="button"
      class="usage-pause"
      ?disabled="${busy}"
      aria-pressed="${paused}"
      title="${paused
        ? "Paused: no new session or sub-agent is sent to this account " +
          "unless you ask. Resume to let helm and agents use it again."
        : "Active: helm and agents may send new work here. Pause to " +
          "keep new work off it; running sessions go on."}"
      @click="${() => ctx.setPaused(profile, !paused)}"
    >${paused ? "Resume" : "Pause"}</button>
  `;
}

/** When a profile's usage limit lifts, ms, if it is blocked now. */
function profileBlocked(ctx: LimitsCtx, profile: string): number | null {
  return blockedUntil(
    ctx.limits.filter((limit) => limit.profile === profile),
  );
}

/** In the reset's place, in the alert colour: "blocked · lifts 12:02p". */
function blockedGlance(ctx: LimitsCtx, profile: string): TemplateResult {
  const until = profileBlocked(ctx, profile);
  return html`<span class="usage-when blocked">blocked · lifts ${
    until ? resetGlance(until / 1000) : ""
  }</span>`;
}

/** The hover's first lines for a blocked profile; empty if it is not. */
function blockedTitle(ctx: LimitsCtx, profile: string): string {
  const until = profileBlocked(ctx, profile);
  if (until === null) return "";
  const why = blockingWindows(
    ctx.limits.filter((limit) => limit.profile === profile),
  );
  return `Blocked by its usage limit until ${resetFull(until / 1000)}` +
    `${why.length > 0 ? ` (${why.join("; ")})` : ""}. helm sends no new ` +
    "work here until then, and resumes sessions the limit stopped.\n\n";
}

/**
 * When the top-tier model's own window lifts, ms, while it alone refuses:
 * the account still works on other models, so `profileBlocked` is null.
 * Null when the account is blocked outright, or the window allows.
 */
function profileScopeBlocked(ctx: LimitsCtx, profile: string): number | null {
  if (profileBlocked(ctx, profile) !== null) return null;
  return blockedUntil(
    ctx.limits.filter((limit) => limit.profile === profile),
    Date.now(),
    true,
  );
}

/**
 * In the reset's place, in the alert colour: "✦ back 9p". Says when the
 * top-tier model works here again; "back", not "blocked", as the account
 * is not. The week's own reset stays in the hover (docs/design/usage-lift-time.md).
 */
function scopeGlance(ctx: LimitsCtx, profile: string): TemplateResult {
  const until = profileScopeBlocked(ctx, profile);
  return html`<span class="usage-when blocked">${icon("spark")} back ${
    until ? resetGlance(until / 1000) : ""
  }</span>`;
}

/** The hover's first line while the top-tier window alone refuses. */
function scopeTitle(ctx: LimitsCtx, profile: string): string {
  const until = profileScopeBlocked(ctx, profile);
  if (until === null) return "";
  return `${shortWindowLabel(SCOPE_WINDOW)} refusing until ${
    resetFull(until / 1000)
  }; other models work here.\n\n`;
}

/** A 5-hour window of a profile on pace to hit its limit before reset. */
function profileRisk(ctx: LimitsCtx, profile: string) {
  return shortRisk(
    ctx.limits.filter((limit) => limit.profile === profile),
  );
}

/** In the reset's place, in the warning colour: "5h 35% → ~11:40a". */
function riskGlance(ctx: LimitsCtx, profile: string): TemplateResult {
  const risk = profileRisk(ctx, profile);
  return html`<span class="usage-when risk">${
    risk ? shortRiskGlance(risk) : ""
  }</span>`;
}

/** The hover's first lines for a profile at risk; empty if it is not. */
function riskTitle(ctx: LimitsCtx, profile: string): string {
  const risk = profileRisk(ctx, profile);
  return risk ? `${shortRiskTitle(risk)}\n\n` : "";
}

/**
 * The Usage head's warning, after any block: each account helm may pick
 * on pace to hit a 5-hour limit before it resets. Null when none is.
 */
function riskLineOf(ctx: LimitsCtx): { text: string; title: string } | null {
  const profiles = [...new Set(ctx.limits.map((limit) => limit.profile))]
    .filter((profile) =>
      !ctx.isReserve(profile) && ctx.login(profile) !== "signed-out"
    );
  return shortRiskLine(
    ctx.limits,
    profiles,
    (profile) => shortProfile(profile),
  );
}

/** When the window shown resets, tiny and muted; blank when unknown. */
function resetGlanceView(limit: ProfileLimit | null): TemplateResult {
  const resetsAt = limit?.resetsAt ?? null;
  const label = resetRowGlance(resetsAt);
  const soon = resetSoon(resetsAt);
  return html`
    <span
      class="usage-when ${soon ? "soon" : ""}"
      title="${label
        ? `Resets ${resetFull(resetsAt)}${
          soon ? ": what is left of the window goes then." : ""
        }`
        : ""}"
    >${label}</span>
  `;
}

/**
 * Under an account's usage row, when its window resets soon with a run's
 * worth spare: how much would go unused, and **Spend it**, right there
 * (docs/spare-quota.md, the nudge). While a run spends it, when it stops.
 */
function spareOffer(
  ctx: LimitsCtx,
  profile: string,
): TemplateResult | typeof nothing {
  const spare = spares(ctx).find((each) => each.profile === profile);
  const going = (ctx.description?.spareRuns ?? []).find((run) =>
    run.profile === profile && run.endedAt === null
  );
  if (going) {
    return html`
      <div class="usage-spare-offer going">
        <button
          type="button"
          class="bare spare-reveal"
          title="Show the sessions spending it: each is marked with a spark"
          @click="${() => ctx.revealSpare(going)}"
        >${icon("spark")} Spending spare quota · stops ${resetGlance(
          runStops(going) / 1000,
        )}</button>
      </div>
    `;
  }
  if (!spare || spare.resetsAt - Date.now() > RESET_SOON_MS) return nothing;
  return html`
    <div class="usage-spare-offer">
      <span
        title="Would go unused at the reset even if you came in now with your busiest stretch of work."
      >${icon("spark")} ~${Math.round(
        spare.spendable * 100,
      )}% would go unused at ${resetGlance(
        spare.resetsAt / 1000,
      )}</span>
      <button
        type="button"
        title="Start a run on this account: it works down the Dreams list until ${resetGlance(
          spare.cutoff / 1000,
        )}, and stops at ready pull requests"
        ?disabled="${ctx.busy.has(`spend:${profile}`)}"
        @click="${() => ctx.spendSpare(profile)}"
      >Spend it</button>
    </div>
  `;
}

/** A window's bar and percentage; a muted dash while nothing is known. */
function usageMeter(limit: ProfileLimit | null): TemplateResult {
  if (!limit) return html`<span class="usage-none">—</span>`;
  const percent = percentOf(limit);
  const width = limit.status === "allowed" ? percent ?? 0 : 100;
  return html`
    <span class="meter"><span style="width:${width}%"></span></span>
    <span class="usage-pct">${percent !== null
      ? `${percent}%`
      : limit.status === "allowed"
      ? "—"
      : "limit"}</span>
  `;
}

/**
 * A profile's one bar, read the same on every row: the all-models week
 * fills it and gives the percentage. Each other window is a tick on the
 * same scale (5-hour hanging from the top, the week standing below, the
 * top-tier model's a tall violet one); one at 80% or more turns its tick
 * amber or red and puts its small tag (`5h`, or the top tier's spark) after the percentage.
 */
function usageBarView(row: ProfileUsage): TemplateResult {
  const bar = usageBar(row.limits);
  if (!bar) return usageMeter(row.primary);
  const percent = bar.primary.status === "allowed"
    ? percentOf(bar.primary)
    : 100;
  // A provider with no weekly figure says which window it shows instead;
  // a secondary window near its limit takes the slot, in its level's colour.
  const own = bar.kind === "week" ? "" : KIND_TAG[bar.kind];
  return html`
    <span class="usage-bar-row">
      <span class="meter"><span style="width:${bar.fill}%"></span></span>
      ${bar.ticks.map((tick) =>
        html`
          <span
            class="usage-tick ${tick.kind} ${tick.level}"
            style="left:${tick.at}%"
          ></span>
        `
      )}
    </span>
    <span class="usage-pct">${percent === null ? "—" : `${percent}%`}<span
        class="usage-tag ${bar.flag
          ? `${bar.flag.kind} ${bar.flag.level}`
          : ""}"
        title="${bar.flag ? shortWindowLabel(bar.flag.window) : ""}"
      >${tagView(bar.flag?.tag ?? own)}</span></span>
  `;
}

/** Who the profile is, and each window with when it resets. */
function usageTitle(ctx: LimitsCtx, row: ProfileUsage): string {
  if (row.state === "signed-out") {
    const email = signInEmail(row.profile, ctx.description);
    return `${row.profile} is not signed in${
      email ? ` (it was ${email})` : ""
    }. Open to see how to sign in.`;
  }
  return [
    ctx.accountTitle(row.profile),
    "",
    ...row.limits.map((limit) =>
      `${limit === row.primary ? "▸ " : "   "}${windowTitle(limit)}`
    ),
    row.state === "unused" ? `No usage seen yet. ${UNUSED_ABOUT}` : "",
  ].join("\n").trim();
}

function windowTitle(limit: ProfileLimit): string {
  const percent = percentOf(limit);
  const reset = resetTime(limit.resetsAt);
  return [
    `${WINDOW_LABEL[limit.window]} ${
      percent === null ? limit.status : `${percent}%`
    }`,
    limit.status === "allowed" ? "" : ` (${limit.status})`,
    reset ? ` · resets ${reset}` : "",
  ].join("");
}

function checkButton(
  ctx: LimitsCtx,
  profile: string,
  label: string,
): TemplateResult {
  const busy = ctx.busy.has(`check:${profile}`);
  return html`
    <button
      type="button"
      class="usage-check"
      ?disabled="${busy}"
      @click="${() => ctx.checkProfile(profile)}"
    >${busy ? "Checking…" : label}</button>
  `;
}

/** What to do about a profile that is not signed in. */
function signInView(ctx: LimitsCtx, row: ProfileUsage): TemplateResult {
  const command = row.provider && loginCommand(row.provider, row.profile);
  const email = signInEmail(row.profile, ctx.description);
  return html`
    <div class="usage-login">
      <p>Not signed in. ${email
        ? html`
          Sign in as <strong class="usage-email">${email}</strong>.
        `
        : nothing}${command
        ? "Run this in a terminal and sign in, then check again:"
        : "Sign in with its provider's CLI, then check again."}</p>
      ${command ? copyable(html`<pre>${command}</pre>`) : nothing}
      ${checkButton(ctx, row.profile, "Check again")}
    </div>
  `;
}

/** A profile signed in, or not known to be signed out, with no figures. */
function unusedView(ctx: LimitsCtx, row: ProfileUsage): TemplateResult {
  return html`
    <div class="usage-window usage-unused">
      <span class="usage-none">No usage seen yet</span>
      <helm-info
        .label="${"About usage figures"}"
        .content="${UNUSED_ABOUT}"
      ></helm-info>
      ${checkButton(ctx, row.profile, "Refresh")}
    </div>
  `;
}

function usageDetail(ctx: LimitsCtx, row: ProfileUsage): TemplateResult {
  const account = row.state === "signed-out"
    ? "signed out"
    : ctx.accountLabel(row.profile);
  return html`
    <div class="usage-profile ${row.state}">
      <div class="usage-line" title="${ctx.accountTitle(row.profile)}">
        ${usageName(ctx, row)}
        <span class="usage-account">${account ?? ""}</span>
        ${pauseToggle(ctx, row.profile)}
      </div>
      ${profileBlocked(ctx, row.profile)
        ? html`<div class="usage-blocked" title="${
          blockedTitle(ctx, row.profile)
        }">${blockedGlance(ctx, row.profile)}</div>`
        : profileRisk(ctx, row.profile)
        ? html`<div class="usage-risk" title="${riskTitle(ctx, row.profile)}">${
          riskGlance(ctx, row.profile)
        }</div>`
        : nothing}
      ${row.state === "signed-out"
        ? signInView(ctx, row)
        : row.state === "unused"
        ? unusedView(ctx, row)
        : row.limits.map((limit) =>
          html`
            <div
              class="usage-window ${usageLevel(limit)}"
              title="${windowTitle(limit)}\\nAs of ${new Date(
                limit.updatedAt,
              ).toLocaleString()}"
            >
              <span class="usage-label">${shortWindowLabel(
                limit.window,
              )}</span>
              ${usageMeter(limit)}
              <span class="usage-reset">${resetTime(limit.resetsAt)}</span>
            </div>
          `
        )}
      ${resetsView(ctx, row)} ${resumeQueueView(ctx, row.profile)}
    </div>
  `;
}

/** The mark on an account's row while it holds usage-limit resets. */
function resetsMark(
  ctx: LimitsCtx,
  profile: string,
): TemplateResult | typeof nothing {
  const badge = resetsBadge(ctx.resets(profile));
  if (!badge) return nothing;
  return html`
    <span class="usage-resets ${badge.soon ? "soon" : ""}" title="${badge
      .title}">${badge.text}</span>
  `;
}

/**
 * An account's usage-limit resets, under its windows: each on offer, and
 * the way to use one. Where helm can spend it (Codex), a button and a
 * confirm step that says what it would save; elsewhere the provider's own
 * command to run. Then the newest spend (docs/limit-resets.md).
 */
function resetsView(
  ctx: LimitsCtx,
  row: ProfileUsage,
): TemplateResult | typeof nothing {
  const resets = ctx.resets(row.profile);
  if (!resets) return nothing;
  const { profile } = row;
  const asked = ctx.confirmingReset?.profile === profile
    ? ctx.confirmingReset
    : null;
  const busy = ctx.busy.has(`reset:${profile}`);
  const how = row.provider ? resetCommand(row.provider, profile) : null;
  const limits = ctx.limits.filter((limit) => limit.profile === profile);
  return html`
    <div class="usage-reset-offers">
      ${resets.available > 0
        ? html`
          <div class="usage-reset-head">
            ${resets.available === 1
              ? "1 limit reset"
              : `${resets.available} limit resets`} to use
          </div>
        `
        : nothing}
      ${resets.offers.map((offer) => {
        const confirming = asked !== null && asked.offerId === offer.id;
        return html`
          <div class="usage-reset-offer" title="${offer.description ?? ""}">
            <span class="usage-reset-what">${resetOfferLine(offer)}</span>
            ${resets.spendable && !offer.pending && !offer.blocked &&
                !confirming
              ? html`
                <button
                  type="button"
                  class="usage-check"
                  ?disabled="${busy}"
                  @click="${() => ctx.askReset({ profile, offerId: offer.id })}"
                >Use reset…</button>
              `
              : nothing}
          </div>
          ${confirming
            ? html`
              <div class="usage-reset-confirm" role="group"
                aria-label="Use ${offer.label}?">
                ${offer.description
                  ? html`<p>${offer.description}</p>`
                  : nothing}
                <ul>
                  ${resetConfirmLines(offer, resets, limits).map((line) =>
                    html`<li>${line}</li>`
                  )}
                </ul>
                <div class="usage-reset-actions">
                  <button
                    type="button"
                    class="usage-check"
                    ?disabled="${busy}"
                    @click="${() => ctx.askReset(null)}"
                  >Keep it</button>
                  <button
                    type="button"
                    class="usage-check danger"
                    ?disabled="${busy}"
                    @click="${() => ctx.useReset()}"
                  >${busy ? "Using…" : `Use ${offer.label}`}</button>
                </div>
              </div>
            `
            : nothing}
        `;
      })}
      ${resets.available > 0 && !resets.spendable && how
        ? html`
          <div class="usage-login">
            <p>helm cannot use these itself. Run this in a terminal, ${how
              .then}; then Resume all now, if sessions are paused here:</p>
            ${copyable(html`<pre>${how.command}</pre>`)}
          </div>
        `
        : nothing}
      ${resets.raw && resets.available > 0
        ? html`
          <details class="usage-reset-raw">
            <summary>What the provider reported</summary>
            <pre>${resets.raw}</pre>
          </details>
        `
        : nothing}
      ${resets.last
        ? html`<div class="usage-reset-last">${
          resetSpendLine(resets.last)
        }</div>`
        : nothing}
    </div>
  `;
}

/**
 * An account's sessions a usage limit paused, under its usage: one line,
 * "Resuming at 12:03p · 5 sessions", that opens to the list in the order
 * they resume, each with Move up, Move down and Don't resume
 * (docs/limit-stop.md).
 */
function resumeQueueView(
  ctx: LimitsCtx,
  profile: string,
): TemplateResult | typeof nothing {
  const queue = resumeQueue(ctx.sessions.values(), profile);
  if (!queue) return nothing;
  const open = ctx.openQueues.has(profile);
  const act = (id: string, action: "up" | "down" | "stop") =>
    ctx.moveQueued(id, action);
  return html`
    <div class="resume-queue ${queue.held ? "held" : ""}">
      <button
        type="button"
        class="resume-queue-head"
        aria-expanded="${open}"
        title="${queue.held
          ? "Held: the account is at its limit again, or on pace to be. "
          : ""}Paused sessions resume a few at a time once the limit lifts, in this order${queue
            .ranked
          ? ", which an agent proposed from what each is doing"
          : ""}. Open to reorder or skip."}"
        @click="${() => ctx.toggleQueue(profile)}"
      >
        ${foldChevron()} ${queue.head}${queue.held
          ? " · held"
          : ""}${queue.ranked ? " · ranked by agent" : ""}${resetsBadge(
            ctx.resets(profile),
          )
          ? html`
            <span
              class="usage-resets"
              title="This account holds a limit reset, which could resume these now. Open to see."
            >· ↺ reset</span>
          `
          : nothing}
      </button>
      ${open ? resumeQueueActions(ctx, profile) : nothing}
      ${open
        ? html`
          <ol class="resume-queue-list">
            ${queue.rows.map((row, index) =>
              html`
                <li>
                  <div class="resume-queue-what">
                    <a class="resume-queue-title" href="#/s/${row.id}"
                      title="${row.title}">${row.title}</a>
                    ${row.reason
                      ? html`
                        <span class="resume-queue-reason"
                          title="${row.reason}">${row.reason}</span>
                      `
                      : nothing}
                  </div>
                  <button
                    type="button"
                    class="resume-queue-move"
                    title="Move up"
                    aria-label="Move ${row.title} up"
                    ?disabled="${index === 0 ||
                      ctx.busy.has(`wait:${row.id}`)}"
                    @click="${() => act(row.id, "up")}"
                  >${icon("up")}</button>
                  <button
                    type="button"
                    class="resume-queue-move"
                    title="Move down"
                    aria-label="Move ${row.title} down"
                    ?disabled="${index === queue.rows.length - 1 ||
                      ctx.busy.has(`wait:${row.id}`)}"
                    @click="${() => act(row.id, "down")}"
                  >${icon("down")}</button>
                  <button
                    type="button"
                    class="resume-queue-skip"
                    title="Don't resume: it stays stopped until you speak to it"
                    aria-label="Don't resume ${row.title}"
                    ?disabled="${ctx.busy.has(`wait:${row.id}`)}"
                    @click="${() => act(row.id, "stop")}"
                  >${icon("x")}</button>
                </li>
              `
            )}
          </ol>
        `
        : nothing}
    </div>
  `;
}

/** A wait this long for the limit to lift is worth a reset. */
const RESET_WORTH_MS = 6 * 3_600_000;

/**
 * Above an open resume queue: Resume all now, for after a reset used in
 * the provider's own CLI; and, where helm can spend one and the limit is
 * hours from lifting, the way to the reset's confirm step.
 */
function resumeQueueActions(ctx: LimitsCtx, profile: string): TemplateResult {
  const resets = ctx.resets(profile);
  const offer = resets?.spendable
    ? resets.offers.find((each) => !each.pending && !each.blocked)
    : undefined;
  const until = blockedUntil(
    ctx.limits.filter((limit) => limit.profile === profile),
  );
  const worth = until !== null && until - Date.now() > RESET_WORTH_MS;
  const busy = ctx.busy.has(`resume-all:${profile}`);
  return html`
    <div class="resume-queue-actions">
      <button
        type="button"
        class="usage-check"
        title="For after you used a limit reset in the provider's own CLI: helm reads the account's usage again, and these sessions resume a few at a time. If the limit has not lifted, they pause again."
        ?disabled="${busy}"
        @click="${() => ctx.resumeAll(profile)}"
      >${busy ? "Resuming…" : "Resume all now"}</button>
      ${offer && worth
        ? html`
          <button
            type="button"
            class="usage-check"
            title="This account holds a limit reset. See what it would save before using it."
            @click="${() => {
              ctx.showUsage("detail");
              ctx.askReset({ profile, offerId: offer.id });
            }}"
          >Use a reset…</button>
        `
        : nothing}
    </div>
  `;
}

/** How full the session's context window is, for the details rail. */
export function contextSection(session: SessionRecord): TemplateResult {
  const gauge = contextGauge(session.context);
  const left = contextRemaining(session.context);
  return html`
    <section>
      <h3>Context</h3>
      ${gauge
        ? html`
          <div class="context-gauge wide ${gauge.level}" title="${gauge
            .title}">
            ${gauge.percent === null ? nothing : html`
              <span class="meter" role="meter" aria-label="Context used"
                aria-valuenow="${gauge.percent}" aria-valuemin="0"
                aria-valuemax="100"><span style="width:${gauge
                  .percent}%"></span></span>
            `}
            <span>${gauge.label}</span>
          </div>
          <p class="muted">${left ?? gauge.title}</p>
        `
        : html`<p class="muted">Known after the agent's first call.</p>`}
    </section>
  `;
}

/** A heavy session's chip: what it runs and how much CPU. */
/** "held for quiet: xcodebuild" on a row whose build the demo holds. */
export function quietChip(
  quiet: QuietStatus,
  sessionId: string,
): TemplateResult | typeof nothing {
  const what = heldFor(quiet, sessionId);
  if (what === null) return nothing;
  return html`
    <span class="cpu-hot quiet-held"
      title="Suspended until the demo ends, or until you write to this session"
    >${icon("pause")} held for quiet: ${what}</span>
  `;
}

export function loadChip(load: SessionLoad): TemplateResult {
  return html`<span class="cpu-hot" title="${chipTitle(load)}"><span
      aria-hidden="true"
    >${icon("cpu")}</span> ${chipText(load)}</span>`;
}

/**
 * A small chip for each remote machine, always there: for each metric
 * its command reports (CPU, memory pressure, disk latency), a sparkline of
 * the last half hour coloured by severity, and the latest value. Clicking one opens the
 * new-session form with a prompt to look into it.
 */
export function remoteCpuView(ctx: LimitsCtx): TemplateResult | typeof nothing {
  if (ctx.remoteCpu.length === 0) return nothing;
  const now = Date.now();
  return html`
    <section class="remote-cpu">
      ${ctx.remoteCpu.map((status) => {
        const chip = remoteCpuChip(status, now);
        return html`
          <button class="remote-cpu-chip ${chip.tone}" title="${chip.title}"
            @click="${() => ctx.lookIntoCpu(chip.prompt)}"
          >
            <span class="name">${chip.name}</span>
            ${chip.word !== null
              ? html`<span class="metric off"><span class="value"
                  >${chip.word}</span></span>`
              : chip.metrics.map((metric) =>
                html`
                  <span class="metric ${metric.level}">
                    ${chip.metrics.length > 1
                      ? html`<span class="label">${metric.label}</span>`
                      : nothing}
                    <svg viewBox="0 0 ${chip.width} ${chip.height}"
                      width="${chip.width}" height="${chip.height}"
                      aria-hidden="true"
                    >
                      <rect width="${chip.width}" height="${chip
                        .height}" rx="2" />
                      ${metric.runs.map((run) =>
                        svg`
                          <path class="area ${run.level}" d="${run.area}" />
                          <path class="line ${run.level}" d="${run.line}" />
                        `
                      )}
                    </svg>
                    <span class="value">${metric.value}</span>
                  </span>
                `
              )}
          </button>
        `;
      })}
    </section>
  `;
}

/**
 * The machine's line over Usage, only while something is heavy: what helm
 * and the agents use, and, opened, the sessions by CPU.
 */
/** The line that says helm keeps the Mac awake, only while it does. */
export function keepAwakeView(ctx: LimitsCtx): TemplateResult | typeof nothing {
  const keepAwake = ctx.keepAwake;
  if (!keepAwake?.holding) return nothing;
  return html`
    <div class="awake-line" title="${awakeTitle(keepAwake)}">
      ${icon("sun")}<span>${keepAwake.short ?? keepAwake.line}</span>
    </div>
  `;
}

/** The full detail behind the terse line: reason, power, charge, lock. */
export function awakeTitle(keepAwake: KeepAwakeStatus): string {
  const lock = keepAwake.locked === true
    ? " The screen is locked."
    : keepAwake.locked === false
    ? " The screen is unlocked."
    : "";
  return `${keepAwake.line}.${lock}\nhelm keeps this Mac from sleeping while agents work on good power. Turn it off from the ⋯ menu, Keep Mac awake.`;
}

export function cpuLineView(ctx: LimitsCtx): TemplateResult | typeof nothing {
  const line = machineLine(ctx.load);
  if (!line) return nothing;
  return html`
    <section class="cpu-line">
      <button
        class="cpu-head"
        title="What helm and its sessions use of this Mac's CPU, as a share of one core. Open Running to see and stop it."
        @click="${() => ctx.openRunning()}"
      >
        <span>${line}</span>
        ${foldChevron()}
      </button>
    </section>
  `;
}

/** How full the session's context window is, for its header. */
export function contextView(
  session: SessionRecord,
): TemplateResult | typeof nothing {
  const gauge = contextGauge(session.context);
  if (!gauge) return nothing;
  return html`
    <span class="context-gauge ${gauge.level}" title="${gauge.title}">
      ${gauge.percent === null ? nothing : html`
        <span class="meter" role="meter" aria-label="Context used"
          aria-valuenow="${gauge.percent}" aria-valuemin="0"
          aria-valuemax="100"><span style="width:${gauge
            .percent}%"></span></span>
      `}
      <span>${gauge.label}</span>
    </span>
  `;
}
