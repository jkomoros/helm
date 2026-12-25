/**
 * The shared account & quota pool: owns provider profiles, login/model probes,
 * usage limits with forecast pace and spare share, paused/reserve policy, and
 * placement (`chooseProfile`).
 *
 * Extracted from `AgentHost` so all workspaces on a machine share one
 * authoritative view of account status, quota, and placement without widening
 * `AgentDriver`.
 */

import { expandHome } from "../config.ts";
import { offeredModel } from "../shared/offered-model.ts";
import { DEFAULT_TOP_TIER, isTopTier } from "../shared/top-tier.ts";
import { blockedUntil, chooseProfile, shortRisk } from "../shared/usage.ts";
import { codexWindows } from "./codex-driver.ts";
import type { AgentDriver } from "./driver.ts";
import {
  FORECAST_WINDOW,
  isShortWindow,
  shortRate,
  usageRate,
} from "./forecast.ts";
import { isRecord } from "./json-rpc.ts";
import { PROVIDERS } from "./providers.ts";
import { SPARE_WINDOWS, type SpareWindow, spendableForPeers } from "./spare.ts";
import type { Store } from "./store.ts";
import type {
  HostNotification,
  LimitSample,
  ModelDescription,
  ProfileAccount,
  ProfileLimit,
  ProfileResets,
  ProviderId,
  ReportedResets,
  WorkspacePolicy,
} from "./types.ts";
import { claudeScopeLimit, SCOPE_WINDOW } from "./usage-scope.ts";

export interface AccountPoolConfig {
  profiles?: string[];
  defaultProfile?: string;
  codexProfiles?: string[];
  defaultCodexProfile?: string;
  reserveProfiles?: string[];
  topTierModels?: string[] | null;
  workspaces?: Record<string, WorkspacePolicy>;
}

export interface AccountPoolPort {
  store: Store;
  providers(): ProviderId[];
  hasDriver(provider: ProviderId): boolean;
  driverFor(provider: ProviderId): AgentDriver;
  now(): number;
  notify(notification: HostNotification): void;
  isStopped(): boolean;
  spendsCredits(profile: string): boolean;
  /**
   * Accounts a team is currently pacing itself on: placed on last, unless
   * one still has spare quota beyond what the team spends (`spareRoom`).
   */
  targetedProfiles(): Set<string>;
  /** Active (`working`) session counts per profile across all workspaces. */
  activeByProfile?(): Record<string, number>;
}

export type ProfilePlacementResult =
  | { ok: true; profile: string }
  | { ok: false; code: "workspace-headroom"; message: string };

export class AccountPool {
  #port: AccountPoolPort;
  #config: AccountPoolConfig;
  #models = new Map<string, ModelDescription[]>();
  #accounts = new Map<string, ProfileAccount>();
  #signedOut = new Set<string>();
  #resets = new Map<string, ProfileResets>();

  constructor(port: AccountPoolPort, config: AccountPoolConfig) {
    this.#port = port;
    this.#config = config;
  }

  /** What the config says of a provider's profiles. */
  #logins(
    provider: ProviderId,
  ): { profiles?: string[]; defaultProfile?: string } {
    switch (provider) {
      case "claude":
        return this.#config;
      case "codex":
        return {
          profiles: this.#config.codexProfiles,
          defaultProfile: this.#config.defaultCodexProfile,
        };
      case "antigravity":
        // `agy` keeps one login.
        return {};
    }
  }

  profiles(provider: ProviderId): string[] {
    return this.#logins(provider).profiles ?? [PROVIDERS[provider].configDir];
  }

  /** The provider a profile belongs to; undefined for one helm does not use. */
  providerOf(profile: string): ProviderId | undefined {
    return this.#port.providers().find((provider) =>
      this.profiles(provider).includes(profile)
    );
  }

  /**
   * The default profile is the provider's own default directory, which it
   * finds without being told; naming it changes how it stores state.
   */
  configDir(provider: ProviderId, profile: string): string | undefined {
    return profile === PROVIDERS[provider].configDir
      ? undefined
      : expandHome(profile);
  }

  isReserve(profile: string): boolean {
    return this.#config.reserveProfiles?.includes(profile) ?? false;
  }

  pausedOf(provider: ProviderId): string[] {
    const paused = this.#port.store.pausedProfiles();
    return this.profiles(provider).filter((profile) => paused.has(profile));
  }

  /** Whether the user paused a profile: nothing new goes there unasked. */
  isPaused(profile: string): boolean {
    return this.#port.store.pausedProfiles().has(profile);
  }

  /** Neither reserve nor paused: one helm may pick without asking. */
  everyday(profile: string): boolean {
    return !this.isReserve(profile) && !this.isPaused(profile);
  }

  /** Persists a pause/resume change and notifies subscribers. */
  setPaused(profile: string, paused: boolean, issuedBy: string): void {
    this.#port.store.setProfilePaused(profile, paused, issuedBy);
    this.#port.notify({
      type: "paused",
      profiles: [...this.#port.store.pausedProfiles()],
    });
  }

  /**
   * The profile a session runs on when none is named, and the one helm's own
   * calls run on: never a reserve profile while there is another, nor a
   * paused one while there is an active one.
   */
  defaultProfile(provider: ProviderId): string {
    const profiles = this.profiles(provider);
    const named = this.#logins(provider).defaultProfile ?? profiles[0];
    if (this.everyday(named)) return named;
    return profiles.find((profile) => this.everyday(profile)) ??
      (this.isReserve(named)
        ? profiles.find((profile) => !this.isReserve(profile))
        : undefined) ??
      named;
  }

  workspacePolicy(workspace: string): WorkspacePolicy | undefined {
    return this.#config.workspaces?.[workspace];
  }

  /**
   * Placement for starting work in `workspace`: applies `activeByProfile`
   * burst spreading and any per-workspace `reserveHeadroom` floor. Returns a
   * structured refusal when every available account is below the workspace's
   * headroom floor.
   */
  pickStartProfile(
    provider: ProviderId,
    options: { model?: string | null; workspace?: string } = {},
  ): ProfilePlacementResult {
    const targeted = this.#port.targetedProfiles();
    const all = this.profiles(provider);
    const others = all.filter((profile) =>
      !targeted.has(profile) && this.everyday(profile) &&
      !this.#signedOut.has(profile) && this.blockedUntil(profile) === null
    );
    const usable = targeted.size > 0 && others.length > 0 ? others : all;
    // A model named goes to an account that offers it, where one does: a
    // profile whose models are not yet known may. Where none does, the pick
    // stands, and starting refuses with what is offered.
    // Spreading away from targeted accounts gives way to that.
    const model = options.model;
    const offers = (profile: string) => {
      if (!model) return true;
      const models = this.#models.get(profile);
      return !models || offeredModel(models, model) !== undefined;
    };
    const offering = [usable, others, all].map((each) => each.filter(offers))
      .find((each) => each.length > 0);
    const candidates = offering ?? usable;
    const limits = this.limits();
    // Quota about to go unused is spent first, on a targeted account too:
    // a spare run's own members count among those working there
    // (`spareRoom`), so a start goes there only while its spare can carry
    // more than they already spend.
    const offeringAll = all.filter(offers);
    const activeByProfile = this.#port.activeByProfile?.();
    const minHeadroom = options.workspace
      ? this.workspacePolicy(options.workspace)?.reserveHeadroom
      : undefined;
    const choiceOptions = {
      preferred: this.defaultProfile(provider),
      now: this.#port.now(),
      topTier: this.runsTopTier(provider, options.model),
      login: (profile: string) =>
        this.#signedOut.has(profile)
          ? "signed-out" as const
          : this.#accounts.has(profile)
          ? "signed-in" as const
          : "unknown" as const,
      ...(activeByProfile ? { activeByProfile } : {}),
    };
    const floor = minHeadroom !== undefined ? { minHeadroom } : {};
    const spare = chooseProfile(
      offeringAll.length > 0 ? offeringAll : all,
      limits,
      (profile) => !this.everyday(profile),
      { ...choiceOptions, ...floor },
    );
    if (spare?.reason === "spare") return { ok: true, profile: spare.profile };
    const picked = chooseProfile(
      candidates,
      limits,
      (profile) => !this.everyday(profile),
      { ...choiceOptions, ...floor },
    );
    if (picked) return { ok: true, profile: picked.profile };
    if (minHeadroom !== undefined) {
      // Distinguish "every account fell below reserveHeadroom" from "no
      // usable accounts at all" so normal blocked-account handling stays intact.
      const withoutFloor = chooseProfile(
        candidates,
        limits,
        (profile) => !this.everyday(profile),
        choiceOptions,
      );
      if (withoutFloor) {
        const pct = Math.round(minHeadroom * 100);
        return {
          ok: false,
          code: "workspace-headroom",
          message: `Workspace "${options.workspace}" requires at least ` +
            `${pct}% projected headroom, and every ${
              PROVIDERS[provider].label
            } account is below that floor.`,
        };
      }
    }
    return { ok: true, profile: this.defaultProfile(provider) };
  }

  /**
   * Whether an explicitly named `profile` meets `workspace`'s configured
   * `reserveHeadroom` floor (if any). Returns a refusal message, or null.
   */
  workspaceHeadroomRefusal(
    provider: ProviderId,
    profile: string,
    workspace: string,
    model?: string | null,
  ): string | null {
    const minHeadroom = this.workspacePolicy(workspace)?.reserveHeadroom;
    if (minHeadroom === undefined) return null;
    if (!this.everyday(profile)) return null;
    const ok = chooseProfile(
      [profile],
      this.limits(),
      () => false,
      {
        now: this.#port.now(),
        topTier: this.runsTopTier(provider, model),
        login: () =>
          this.#signedOut.has(profile)
            ? "signed-out"
            : this.#accounts.has(profile)
            ? "signed-in"
            : "unknown",
        minHeadroom,
      },
    );
    if (ok) return null;
    // If the profile isn't blocked/signed-out, it failed specifically due to headroom.
    if (
      !this.#signedOut.has(profile) && this.blockedUntil(profile) === null
    ) {
      const pct = Math.round(minHeadroom * 100);
      return `Workspace "${workspace}" requires at least ${pct}% projected ` +
        `headroom, and ${profile} is below that floor.`;
    }
    return null;
  }

  /**
   * The profile a new session starts on when none is named: of the
   * provider's everyday profiles signed in, the one least likely to run out
   * before its week ends, by the limits it last reported and their pace
   * (`chooseProfile`, the same rule the page's form follows). `model` is
   * the one the session will run, when known; left out, its default.
   */
  startProfile(provider: ProviderId, model?: string | null): string {
    const picked = this.pickStartProfile(provider, { model });
    return picked.ok ? picked.profile : this.defaultProfile(provider);
  }

  /**
   * Whether a new session of the provider on `model` (left out, the
   * provider's default, as its profiles list it) runs a top-tier model, so
   * that model's own weekly limit decides its account too.
   */
  runsTopTier(provider: ProviderId, model?: string | null): boolean {
    const models = this.profiles(provider).flatMap((profile) =>
      this.#models.get(profile) ?? []
    );
    const id = model || models.find((each) => each.default)?.id;
    return isTopTier(
      id,
      models,
      this.#config.topTierModels ?? DEFAULT_TOP_TIER,
    );
  }

  /** When a profile's usage limit lifts, ms; null if it is not blocked. */
  blockedUntil(profile: string): number | null {
    return blockedUntil(
      this.#port.store.limits().filter((limit) => limit.profile === profile),
      this.#port.now(),
    );
  }

  /**
   * The newest limits: each weekly and 5-hour one with its pace, for the
   * forecast and the short-window warning, and each 5-hour and weekly window
   * of an everyday account with what may be spent of it before its reset
   * (docs/spare-quota.md).
   */
  limits(): ProfileLimit[] {
    const now = this.#port.now();
    const { store } = this.#port;
    const history = new Map<SpareWindow, LimitSample[]>(
      SPARE_WINDOWS.map((window) => [
        window,
        store.limitSamples(now - 8 * 24 * 3_600_000, window),
      ]),
    );
    const stored = store.limits();
    const recent = new Map<string, LimitSample[]>(
      [...new Set(stored.map((limit) => limit.window))]
        .filter(isShortWindow)
        .map((window) => [
          window,
          history.get(window as SpareWindow) ??
            store.limitSamples(now - 6 * 3_600_000, window),
        ]),
    );
    const paced = stored.map((limit) =>
      isShortWindow(limit.window)
        ? {
          ...limit,
          rate: shortRate(
            recent.get(limit.window)!.filter((sample) =>
              sample.profile === limit.profile
            ),
            limit,
            now,
          ),
        }
        : limit.window !== FORECAST_WINDOW
        ? limit
        : {
          ...limit,
          rate: usageRate(
            history.get(FORECAST_WINDOW)!.filter((sample) =>
              sample.profile === limit.profile
            ),
            limit,
            now,
          ),
        }
    );
    const spendable = new Map<string, Map<SpareWindow, number | null>>();
    const providers = new Set(
      paced.map((limit) => this.providerOf(limit.profile)),
    );
    for (const provider of providers) {
      if (!provider) continue;
      const peers = new Set(
        this.profiles(provider).filter((each) => this.everyday(each)),
      );
      const pace = paced.reduce(
        (sum, limit) =>
          peers.has(limit.profile) && limit.window === FORECAST_WINDOW
            ? sum + (limit.rate ?? 0)
            : sum,
        0,
      );
      const shares = spendableForPeers(
        paced.filter((limit) => peers.has(limit.profile)),
        (window) =>
          history.get(window)!.filter((sample) => peers.has(sample.profile)),
        now,
        pace,
      );
      for (const [profile, windows] of shares) spendable.set(profile, windows);
    }
    return paced.map((limit) => {
      const amount = spendable.get(limit.profile)?.get(
        limit.window as SpareWindow,
      );
      return amount === undefined ? limit : { ...limit, spendable: amount };
    });
  }

  /**
   * The account internal agent calls (ranker, router) run on: an everyday
   * Claude one, signed in, not blocked, not on pace to hit its 5-hour limit,
   * not spending usage credits. Null when there is none.
   */
  rankerProfile(): string | null {
    if (!this.#port.hasDriver("claude")) return null;
    const now = this.#port.now();
    const limits = this.limits();
    const fits = (profile: string) => {
      const own = limits.filter((limit) => limit.profile === profile);
      return this.everyday(profile) && !this.#signedOut.has(profile) &&
        !this.#port.spendsCredits(profile) && blockedUntil(own, now) === null &&
        !shortRisk(own, now);
    };
    return [this.defaultProfile("claude"), ...this.profiles("claude")]
      .find(fits) ?? null;
  }

  models(profile: string): ModelDescription[] | undefined {
    return this.#models.get(profile);
  }

  hasModels(profile: string): boolean {
    return this.#models.has(profile);
  }

  allModels(): Record<string, ModelDescription[]> {
    return Object.fromEntries(this.#models);
  }

  accounts(): Record<string, ProfileAccount> {
    return Object.fromEntries(this.#accounts);
  }

  account(profile: string): ProfileAccount | undefined {
    return this.#accounts.get(profile);
  }

  /** Each profile's usage-limit resets, or its newest spend of one. */
  resets(): Record<string, ProfileResets> {
    return Object.fromEntries(this.#resets);
  }

  resetsOf(profile: string): ProfileResets | null {
    return this.#resets.get(profile) ?? null;
  }

  /**
   * Keeps what a profile's provider just said of its resets, with helm's
   * newest spend there; tells the page when either changed. With none of
   * either, the profile has no entry.
   */
  setResets(
    provider: ProviderId,
    profile: string,
    reported: ReportedResets | null,
  ): void {
    const last = this.#port.store.lastResetSpend(profile);
    const next: ProfileResets | null =
      (reported && reported.available > 0) || last
        ? {
          available: reported?.available ?? 0,
          offers: reported?.offers ?? [],
          ...(reported?.raw === undefined ? {} : { raw: reported.raw }),
          spendable: this.#port.driverFor(provider).spendReset !== undefined,
          ...(last ? { last } : {}),
        }
        : null;
    const before = this.#resets.get(profile) ?? null;
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    if (next) this.#resets.set(profile, next);
    else this.#resets.delete(profile);
    this.#port.notify({ type: "resets", profile, resets: next });
  }

  signedOut(): string[] {
    return [...this.#signedOut];
  }

  isSignedOut(profile: string): boolean {
    return this.#signedOut.has(profile);
  }

  /**
   * Records whether a profile is signed in, as its provider just showed:
   * by a check of it, by limits reported for it, or by refusing a session
   * on it for its login.
   */
  setSignedIn(profile: string, signedIn: boolean): void {
    if (signedIn !== this.#signedOut.has(profile)) return;
    if (signedIn) this.#signedOut.delete(profile);
    else {
      this.#signedOut.add(profile);
      // What a signed-out profile held is no longer known.
      if (this.#resets.delete(profile)) {
        this.#port.notify({ type: "resets", profile, resets: null });
      }
    }
    this.#port.notify({ type: "login", profile, signedIn });
  }

  /**
   * Asks a profile's provider which models it offers and which account it is
   * signed in to: when helm starts, and again with each new provider process,
   * which may be a newer binary or a new login.
   */
  async refreshModels(provider: ProviderId, profile: string): Promise<void> {
    try {
      const { models, account, signedIn } = await this.#port.driverFor(provider)
        .describeProfile(this.configDir(provider, profile));
      if (signedIn === false) this.setSignedIn(profile, false);
      else if (signedIn || account) this.setSignedIn(profile, true);
      if (
        account &&
        JSON.stringify(account) !==
          JSON.stringify(this.#accounts.get(profile))
      ) {
        this.#accounts.set(profile, account);
        if (account.email) {
          this.#port.store.rememberProfileEmail(profile, account.email);
        }
        this.#port.notify({ type: "account", profile, account });
      }
      if (
        JSON.stringify(models) === JSON.stringify(this.#models.get(profile))
      ) return;
      this.#models.set(profile, models);
      this.#port.notify({ type: "models", profile, models });
    } catch (error) {
      if (this.#port.isStopped()) return;
      console.error(`helm: listing the models of ${profile} failed`, error);
    }
  }

  /** Asks for the limits a provider's events do not report. */
  async refreshUsage(provider: ProviderId, profile: string): Promise<void> {
    try {
      const report = await this.#port.driverFor(provider)
        .readUsage?.(this.configDir(provider, profile));
      if (!report || this.#port.isStopped()) return;
      this.setSignedIn(profile, true);
      for (const limit of report.limits) {
        this.#port.store.writeLimit({
          profile,
          window: limit.window.replaceAll("-", "_"),
          status: limit.status ?? "unknown",
          utilization: limit.usedPercent === null
            ? null
            : limit.usedPercent / 100,
          resetsAt: limit.resetsAt === null
            ? null
            : Math.floor(Date.parse(limit.resetsAt) / 1000),
        });
      }
      this.#port.notify({ type: "limits", limits: this.limits() });
      // No word of resets is none: Claude and Antigravity leave them out.
      this.setResets(provider, profile, report.resets ?? null);
    } catch (error) {
      if (this.#port.isStopped()) return;
      console.error(`helm: reading the limits of ${profile} failed`, error);
    }
  }

  /** Whether it is signed in, and its limits, asked of its provider now. */
  async checkProfile(provider: ProviderId, profile: string): Promise<void> {
    await this.refreshModels(provider, profile);
    if (!this.#signedOut.has(profile)) {
      await this.refreshUsage(provider, profile);
    }
  }

  /** Probes every configured profile at startup. */
  probeAll(): void {
    for (const provider of this.#port.providers()) {
      for (const profile of this.profiles(provider)) {
        this.refreshModels(provider, profile);
        this.refreshUsage(provider, profile);
      }
    }
  }

  /** Re-checks any signed-out profile (the user may have signed in). */
  recheckSignedOut(): void {
    for (const profile of this.#signedOut) {
      const provider = this.providerOf(profile);
      if (provider) this.checkProfile(provider, profile);
    }
  }

  recordClaudeLimits(profile: string, event: Record<string, unknown>): void {
    const info = event.rate_limit_info;
    if (!isRecord(info)) return;
    const write = (window: string, data: Record<string, unknown>) => {
      this.#port.store.writeLimit({
        profile,
        window,
        status: typeof data.status === "string" ? data.status : "unknown",
        utilization: typeof data.utilization === "number"
          ? data.utilization
          : null,
        resetsAt: typeof data.resetsAt === "number" ? data.resetsAt : null,
      });
    };
    this.setSignedIn(profile, true);
    if (typeof info.rateLimitType === "string") write(info.rateLimitType, info);
    if (isRecord(info.unifiedWindows)) {
      for (const [window, data] of Object.entries(info.unifiedWindows)) {
        if (isRecord(data)) write(window, data);
      }
    }
    const scope = claudeScopeLimit(info);
    if (scope) write(SCOPE_WINDOW, scope);
    this.#port.notify({ type: "limits", limits: this.limits() });
  }

  recordCodexLimits(profile: string, snapshot: Record<string, unknown>): void {
    const windows = codexWindows(snapshot);
    for (const each of windows) {
      this.#port.store.writeLimit({
        profile,
        window: each.window,
        status: each.status,
        utilization: each.usedPercent / 100,
        resetsAt: each.resetsAt,
      });
    }
    if (windows.length === 0) return;
    this.setSignedIn(profile, true);
    this.#port.notify({ type: "limits", limits: this.limits() });
  }
}
