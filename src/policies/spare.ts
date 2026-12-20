/**
 * Spare-quota runs, offers, teams, pins, deadlines, and quota pacing
 * (docs/spare-quota.md, docs/session-groups.md) extracted from `AgentHost`
 * into a self-contained `Policy` module.
 */

import { branchName } from "../branch-name.ts";
import type { AccountPool } from "../host/account-pool.ts";
import { oneLine } from "../lines.ts";
import {
  type Dream,
  type DreamBook,
  DreamError,
  isAccepted,
} from "../host/dreams.ts";
import { CommandError } from "../host/errors.ts";
import { PROVIDERS } from "../host/providers.ts";
import type { Quiet } from "../host/quiet.ts";
import type { Periodic } from "../host/schedule.ts";
import {
  accountName,
  memberBrief,
  OFFER_MAX_ITEMS,
  OfferHolds,
  offerKey,
  offerOf,
  offerSpare,
  SIZE_TIME_MS,
  snoozeUntil,
  type SpareOffer,
} from "../host/spare-offer.ts";
import {
  autoPick,
  childrenFor,
  landRefusal,
  pastRunsText,
  runnable,
  runnableOn,
  saysLand,
  spareBrief,
  type SpareRun,
  SpareRuns,
  type SpareStep,
  spareStep,
  withItem,
  wrapUpText,
} from "../host/spare-run.ts";
import { type Spare, SPARE_DEFAULTS, spareOf } from "../host/spare.ts";
import type { Store } from "../host/store.ts";
import {
  deadlineStep,
  MAX_TEAM,
  type Pace,
  paceOf,
  paceText,
  paceToTell,
  pump,
  type QuotaTarget,
  type Team,
  Teams,
  type TeamStart,
  wrapText,
} from "../host/teams.ts";
import {
  HELM_ISSUER,
  type HostNotification,
  type InputOrigin,
  type ProfileLimit,
  type ProviderId,
  type SetDeadlineCommand,
  type SetPinCommand,
  type SpareOfferCommand,
  type SpendSpareCommand,
  type StartCommand,
  type StartTeamCommand,
  type StoredSession,
  type TeamCommand,
} from "../host/types.ts";
import type { Policy } from "./policy.ts";

export interface SparePolicyPort {
  store: Store;
  pool: AccountPool;
  dreams: DreamBook;
  quiet: Quiet;
  now(): number;
  newId(): string;
  isStopped(): boolean;
  isDraining(): boolean;
  isTrial(): boolean;
  helmDir(): string;
  notify(notification: HostNotification): void;
  notifyDreams(): void;
  resolveRepo(dir: string): { repoRoot: string };
  commandsChecked(provider: string): boolean;
  plansOnly(provider: ProviderId): boolean;
  requireSession(sessionId: string): StoredSession;
  rootOf(sessionId: string): string;
  familyOf(rootId: string): StoredSession[];
  asksOf(session: StoredSession): boolean;
  updateSession(
    sessionId: string,
    changes: Parameters<Store["updateSession"]>[1],
    touch: boolean,
  ): void;
  startSession(
    command: StartCommand,
    sessionId: string,
  ): Promise<Record<string, unknown>>;
  give(
    session: StoredSession,
    text: string,
    origin: InputOrigin,
  ): Promise<void>;
  interrupt(
    sessionId: string,
    issuedBy: string,
    origin: InputOrigin,
  ): Promise<void>;
  stopFamily(rootId: string): void;
  throttle(rootId: string, detail: string, auto: boolean): void;
  archive(sessionId: string, archived: boolean, issuedBy: string): void;
  enqueue(sessionId: string, fn: () => Promise<void>): Promise<void>;
  isHumanIssuer(issuedBy: string): boolean;
}

export class SparePolicy implements Policy {
  readonly name = "spare";
  #port: SparePolicyPort;
  #spareRuns: SpareRuns;
  #teams: Teams;
  #offerHolds: OfferHolds;
  #offersShown = new Map<string, number>();
  #offersSent = "";
  #paces = new Map<string, Pace>();

  constructor(port: SparePolicyPort) {
    this.#port = port;
    this.#spareRuns = new SpareRuns(port.store.database);
    this.#teams = new Teams(port.store.database);
    this.#offerHolds = new OfferHolds(port.store.database);
  }

  periodic(): Periodic[] {
    return [{
      name: "spare",
      every: 60_000,
      firstNow: false,
      when: () => true,
      run: () => {
        try {
          this.checkSpareRuns();
        } catch (error) {
          console.error("helm: the spare-quota check failed", error);
        }
        try {
          this.checkTeams();
        } catch (error) {
          console.error("helm: the teams check failed", error);
        }
        try {
          this.refreshOffers();
        } catch (error) {
          console.error("helm: the spare-quota offer failed", error);
        }
      },
    }];
  }

  recentRuns(limit: number): SpareRun[] {
    return this.#spareRuns.recent(limit);
  }

  auto(): boolean {
    return this.#spareRuns.auto();
  }

  setAuto(on: boolean, issuedBy: string): void {
    this.#spareRuns.setAuto(on, issuedBy, this.#port.now());
    this.#notifySpareRuns();
  }

  hasTeam(teamId: string): boolean {
    return this.#teams.get(teamId) !== undefined;
  }

  /** Accounts a live team is currently pacing itself on (placed on last). */
  targetedProfiles(): Set<string> {
    const now = this.#port.now();
    return new Set(
      this.#teams.recent(50).flatMap((team) =>
        team.target && !team.ended && team.target.by > now
          ? [team.target.profile]
          : []
      ),
    );
  }

  offerNevers(): string[] {
    return this.#offerHolds.nevers();
  }

  /** If `sessionId` is in a spare run with unaccepted items, returns refusal text. */
  landRefusalFor(sessionId: string): string | null {
    const run = this.#spareRunEver(sessionId);
    return run ? landRefusal(this.#runItemsOf(run, sessionId)) : null;
  }

  /**
   * The user, typing in a spare-quota run's session, told it to land its
   * work: that is their Accept of the items it works on, as a tap in
   * Dreams is, so its `gh pr merge` goes through.
   */
  acceptOnWord(sessionId: string, text: string): void {
    if (!saysLand(text)) return;
    const run = this.#spareRunEver(sessionId);
    if (!run) return;
    const held = this.#runItemsOf(run, sessionId).filter((dream) =>
      !isAccepted(dream) &&
      ["proposed", "open", "running", "ready"].includes(dream.status)
    );
    if (held.length === 0) return;
    for (const dream of held) {
      this.#port.dreams.save(
        dream.id,
        {},
        this.#port.helmDir(),
        dream.status === "proposed" ? "open" : dream.status,
      );
    }
    this.#port.notifyDreams();
  }

  /**
   * The user's "Spend it": a spender session on the account, pinned there
   * with its family, briefed with the budget, the deadline and the ranked
   * dreams.
   */
  async spendSpare(
    command: SpendSpareCommand,
    sessionId: string,
    auto = false,
  ): Promise<Record<string, unknown>> {
    if (this.#port.isStopped()) {
      throw new CommandError("stopped", "helm is stopping.");
    }
    if (!auto && !this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError(
        "not-the-user",
        "Only the user starts a spare-quota run.",
      );
    }
    const { profile } = command;
    const { pool } = this.#port;
    const provider = pool.providerOf(profile);
    if (!provider) {
      throw new CommandError("unknown-profile", `${profile} is not helm's.`);
    }
    if (!pool.everyday(profile) || pool.isSignedOut(profile)) {
      throw new CommandError(
        "not-everyday",
        `${profile} is reserve, paused or signed out: no run goes there.`,
      );
    }
    if (this.#port.quiet.demo() || this.#port.quiet.lowBattery()) {
      throw new CommandError(
        "quiet",
        "Quiet mode holds: no run starts during a demo or on low battery.",
      );
    }
    if (this.#spareRuns.active().some((run) => run.profile === profile)) {
      throw new CommandError(
        "run-going",
        `A spare-quota run is already going on ${profile}.`,
      );
    }
    const limits = pool.limits().filter((limit) => limit.profile === profile);
    const spare = spareOf(limits, this.#port.now());
    if (!spare) {
      throw new CommandError(
        "nothing-spare",
        `${profile} has nothing spare to spend before its reset.`,
      );
    }
    const checked = this.#port.commandsChecked(provider);
    const dreams = this.#port.dreams.list().filter((dream) =>
      runnableOn(dream, checked)
    );
    if (dreams.length === 0) {
      throw new CommandError(
        "no-dreams",
        checked
          ? "No dreams to spend it on: add some first."
          : `helm cannot check a ${
            PROVIDERS[provider].label
          } session's commands, so its runs take only dreams you accepted ` +
            "as safe, and there are none.",
      );
    }
    const stamp = new Date(this.#port.now()).toISOString().slice(0, 16)
      .replace(/[-:T]/g, "");
    const run: SpareRun = {
      id: this.#port.newId(),
      rootId: sessionId,
      profile,
      provider,
      window: spare.window,
      budget: spare.spendable,
      startUtilization:
        limits.find((limit) => limit.window === spare.window)?.utilization ??
          null,
      cutoff: spare.cutoff,
      resetsAt: spare.resetsAt,
      startedAt: this.#port.now(),
      startedBy: auto ? "auto" : command.issuedBy,
      wrappedAt: null,
      endedAt: null,
      endReason: null,
      endUtilization: null,
    };
    this.#spareRuns.put(run);
    try {
      const plansOnly = this.#port.plansOnly(provider);
      const until = new Date(spare.resetsAt).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
      });
      const started = await this.#port.startSession(
        {
          id: `spare-${command.id}`,
          issuedBy: command.issuedBy,
          kind: "start",
          cwd: dreams[0].repo,
          provider,
          profile,
          title: `Spare quota: ${PROVIDERS[provider].label} until ${until}`,
          pin: { until: spare.resetsAt },
          worktree: `spare/${stamp}-${
            profile.replace(/^~\//, "").replace(/[^A-Za-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "")
          }`,
          prompt: spareBrief(
            spare,
            PROVIDERS[provider].label,
            dreams,
            plansOnly,
            pastRunsText(
              this.#spareRuns.recent(30).filter((each) =>
                each.provider === provider
              ),
              (each) => PROVIDERS[each.provider as ProviderId].label,
            ),
            checked,
          ),
        },
        sessionId,
      );
      this.#notifySpareRuns();
      return { ...started, run: run.id };
    } catch (error) {
      this.#spareRuns.put({
        ...run,
        endedAt: this.#port.now(),
        endReason: "stopped",
      });
      this.#notifySpareRuns();
      throw error;
    }
  }

  #runItemsOf(run: SpareRun, sessionId: string): Dream[] {
    let id: string | null = sessionId;
    const seen = new Set<string>();
    while (id !== null && !seen.has(id)) {
      seen.add(id);
      const ids = (run.items ?? []).filter((item) => item.sessionId === id)
        .map((item) => item.id);
      if (ids.length > 0) {
        return ids.flatMap((each) => this.#port.dreams.get(each) ?? []);
      }
      if (id === run.rootId) break;
      id = this.#port.store.session(id)?.parentId ?? null;
    }
    return [];
  }

  #spareRunOf(sessionId: string): SpareRun | undefined {
    const rootId = this.#port.rootOf(sessionId);
    const teamId = this.#port.store.session(rootId)?.teamId;
    return (teamId ? this.#spareRuns.forTeam(teamId) : undefined) ??
      this.#spareRuns.forRoot(rootId);
  }

  #spareRunEver(sessionId: string): SpareRun | undefined {
    const teamId = this.#port.store.session(this.#port.rootOf(sessionId))
      ?.teamId;
    return this.#spareRunOf(sessionId) ??
      (teamId ? this.#spareRuns.forTeam(teamId, true) : undefined);
  }

  checkSpareRuns(): void {
    const active = this.#spareRuns.active();
    const auto = this.#spareRuns.auto();
    if (active.length === 0 && !auto) return;
    const now = this.#port.now();
    const limits = this.#port.pool.limits();
    if (auto) this.#maybeSpendByItself(limits, now);
    for (const run of active) {
      if (run.teamId) {
        this.#stepTeamRun(run, now, limits);
        this.#notifySpareRuns();
        continue;
      }
      const limit = limits.find((each) =>
        each.profile === run.profile && each.window === run.window
      );
      const family = this.#port.familyOf(run.rootId);
      const root = family[0]?.id === run.rootId ? family[0] : undefined;
      const working = family.some((session) => this.#busy(session.status));
      const renewed = typeof limit?.resetsAt === "number" &&
        limit.resetsAt * 1000 > run.resetsAt + 60_000;
      const step: SpareStep = renewed
        ? { kind: "end", reason: "reset" }
        : spareStep(run, now, limit?.spendable ?? null, working);
      if (!step) continue;
      if (step.kind === "wrap") {
        this.#spareRuns.put({ ...run, wrappedAt: now });
        for (const session of family) {
          if (!this.#busy(session.status)) continue;
          this.#port.give(session, wrapUpText(run), {
            kind: "system",
            reason: "spare-quota",
          }).catch((error) =>
            console.error("helm: telling a run to wrap up failed", error)
          );
        }
      } else {
        this.#spareRuns.put({
          ...run,
          endedAt: now,
          endReason: step.reason,
          endUtilization: limit?.utilization ?? null,
        });
        if (step.reason !== "finished" && working) {
          this.#port.throttle(
            run.rootId,
            step.reason === "reset"
              ? "the spare-quota run reached its account's reset"
              : "the spare-quota run used what was spare",
            true,
          );
          this.#port.stopFamily(run.rootId);
          if (root && this.#busy(root.status)) {
            this.#port.enqueue(
              root.id,
              () =>
                this.#port.interrupt(root.id, HELM_ISSUER, {
                  kind: "system",
                  reason: "spare-quota",
                }),
            ).catch((error) =>
              console.error("helm: stopping a spare-quota run failed", error)
            );
          }
        }
      }
      this.#notifySpareRuns();
    }
  }

  #maybeSpendByItself(limits: ProfileLimit[], now: number): void {
    if (this.#port.isStopped() || this.#port.isTrial()) return;
    const { pool } = this.#port;
    const spares = [...new Set(limits.map((limit) => limit.profile))]
      .filter((profile) => pool.everyday(profile) && !pool.isSignedOut(profile))
      .flatMap((profile) => {
        const provider = pool.providerOf(profile);
        if (
          !provider ||
          !this.#port.dreams.list().some((dream) =>
            runnableOn(dream, this.#port.commandsChecked(provider))
          )
        ) return [];
        const spare = spareOf(
          limits.filter((limit) => limit.profile === profile),
          now,
        );
        return spare ? [spare] : [];
      })
      .sort((a, b) => a.resetsAt - b.resetsAt);
    const pick = autoPick(
      spares,
      this.#spareRuns.recent(100),
      now,
      this.#port.quiet.demo() || this.#port.quiet.lowBattery() ||
        this.#port.isDraining(),
      this.#port.dreams.list().filter(runnable).length,
    );
    if (!pick) return;
    const id = this.#port.newId();
    this.spendSpare(
      {
        id: `spare-auto-${id}`,
        issuedBy: HELM_ISSUER,
        kind: "spend-spare",
        profile: pick.profile,
      },
      id,
      true,
    ).catch((error) =>
      console.error("helm: starting a spare-quota run failed", error)
    );
  }

  #busy(status: string): boolean {
    return status === "working" || status === "waiting" ||
      status === "listening" || status === "starting";
  }

  #holdFamily(rootId: string, detail: string): void {
    const family = this.#port.familyOf(rootId);
    if (!family.some((session) => this.#busy(session.status))) {
      this.#port.throttle(rootId, detail, true);
      return;
    }
    this.#port.throttle(rootId, detail, true);
    this.#port.stopFamily(rootId);
    const root = family[0];
    if (root && root.id === rootId && this.#busy(root.status)) {
      this.#port.enqueue(
        root.id,
        () =>
          this.#port.interrupt(root.id, HELM_ISSUER, {
            kind: "system",
            reason: "deadline",
          }),
      ).catch((error) => console.error("helm: holding a family failed", error));
    }
  }

  liveTeams(): Team[] {
    const members = new Set(
      this.#port.store.listSessions().filter((session) => !session.archived)
        .flatMap((session) => session.teamId ? [session.teamId] : []),
    );
    return this.#teams.recent(50).filter((team) =>
      !team.ended && (team.queue.length > 0 || members.has(team.id))
    );
  }

  #notifyTeams(): void {
    this.#port.notify({ type: "teams", teams: this.liveTeams() });
  }

  #membersOf(teamId: string): StoredSession[] {
    return this.#port.store.listSessions().filter((session) =>
      session.teamId === teamId && !session.archived
    );
  }

  #accountRefusal(profile: string): string | null {
    const { pool } = this.#port;
    if (!pool.providerOf(profile)) return `${profile} is not helm's.`;
    if (pool.isReserve(profile)) return `${profile} is a reserve account.`;
    if (pool.isPaused(profile)) return `${profile} is paused.`;
    if (pool.isSignedOut(profile)) return `${profile} is signed out.`;
    if (pool.blockedUntil(profile) !== null) {
      return `${profile} is at its usage limit.`;
    }
    return null;
  }

  checkTeams(): void {
    if (this.#port.isStopped()) return;
    const now = this.#port.now();
    let changed = false;
    for (const root of this.#port.store.listSessions()) {
      if (root.archived || root.parentId !== null) continue;
      if (root.pin && root.pin.until !== null && root.pin.until <= now) {
        this.#port.updateSession(root.id, { pin: null }, false);
        changed = true;
      }
      const deadline = root.deadline;
      if (!deadline) continue;
      const step = deadlineStep(deadline, now);
      if (step === "wrap") {
        this.#port.updateSession(root.id, {
          deadline: { ...deadline, wrappedAt: now },
        }, false);
        const text = wrapText(
          new Date(deadline.at).toLocaleTimeString("en-US", {
            hour: "numeric",
            minute: "2-digit",
          }),
        );
        for (const session of this.#port.familyOf(root.id)) {
          if (!this.#busy(session.status)) continue;
          this.#port.give(session, text, {
            kind: "system",
            reason: "deadline",
          }).catch((error) =>
            console.error("helm: telling a family to wrap up failed", error)
          );
        }
        changed = true;
      } else if (step === "hold") {
        this.#port.updateSession(root.id, {
          deadline: { ...deadline, firedAt: now },
        }, false);
        this.#holdFamily(root.id, "its deadline came");
        this.#offerItemHeld(root);
        changed = true;
      }
    }
    this.#paceTeams(now);
    for (const team of this.#teams.recent(50)) {
      if (team.queue.length === 0) continue;
      if (this.#pumpTeam(this.#teams.get(team.id) ?? team, now)) {
        changed = true;
      }
    }
    if (changed) this.#notifyTeams();
  }

  #pumpTeam(team: Team, now: number): boolean {
    const working =
      this.#membersOf(team.id).filter((member) =>
        this.#port.familyOf(member.id).some((session) =>
          this.#busy(session.status)
        )
      ).length;
    const hold = this.#port.quiet.demo() || this.#port.quiet.lowBattery() ||
      this.#port.isDraining() || this.#paces.get(team.id) === "ahead";
    const { start, drop } = pump(team, working, now, hold);
    const ready = start.filter((each) => !this.#accountRefusal(each.profile));
    if (ready.length === 0 && drop.length === 0) return false;
    const taken = new Set<TeamStart>([...ready, ...drop]);
    this.#teams.put({
      ...team,
      queue: team.queue.filter((each) => !taken.has(each)),
      missed: [
        ...team.missed,
        ...drop.map((each) => ({
          start: each,
          why: "Too near its deadline to start.",
          at: now,
        })),
      ],
    });
    for (const each of ready) {
      void this.#startTeamMember(team.id, each);
    }
    return true;
  }

  async #startTeamMember(
    teamId: string,
    start: TeamStart,
  ): Promise<string | null> {
    const team = this.#teams.get(teamId);
    if (!team) return null;
    const sessionId = this.#port.newId();
    try {
      await this.#port.startSession(
        {
          id: `team-${teamId}-${sessionId}`,
          issuedBy: team.createdBy,
          kind: "start",
          cwd: start.cwd,
          prompt: start.prompt,
          title: start.title,
          provider: start.provider as ProviderId,
          profile: start.profile,
          ...(start.worktree !== undefined ? { worktree: start.worktree } : {}),
          pin: { until: start.pinUntil },
          deadline: start.deadline,
          teamId,
        },
        sessionId,
      );
      this.#offerItemStarted(team, start, sessionId);
      this.#notifyTeams();
      return sessionId;
    } catch (error) {
      const now = this.#teams.get(teamId) ?? team;
      this.#teams.put({
        ...now,
        missed: [...now.missed, {
          start,
          why: error instanceof Error ? error.message : String(error),
          at: this.#port.now(),
        }],
      });
      this.#notifyTeams();
      return null;
    }
  }

  async startTeam(
    command: StartTeamCommand,
    preset: { teamId?: string; target?: QuotaTarget } = {},
  ): Promise<Record<string, unknown>> {
    if (this.#port.isStopped()) {
      throw new CommandError("stopped", "helm is stopping.");
    }
    if (!this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError("not-the-user", "Only the user starts a team.");
    }
    const starts = command.starts ?? [];
    if (starts.length === 0 || starts.length > MAX_TEAM) {
      throw new CommandError(
        "bad-team",
        `A team starts 1 to ${MAX_TEAM} sessions.`,
      );
    }
    for (const each of starts) {
      if (this.#port.pool.providerOf(each.profile) !== each.provider) {
        throw new CommandError(
          "bad-team",
          `${each.profile} is not a ${each.provider} account helm uses.`,
        );
      }
      const refusal = this.#accountRefusal(each.profile);
      if (refusal) throw new CommandError("account-unusable", refusal);
    }
    const team: Team = {
      ...(preset.target ? { target: preset.target } : {}),
      id: preset.teamId ?? this.#port.newId(),
      title: oneLine(command.title ?? "") || "Team",
      createdAt: this.#port.now(),
      createdBy: command.issuedBy,
      concurrent: Math.max(1, Math.min(6, Math.round(command.concurrent))),
      queue: [],
      missed: [],
    };
    const now = [...starts.slice(0, team.concurrent)];
    this.#teams.put({ ...team, queue: starts.slice(team.concurrent) });
    const started: string[] = [];
    for (const each of now) {
      const id = await this.#startTeamMember(team.id, each);
      if (id) started.push(id);
    }
    this.#notifyTeams();
    const after = this.#teams.get(team.id)!;
    return {
      teamId: team.id,
      started,
      queued: after.queue.length,
      missed: after.missed.map((miss) => ({
        title: miss.start.title,
        why: miss.why,
      })),
    };
  }

  teamAction(command: TeamCommand): Record<string, unknown> {
    if (!this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError("not-the-user", "Only the user acts on a team.");
    }
    const team = this.#teams.get(command.teamId);
    if (!team) throw new CommandError("unknown-team", "No such team.");
    const members = this.#membersOf(team.id);
    if (command.action === "stop") {
      this.#teams.put({ ...team, held: true });
      for (const member of members) {
        if (
          !this.#port.familyOf(member.id).some((s) => this.#busy(s.status))
        ) {
          continue;
        }
        this.#port.stopFamily(member.id);
        if (this.#busy(member.status)) {
          this.#port.enqueue(
            member.id,
            () =>
              this.#port.interrupt(member.id, command.issuedBy, {
                kind: "human",
                issuedBy: command.issuedBy,
              }),
          ).catch((error) =>
            console.error("helm: stopping a team member failed", error)
          );
        }
      }
    } else if (command.action === "resume") {
      this.#teams.put({ ...team, held: false });
      this.#pumpTeam({ ...team, held: false }, this.#port.now());
    } else if (command.action === "archive-finished") {
      for (const member of members) {
        const family = this.#port.familyOf(member.id);
        if (
          family.some((s) => this.#busy(s.status)) || member.heldCount > 0 ||
          this.#port.asksOf(member)
        ) continue;
        this.#port.archive(member.id, true, command.issuedBy);
      }
    } else {
      this.#teams.put({ ...team, ended: true, queue: [] });
      for (const member of members) {
        this.#port.updateSession(member.id, { teamId: null }, false);
      }
    }
    this.#notifyTeams();
    return { teamId: team.id };
  }

  setPin(command: SetPinCommand): Record<string, unknown> {
    if (!this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError("not-the-user", "Only the user pins a session.");
    }
    const session = this.#port.requireSession(command.sessionId);
    if (session.parentId !== null) {
      throw new CommandError(
        "not-a-root",
        "A pin is kept on the session the family started from: pin that one.",
      );
    }
    this.#port.updateSession(session.id, {
      pin: command.pinned
        ? { profile: session.profile, until: command.until ?? null }
        : null,
    }, false);
    this.#notifyTeams();
    return { pinned: command.pinned };
  }

  setDeadline(command: SetDeadlineCommand): Record<string, unknown> {
    if (!this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError(
        "not-the-user",
        "Only the user sets a session's deadline.",
      );
    }
    const session = this.#port.requireSession(command.sessionId);
    if (session.parentId !== null) {
      throw new CommandError(
        "not-a-root",
        "A deadline is kept on the session the family started from.",
      );
    }
    this.#port.updateSession(session.id, {
      deadline: command.at === null ? null : { at: command.at },
    }, false);
    this.#notifyTeams();
    return { at: command.at };
  }

  offers(): SpareOffer[] {
    if (
      this.#port.isStopped() || this.#spareRuns.auto() ||
      this.#port.quiet.demo() || this.#port.quiet.lowBattery()
    ) return [];
    const now = this.#port.now();
    const { pool } = this.#port;
    const limits = pool.limits();
    const active = this.#spareRuns.active();
    const runs = this.#spareRuns.recent(100);
    const dreams = this.#port.dreams.list();
    const known = new Map<string, boolean>();
    const repoKnown = (dir: string, provider: ProviderId) => {
      const key = `${provider}|${dir}`;
      if (!known.has(key)) {
        let ok = false;
        try {
          ok = this.#port.store.repoKnown(
            this.#port.resolveRepo(dir).repoRoot,
            provider,
          );
        } catch {
          ok = false;
        }
        known.set(key, ok);
      }
      return known.get(key)!;
    };
    const offers: SpareOffer[] = [];
    for (const profile of new Set(limits.map((limit) => limit.profile))) {
      const provider = pool.providerOf(profile);
      if (
        !provider || !pool.everyday(profile) ||
        pool.isSignedOut(profile) ||
        active.some((run) => run.profile === profile)
      ) continue;
      const spare = offerSpare(
        limits.filter((limit) => limit.profile === profile),
        now,
        (each) => this.#offersShown.has(offerKey(each)),
      );
      if (!spare || this.#offerHolds.held(offerKey(spare), profile, now)) {
        continue;
      }
      const checked = this.#port.commandsChecked(provider);
      const candidates = dreams.filter((dream) =>
        runnableOn(dream, checked) && repoKnown(dream.repo, provider)
      );
      const label = PROVIDERS[provider].label;
      offers.push(offerOf(
        spare,
        provider,
        candidates,
        runs,
        now,
        checked
          ? `No dream in the backlog is in a repository ${label} has ` +
            "worked in."
          : `helm cannot check a ${label} session's commands, so only ` +
            "dreams you accepted as safe go there, and none is in a " +
            `repository ${label} has worked in.`,
      ));
    }
    return offers;
  }

  refreshOffers(): void {
    const offers = this.offers();
    const now = this.#port.now();
    const live = new Set(
      offers.filter((offer) => offer.picks.length > 0).map((offer) =>
        offerKey(offer)
      ),
    );
    for (const [key, resetsAt] of this.#offersShown) {
      if (live.has(key)) continue;
      this.#offersShown.delete(key);
      if (resetsAt > now) {
        this.#offerHolds.snooze(key, snoozeUntil({ resetsAt }, now), now);
      }
    }
    for (const offer of offers) {
      if (offer.picks.length > 0) {
        this.#offersShown.set(offerKey(offer), offer.resetsAt);
      }
    }
    const text = JSON.stringify(offers);
    if (text === this.#offersSent) return;
    this.#offersSent = text;
    this.#port.notify({
      type: "spare-offers",
      offers,
      never: this.#offerHolds.nevers(),
    });
  }

  async answerOffer(
    command: SpareOfferCommand,
  ): Promise<Record<string, unknown>> {
    if (this.#port.isStopped()) {
      throw new CommandError("stopped", "helm is stopping.");
    }
    if (!this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError(
        "not-the-user",
        "Only the user answers a spare-quota offer.",
      );
    }
    const now = this.#port.now();
    const { profile } = command;
    try {
      if (command.action === "never" || command.action === "allow") {
        this.#offerHolds.never(profile, command.action === "never", now);
        return { profile };
      }
      const window = command.window ?? "seven_day";
      const limits = this.#port.pool.limits().filter((limit) =>
        limit.profile === profile && limit.window === window
      );
      const spare = spareOf(limits, now);
      const key = offerKey({ profile, window });
      if (command.action === "snooze") {
        this.#offerHolds.snooze(
          key,
          snoozeUntil({ resetsAt: spare?.resetsAt ?? now }, now),
          now,
        );
        this.#offersShown.delete(key);
        return { profile };
      }
      return await this.#startOffer(command, spare, now);
    } finally {
      this.refreshOffers();
    }
  }

  async #startOffer(
    command: SpareOfferCommand,
    spare: Spare | null,
    now: number,
  ): Promise<Record<string, unknown>> {
    const { profile } = command;
    const { pool } = this.#port;
    const provider = pool.providerOf(profile);
    if (!provider) {
      throw new CommandError("unknown-profile", `${profile} is not helm's.`);
    }
    if (!pool.everyday(profile) || pool.isSignedOut(profile)) {
      throw new CommandError(
        "not-everyday",
        `${profile} is reserve, paused or signed out: nothing starts there.`,
      );
    }
    if (this.#port.quiet.demo() || this.#port.quiet.lowBattery()) {
      throw new CommandError(
        "quiet",
        "Quiet mode holds: nothing starts during a demo or on low battery.",
      );
    }
    if (this.#spareRuns.active().some((run) => run.profile === profile)) {
      throw new CommandError(
        "run-going",
        `Already started: a spare-quota run is going on ${profile}.`,
      );
    }
    if (!spare) {
      throw new CommandError(
        "nothing-spare",
        `${profile} has nothing spare to spend before its reset.`,
      );
    }
    const checked = this.#port.commandsChecked(provider);
    const ticked = (command.items ?? []).slice(0, OFFER_MAX_ITEMS);
    const left = spare.cutoff - now;
    const picks = ticked.flatMap((item) => {
      const dream = this.#port.dreams.get(item.id);
      if (!dream || !runnableOn(dream, checked)) return [];
      const size = dream.status === "ready" ? "S" : dream.size;
      if (SIZE_TIME_MS[size] > left) return [];
      return [{ dream, keepGoing: item.keepGoing === true }];
    });
    if (picks.length === 0) {
      throw new CommandError(
        "nothing-ticked",
        "None of the ticked dreams can start now: each must still be open " +
          "and fit the time before the cutoff.",
      );
    }
    const teamId = this.#port.newId();
    const limit = pool.limits().find((each) =>
      each.profile === profile && each.window === spare.window
    );
    const startUsed = limit?.utilization ?? 0;
    const clock = (ms: number) =>
      new Date(ms).toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit",
      });
    const run: SpareRun = {
      id: this.#port.newId(),
      rootId: teamId,
      teamId,
      picked: picks.map(({ dream }) => dream.id),
      profile,
      provider,
      window: spare.window,
      budget: spare.spendable,
      startUtilization: limit?.utilization ?? null,
      cutoff: spare.cutoff,
      resetsAt: spare.resetsAt,
      startedAt: now,
      startedBy: command.issuedBy,
      wrappedAt: null,
      endedAt: null,
      endReason: null,
      endUtilization: null,
    };
    this.#spareRuns.put(run);
    this.#offersShown.delete(offerKey(spare));
    const stamp = new Date(now).toISOString().slice(0, 16).replace(
      /[-:T]/g,
      "",
    );
    const label = PROVIDERS[provider].label;
    try {
      const result = await this.startTeam(
        {
          id: `offer-${command.id}`,
          issuedBy: command.issuedBy,
          kind: "start-team",
          title: `Spare: ${accountName(profile)} until ${
            clock(spare.resetsAt)
          }`,
          concurrent: childrenFor(spare.spendable),
          starts: picks.map(({ dream, keepGoing }) => ({
            cwd: dream.repo,
            prompt: memberBrief(dream, spare, keepGoing, label, clock),
            title: dream.title,
            worktree: `spare/${stamp}-${branchName(dream.title, "dream")}`
              .slice(0, 80),
            provider,
            profile,
            pinUntil: spare.cutoff,
            deadline: keepGoing ? null : spare.cutoff,
            tag: dream.id,
          })),
        },
        {
          teamId,
          target: {
            profile,
            window: spare.window,
            goal: Math.min(0.95, 1 - SPARE_DEFAULTS.floor),
            by: spare.cutoff,
            startUsed,
            startedAt: now,
          },
        },
      );
      this.#notifySpareRuns();
      return { ...result, run: run.id };
    } catch (error) {
      this.#spareRuns.put({ ...run, endedAt: now, endReason: "stopped" });
      this.#notifySpareRuns();
      throw error;
    }
  }

  #offerItemStarted(team: Team, start: TeamStart, sessionId: string): void {
    const run = this.#spareRuns.forTeam(team.id);
    if (!run || !start.tag) return;
    const dream = this.#port.dreams.get(start.tag);
    if (!dream) return;
    const now = dream.status === "ready"
      ? dream
      : this.#port.dreams.runUpdate(dream.id, { status: "running" });
    this.#spareRuns.put(withItem(run, {
      id: now.id,
      title: now.title,
      size: now.size,
      kind: now.kind,
      status: now.status,
      sessionId,
    }));
    this.#port.notifyDreams();
  }

  #offerItemHeld(root: StoredSession): void {
    if (!root.teamId) return;
    const run = this.#spareRuns.forTeam(root.teamId, true);
    const item = run?.items?.find((each) => each.sessionId === root.id);
    const dream = item ? this.#port.dreams.get(item.id) : undefined;
    if (!run || !dream || dream.status !== "running") return;
    const after = this.#port.dreams.runUpdate(dream.id, {
      status: "open",
      note: dream.note ??
        "Stopped at a spare-quota run's deadline; its branch has where " +
          "it got to.",
    });
    this.#spareRuns.put(withItem(run, { ...item!, status: after.status }));
    this.#port.notifyDreams();
  }

  #stepTeamRun(run: SpareRun, now: number, limits: ProfileLimit[]): void {
    const team = this.#teams.get(run.teamId!);
    const limit = limits.find((each) =>
      each.profile === run.profile && each.window === run.window
    ) as (ProfileLimit & { spendable?: number | null }) | undefined;
    const members = team
      ? this.#port.store.listSessions().filter((session) =>
        session.teamId === team.id
      )
      : [];
    const working =
      members.some((member) =>
        this.#port.familyOf(member.id).some((session) =>
          this.#busy(session.status)
        )
      ) || ((team?.queue.length ?? 0) > 0 && !team?.held);
    const renewed = typeof limit?.resetsAt === "number" &&
      limit.resetsAt * 1000 > run.resetsAt + 60_000;
    const step: SpareStep = renewed
      ? { kind: "end", reason: "reset" }
      : spareStep(run, now, limit?.spendable ?? null, working);
    if (!step) return;
    if (step.kind === "wrap") {
      this.#spareRuns.put({ ...run, wrappedAt: now });
      return;
    }
    this.#spareRuns.put({
      ...run,
      endedAt: now,
      endReason: step.reason,
      endUtilization: limit?.utilization ?? null,
    });
    if (team) this.#teams.put({ ...team, held: true, queue: [] });
    if (step.reason !== "finished") {
      for (const member of members) {
        if (member.archived) continue;
        if (member.deadline && member.deadline.firedAt === undefined) {
          this.#port.updateSession(member.id, {
            deadline: { ...member.deadline, firedAt: now },
          }, false);
          this.#holdFamily(
            member.id,
            step.reason === "reset"
              ? "the spare-quota run reached its account's reset"
              : "the spare-quota run used what was spare",
          );
          this.#offerItemHeld(member);
        } else if (member.pin) {
          this.#port.updateSession(member.id, { pin: null }, false);
        }
      }
    }
    this.#notifyTeams();
  }

  #paceTeams(now: number): void {
    this.#paces.clear();
    const limits = this.#port.pool.limits();
    for (const team of this.#teams.recent(50)) {
      const target = team.target;
      if (!target || team.ended || now >= target.by) continue;
      const used = limits.find((each) =>
        each.profile === target.profile && each.window === target.window
      )?.utilization;
      if (typeof used !== "number") continue;
      const pace = paceOf(target, used, now);
      this.#paces.set(team.id, pace);
      if (!paceToTell(target, pace, now)) continue;
      this.#teams.put({
        ...team,
        target: { ...target, told: pace, toldAt: now },
      });
      const text = paceText(
        target,
        pace,
        used,
        now,
        accountName(target.profile),
        new Date(target.by).toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
        }),
      );
      for (const member of this.#membersOf(team.id)) {
        if (!member.pin) continue;
        for (const session of this.#port.familyOf(member.id)) {
          if (session.status !== "working") continue;
          this.#port.give(session, text, { kind: "system", reason: "pace" })
            .catch((error) =>
              console.error("helm: telling a team its pace failed", error)
            );
        }
      }
    }
  }

  runUpdateDream(sessionId: string, raw: Record<string, unknown>): Dream {
    if (!this.#spareRunOf(sessionId)) {
      throw new DreamError(
        "not-a-run",
        "Only a spare-quota run updates dreams; propose one with " +
          "propose_dream instead.",
      );
    }
    const id = typeof raw.id === "string" ? raw.id : "";
    const run = this.#spareRunOf(sessionId)!;
    const named = typeof raw.session === "string" && raw.session !== ""
      ? raw.session
      : undefined;
    if (named !== undefined && this.#spareRunOf(named)?.id !== run.id) {
      throw new DreamError(
        "not-in-run",
        `${named} is not a session of this spare-quota run.`,
      );
    }
    if (run.picked && !run.picked.includes(id)) {
      throw new DreamError(
        "not-picked",
        "The user ticked other dreams for this run: work only on those.",
      );
    }
    const dream = this.#port.dreams.runUpdate(id, raw);
    const before = run.items?.find((item) => item.id === dream.id);
    this.#spareRuns.put(withItem(run, {
      id: dream.id,
      title: dream.title,
      size: dream.size,
      kind: dream.kind,
      status: dream.status,
      sessionId: named ?? before?.sessionId ?? sessionId,
    }));
    this.#port.notifyDreams();
    return dream;
  }

  #notifySpareRuns(): void {
    this.#port.notify({
      type: "spare-runs",
      runs: this.#spareRuns.recent(10),
      auto: this.#spareRuns.auto(),
    });
  }
}
