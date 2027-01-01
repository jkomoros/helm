/**
 * helm's configuration: one optional JSON file, `helm.config.json` beside
 * `main.ts` (or the path in `HELM_CONFIG`). Everything has a default except
 * the login allowlist, which is empty until its owner fills it in: with an
 * empty list helm serves loopback requests only.
 */

import {
  DEFAULT_LIMIT_RESUME,
  type LimitResumeConfig,
} from "./host/resume-queue.ts";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { type BusConfig, DEFAULT_BUS_CONFIG } from "./host/bus.ts";
import {
  type CoordinatorConfig,
  DEFAULT_COORDINATOR_CONFIG,
} from "./host/coordinator.ts";
import {
  CLAIMS_CONFIG_BOUNDS,
  type ClaimsConfig,
  DEFAULT_CLAIMS_CONFIG,
} from "./host/claims/engine.ts";
import { type LifecycleConfig, lifecycleConfig } from "./host/lifecycle.ts";
import { DEFAULT_RED_CI_CONFIG, type RedCiConfig } from "./host/red-ci.ts";
import {
  DEFAULT_IDLE_SWEEP_CONFIG,
  type IdleSweepConfig,
} from "./host/idle-sweep.ts";
import { DEFAULT_QUIET_CONFIG, type QuietConfig } from "./host/quiet.ts";
import type { IndicatorConfig } from "./host/indicator.ts";
import {
  DEFAULT_KEEP_AWAKE_CONFIG,
  type KeepAwakeConfig,
} from "./host/keep-awake.ts";
import {
  type CpuWatchConfig,
  DEFAULT_CPU_WATCH_CONFIG,
} from "./host/cpu-watch.ts";
import {
  DEFAULT_SELF_PARK_CONFIG,
  type DeployTarget,
  type RefReader,
  type ReleaseTarget,
  type SelfParkConfig,
} from "./host/waits.ts";
import {
  DEFAULT_WATCH_CONFIG,
  type WatchConfig,
} from "./host/lifecycle-watch.ts";
import { WORKSPACE_PATTERN, type WorkspacePolicy } from "./host/types.ts";
import { type InstanceIdentity, instanceIdentity } from "./shared/instance.ts";

export interface HelmConfig {
  /** Loopback port. helm never binds any other interface. */
  port: number;
  /** Where the SQLite file lives. */
  dataDir: string;
  /**
   * Tailscale logins (as `tailscale serve` reports them in
   * `Tailscale-User-Login`) that may use helm from another device.
   */
  allowedLogins: string[];
  /**
   * Additional loopback browser origins (e.g. `http://127.0.0.1:5173`) that
   * may call `/api/v1` directly with a scoped workspace token. Must be exact
   * loopback origins — wildcards and remote hosts are refused.
   */
  allowedOrigins: string[];
  /**
   * Per-workspace fairness and concurrency limits (`maxWorking`,
   * `reserveHeadroom`), keyed by workspace slug.
   */
  workspaces: Record<string, WorkspacePolicy>;
  /**
   * Claude configuration directories a session may run under. Each is a
   * separate login. Found on disk (`~/.claude`, `~/.claude-*`) when omitted,
   * and listed `-primary`, `-second`, `-third`… first, then the rest by name
   * (`compareProfiles`); the bare `~/.claude` is left out when
   * `~/.claude-primary` exists. A list given here keeps its own order.
   */
  profiles: string[];
  /**
   * The profile a session runs on when none is named. Left out: the first
   * profile. When profiles are found on disk and this one is not among them,
   * the bare `~/.claude` stands for `~/.claude-primary`, and anything else
   * gives way to the first profile, with a warning.
   */
  defaultProfile: string;
  /**
   * Directories that discovery of Claude and Codex profiles skips, as paths
   * (`["~/.claude-old"]`): another login's duplicate, or one not to offer.
   * A session already stored on one still shows and resumes. Not applied to
   * a `profiles` or `codexProfiles` list given here.
   */
  ignoreProfiles: string[];
  /** Claude's permission mode for a new session. */
  defaultMode: string;
  /**
   * Codex home directories (`CODEX_HOME`) a session may run under, each its
   * own login. Found on disk (`~/.codex`, `~/.codex-*`) when omitted.
   */
  codexProfiles: string[];
  defaultCodexProfile: string;
  /**
   * Profiles of any provider kept in reserve: a fallback login used only
   * with the human's say-so. helm never picks one by itself (as a default, for
   * a sub-agent, for a call of its own), and starting a session on one or
   * moving one there is refused unless the page asked the human first. Claude
   * profiles with a positive priority in Claude Account Handoff's
   * `desktop/config.json` (`profilePriorities`) are added to this list.
   */
  reserveProfiles: string[];
  /**
   * Whether a new session starts with Claude Code's own sandbox on. Off,
   * because with it on two ordinary things failed on first try in the live
   * check of 2026-12-15 (Claude Code 2.1.348): a `git commit` whose
   * pre-commit hook calls `mktemp` ("Operation not permitted" under
   * /var/folders), and `curl` to an HTTPS site (certificate verification
   * fails through the sandbox proxy). Worth turning on once those pass.
   */
  defaultSandbox: boolean;
  /**
   * Offers the `bypassPermissions` mode, in which the provider asks for
   * nothing. Off unless set here; nothing in the UI can turn it on.
   */
  allowBypassPermissions: boolean;
  /**
   * Has a small model name each new session from its first prompt, on the
   * Claude login, which spends a little quota per session. On unless false.
   */
  nameSessions: boolean;
  /**
   * Versions of artifacts (docs/artifacts.md): the bytes all kept versions
   * may hold together. Past it, the oldest go, archived sessions' first,
   * never an artifact's newest. Default 2 GB.
   */
  artifacts: { maxBytes: number };
  /**
   * Antigravity's processes run under helm's keeper, so that a restart of
   * helm does not cut their turns off (docs/keeper.md). On unless false.
   */
  keeper: boolean;
  /**
   * Has an agent look, after every few sessions started, for patterns in
   * how they were set up and suggest templates for them, on the Claude
   * login: one small call per look, at most every few hours. On unless
   * false.
   */
  suggestTemplates: boolean;
  /**
   * The Claude Code binary the Agent SDK runs, when the config names one.
   * Null: the newest installed copy (`usualPlaces`).
   */
  claudeExecutable: string | null;
  /**
   * The Codex CLI, whose `app-server` helm drives, when the config names
   * one. Null: the newest installed copy; with none, Codex is not offered.
   */
  codexExecutable: string | null;
  /**
   * The Antigravity CLI (`agy`), whose ACP server helm drives, when the
   * config names one. Null: the newest installed copy; with none,
   * Antigravity is not offered. It keeps one login, so it has no profiles.
   */
  antigravityExecutable: string | null;
  /**
   * Minutes a session may sit idle before helm lets its provider process
   * exit. The next prompt resumes it. 0 keeps processes forever.
   */
  idleReleaseMinutes: number;
  /**
   * A private git repository the data directory is committed and pushed to,
   * as a URL `git push` can use without asking for anything. Null: no backup.
   */
  backupRemote: string | null;
  /** Minutes between backups. */
  backupIntervalMinutes: number;
  /**
   * Seconds between asking origin where its main is, to fast-forward helm's
   * checkout onto what landed elsewhere (`src/upstream.ts`). 0: never. The
   * older `upstreamFetchMinutes` is honoured when this is not set.
   */
  upstreamCheckSeconds: number;
  /**
   * Where a repository's first linked worktree goes, as
   * `<worktreesRoot>/<repository>/<branch>`, when a new session asks for
   * one. Later ones go beside the repository's others.
   */
  worktreesRoot: string;
  /**
   * Settings for a repository, keyed by its primary checkout's path (`~`
   * allowed). `worktree`: whether the new-session form starts a session
   * there in a new linked worktree by default; left out, it does in a
   * repository's top folder. `kind`: "notes" for a repository of notes and
   * ideas, not code: its sessions are listed under Ideas, start with no
   * worktree unless `worktree` says otherwise, and show no pull request or
   * CI. A choice made on the page wins over this one.
   */
  repos: Record<string, RepoConfig>;
  /**
   * Restart onto new code once it passes its checks and the orchestrator has
   * no sub-agent running, without a human pressing Update. Other sessions are
   * not waited for; the restart resumes them. Off until a reload is known to
   * lose nothing.
   */
  updateAutomatically: boolean;
  /**
   * The agent bus, by which one session spawns and messages another, and
   * the limits that keep agents from multiplying. See `docs/agent-bus.md`.
   */
  bus: BusConfig;
  /**
   * How sessions a usage limit paused resume once it lifts: at most
   * `concurrent` at once per account, a next one `spacingMinutes` after the
   * last. Left out, 2 and 3.
   */
  limitResume: LimitResumeConfig;
  /**
   * The resource coordinator, which looks at a request spending far more
   * than most and may nudge or pause it. See `docs/coordinator.md`.
   */
  coordinator: CoordinatorConfig;
  /** Sessions' own waits, and the judge of free-text ones: docs/self-park.md. */
  selfPark: SelfParkConfig;
  /**
   * How claims are kept up: see `ClaimsConfig`. `agents` is off unless set
   * true here; with it off helm spends no quota on claims.
   */
  claims: ClaimsConfig;
  /**
   * Which models the page marks as top tier, with a call-out colour and a
   * ✦ wherever their names show. Each is a pattern matched without regard
   * to case anywhere in a model's id or name, `*` standing for anything:
   * `["fable", "gpt-6-astra"]`. Null (left out): the defaults in
   * `src/client/top-tier.ts`, Claude's Fable and Gemini's Carbon. An empty
   * list marks none.
   */
  topTierModels: string[] | null;
  /**
   * Pins a profile's name to one of the page's eight profile colours, 0 to
   * 7, by its short name: `{ "claude-second": 3 }`. Left out, each profile
   * takes the colour its name hashes to (`src/client/identity-colors.ts`).
   */
  profileColors: Record<string, number> | null;
  /**
   * The email each profile signs in with, by the profile as configured:
   * `{ "~/.claude-work": "alice@example.com" }`. Only for a sign-in prompt
   * before helm has seen the profile signed in; once it has, it names the
   * email the provider last reported.
   */
  profileEmails: Record<string, string> | null;
  /**
   * Who this helm is, to tell it apart from the user's other helms: a name,
   * a mark (one emoji or a short glyph) and an accent colour, each optional
   * (`src/shared/instance.ts`). The page can set them over these.
   */
  instance: InstanceIdentity;
  /**
   * What "deployed" and "active" mean for a repository, for the lifecycle
   * line on the overview (`src/host/lifecycle.ts`). Keyed by the
   * repository's primary checkout (`~/Code/app`) or the GitHub
   * `owner/name` its `origin` names; each has a list of stages after
   * landing, in order:
   *
   * ```json
   * "lifecycle": {
   *   "~/Code/app": { "stages": [
   *     { "name": "deployed", "command": ["~/bin/app-installed"] },
   *     { "name": "active", "command": ["~/bin/dans-build-has"],
   *       "timeoutSeconds": 30 }
   *   ] }
   * }
   * ```
   *
   * helm runs each `command` itself, with no shell, once the change has
   * landed, in `cwd` (relative to the repository; left out, its root), with
   * the landed commit in `HELM_COMMIT` and the repository in `HELM_REPO`, and
   * the environment stripped as a session's is. Exit 0 is done, 1 is not yet,
   * anything else or `timeoutSeconds` (20; at most 60) is failed. The first
   * line it prints is shown beside the stage. Only here, never in a file in
   * the repository: a repository's own file could make helm run anything.
   * helm's own repository needs none: its "deployed" is built in.
   */
  lifecycle: LifecycleConfig;
  /**
   * The red CI watch (docs/red-ci.md): `enabled` (true), `pollMinutes` (5)
   * and `off`, the `owner/name`s it never watches.
   */
  redCi: RedCiConfig;
  /**
   * The idle sweep (docs/idle-sweep.md): `enabled` (true) and `afterHours`
   * (24), how long a family sits idle before it is looked at.
   */
  idleSweep: IdleSweepConfig;
  /** Quiet mode, for demos and a low battery: see docs/quiet.md. */
  quiet: QuietConfig;
  /**
   * Keep awake (src/host/keep-awake.ts): `enabled` (true, the switch's
   * default), `minPercent` (80), `minWatts` (30), `graceMinutes` (10).
   */
  keepAwake: KeepAwakeConfig;
  /** helm's own browser: see docs/browser.md. */
  browser: BrowserConfig;
  /**
   * The lifecycle watch (`src/host/lifecycle-watch.ts`): helm looks again,
   * now and then, at changes in flight (an open pull request, or one landed
   * and not yet at its last stage), and tells the user when one moves.
   *
   * ```json
   * "lifecycleWatch": { "max": 20, "tellAgent": true }
   * ```
   *
   * `max` (20) is how many changes are watched at once; 0 turns the watch
   * off. `tellAgent` (true): an idle agent whose pull request's CI failed is
   * told so on helm's channel, without a turn of its own, to fix it on its
   * next turn.
   */
  lifecycleWatch: WatchConfig;
  /**
   * Remote machines whose load the page graphs, a small chip each
   * (`src/host/cpu-watch.ts`):
   *
   * ```json
   * "cpuWatch": { "remotes": [
   *   { "name": "cloud",
   *     "command": "ssh host.example 'echo <base64 of a /proc reader> | base64 -d | sh'" }
   * ] }
   * ```
   *
   * `command` runs with `/bin/sh -c` and keeps running, printing a line
   * every few seconds: named values, any of `cpu=34 mem=1.2 io=8.5` (CPU
   * busy percent; memory pressure, the percent of time tasks stalled on
   * memory, Linux PSI `some avg10`; disk latency in ms), or a bare number
   * for CPU alone. docs/remote-watch.md has a reader to send. helm starts it
   * again with a backoff when it ends. Each sparkline goes amber and red at
   * thresholds per metric; `hotPercent` (80) is CPU's red, and any metric
   * red for `hotMinutes` (5) tints the chip. Keys helm does not know are
   * ignored, so a config written for a newer helm does not stop an older
   * one. Leave its stderr alone (no `2>/dev/null`): when it fails, the
   * chip shows the last line, and "needs sign-in" for a lapsed login.
   */
  cpuWatch: CpuWatchConfig;
  /**
   * A program helm tells its state to as it changes, to show it outside the
   * page: an LED strip, a lamp, a status bar (`src/host/indicator.ts`).
   *
   * ```json
   * "indicator": { "command": ["deno", "run", "-A", "~/indicators/strip.ts"] }
   * ```
   *
   * `command` runs with no shell; a leading `~/` in any word is expanded.
   * helm writes newline-delimited JSON to its stdin and starts it again with
   * a backoff when it ends. `key`, optional, is a command that prints what
   * each of the light's looks means (`src/shared/indicator-key.ts`), for the
   * page's Status light key. Null (left out): no indicator.
   */
  indicator: IndicatorConfig | null;
}

/** One repository's settings: see `HelmConfig.repos`. */
export interface RepoConfig {
  worktree?: boolean;
  kind?: RepoKind;
}

/** What a repository holds: code (the default), or notes and ideas. */
export type RepoKind = "code" | "notes";

export function reposConfig(raw: unknown): Record<string, RepoConfig> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("helm config: repos must map repository paths to settings");
  }
  const repos: Record<string, RepoConfig> = {};
  for (const [path, given] of Object.entries(raw)) {
    if (typeof given !== "object" || given === null || Array.isArray(given)) {
      throw new Error(`helm config: repos["${path}"] must be an object`);
    }
    const repo: RepoConfig = {};
    for (const [key, value] of Object.entries(given)) {
      if (key === "kind") {
        if (value !== "code" && value !== "notes") {
          throw new Error(
            `helm config: repos["${path}"].kind must be "code" or "notes"`,
          );
        }
        repo.kind = value;
        continue;
      }
      if (key !== "worktree") {
        throw new Error(`helm config: unknown repos["${path}"].${key}`);
      }
      if (typeof value !== "boolean") {
        throw new Error(
          `helm config: repos["${path}"].worktree must be true or false`,
        );
      }
      repo.worktree = value;
    }
    repos[expandHome(path.trim()).replace(/\/+$/, "")] = repo;
  }
  return repos;
}

export function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** Spells a path under the home directory with `~`, as the config does. */
export function contractHome(path: string): string {
  const home = homedir();
  if (path === home) return "~";
  return path.startsWith(`${home}/`)
    ? `~/${path.slice(home.length + 1)}`
    : path;
}

const ORDINALS = [
  "primary",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
  "eleventh",
  "twelfth",
];

/**
 * Where a profile's suffix puts it: none (the bare `~/.claude`) first, then
 * `-primary` (or `-first`), `-second`, `-third` and on (or `-1`, `-2`…), then
 * null for any other suffix, which goes after them by name.
 */
function ordinal(profile: string): number | null {
  const name = profile.replace(/\/+$/, "").split("/").pop() ?? profile;
  const dash = name.indexOf("-");
  if (dash < 0) return 0;
  const suffix = name.slice(dash + 1).toLowerCase();
  if (suffix === "first") return 1;
  const word = ORDINALS.indexOf(suffix);
  if (word >= 0) return word + 1;
  return /^\d+$/.test(suffix) ? Number(suffix) : null;
}

/**
 * The order profiles are listed in when helm finds them on disk:
 * `~/.claude-primary`, `-second`, `-third`, `-fourth`…, then any other
 * suffix alphabetically. A configured list keeps the order it is given in.
 */
export function compareProfiles(a: string, b: string): number {
  const [x, y] = [ordinal(a), ordinal(b)];
  if (x !== null && y !== null && x !== y) return x - y;
  if (x !== null && y === null) return -1;
  if (x === null && y !== null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The configuration directories named `~/.<name>` or `~/.<name>-*` that the
 * provider has used: one holding any of `marks`, not any dot-directory that
 * happens to share the prefix (`.claude-worktrees`, caches). Only names are
 * looked at; no file in them is read. The bare `~/.<name>` is left out when
 * `~/.<name>-primary` is there too: it is the CLI's own default, usually the
 * same login switched in, and `-primary` is the one meant. `ignore` names
 * others to leave out, as `~/…` paths.
 */
export function discoverProfiles(
  name: string,
  marks: string[],
  ignore: readonly string[] = [],
  home: string = homedir(),
): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`^\\.${name}(-[\\w.-]+)?$`);
  const skipped = new Set(ignore);
  for (const entry of Deno.readDirSync(home)) {
    if (!entry.isDirectory && !entry.isSymlink) continue;
    if (!pattern.test(entry.name)) continue;
    if (skipped.has(`~/${entry.name}`)) continue;
    if (marks.some((mark) => existsSync(join(home, entry.name, mark)))) {
      found.push(`~/${entry.name}`);
    }
  }
  const primary = `~/.${name}-primary`;
  return found
    .filter((profile) => !(profile === `~/.${name}` && found.includes(primary)))
    .sort(compareProfiles);
}

/**
 * The default profile, when the configured one is not among those found: the
 * bare `~/.<name>` left out for its `-primary` stands for that one; any other
 * (ignored, or gone from disk) gives way to the first found, with a warning,
 * rather than keep helm from starting. A configured `profiles` list must
 * still name its default.
 */
function discoveredDefault(
  named: string,
  profiles: string[],
  name: string,
): string {
  if (profiles.includes(named)) return named;
  const primary = `~/.${name}-primary`;
  if (named === `~/.${name}` && profiles.includes(primary)) return primary;
  console.warn(
    `helm config: default profile ${named} was not found or is ignored; ` +
      `using ${profiles[0]}`,
  );
  return profiles[0];
}

/**
 * Where a CLI may be. helm may run under launchd with a bare PATH, so the
 * usual places are looked in by name, then PATH. Of those there, helm runs
 * the newest (`newestBinary` in `src/host/cli-update.ts`).
 */
export function usualPlaces(name: string): string[] {
  return [
    ...new Set(
      [
        join(homedir(), ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        ...(Deno.env.get("PATH") ?? "").split(":").filter(Boolean),
      ].map((dir) => join(dir, name)),
    ),
  ];
}

/**
 * Where the Codex CLI may be: the usual places, then each Node version nvm
 * keeps (where `npm install -g @openai/codex` puts it), newest first.
 */
export function codexPlaces(): string[] {
  const candidates = usualPlaces("codex");
  try {
    const nvm = join(homedir(), ".nvm/versions/node");
    const versions = [...Deno.readDirSync(nvm)].map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    candidates.push(
      ...versions.map((version) => join(nvm, version, "bin/codex")),
    );
  } catch {
    // No nvm.
  }
  return candidates;
}

function stringList(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) || value.some((item) => typeof item !== "string")
  ) {
    throw new Error(`helm config: ${name} must be a list of strings`);
  }
  return value as string[];
}

/** helm's own browser, for sessions the user lets use it: docs/browser.md. */
export interface BrowserConfig {
  /** Off unless set here: no session is offered the browser otherwise. */
  enabled: boolean;
  /** The Chrome helm starts. */
  executable: string;
  /**
   * Chrome's profile directory, which holds the user's sign-ins. helm's own,
   * and outside the data directory, so that no backup of that copies it.
   */
  profileDir: string;
}

export const DEFAULT_BROWSER_CONFIG: BrowserConfig = {
  enabled: false,
  executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  profileDir: "~/Library/Application Support/helm/browser-profile",
};

/** `artifacts` in the config: `{ maxBytes }`, a whole number of bytes. */
export function artifactsConfig(raw: unknown): { maxBytes: number } {
  const fallback = 2 * 1024 * 1024 * 1024;
  if (raw === undefined) return { maxBytes: fallback };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: artifacts must be an object");
  }
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (key !== "maxBytes") {
      throw new Error(`helm config: unknown artifacts.${key}`);
    }
  }
  const max = given.maxBytes ?? fallback;
  if (typeof max !== "number" || !Number.isInteger(max) || max < 0) {
    throw new Error(
      "helm config: artifacts.maxBytes must be a whole number of bytes",
    );
  }
  return { maxBytes: max };
}

export function browserConfig(raw: unknown): BrowserConfig {
  const config = { ...DEFAULT_BROWSER_CONFIG };
  if (raw !== undefined) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("helm config: browser must be an object");
    }
    const given = raw as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (!(key in config)) {
        throw new Error(`helm config: unknown browser.${key}`);
      }
    }
    if (given.enabled !== undefined) {
      if (typeof given.enabled !== "boolean") {
        throw new Error("helm config: browser.enabled must be true or false");
      }
      config.enabled = given.enabled;
    }
    for (const key of ["executable", "profileDir"] as const) {
      const value = given[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`helm config: browser.${key} must be a path`);
      }
      config[key] = value;
    }
  }
  return {
    ...config,
    executable: expandHome(config.executable),
    profileDir: expandHome(config.profileDir),
  };
}

export function quietConfig(raw: unknown): QuietConfig {
  if (raw === undefined) return { ...DEFAULT_QUIET_CONFIG };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: quiet must be an object");
  }
  const given = raw as Record<string, unknown>;
  const config = { ...DEFAULT_QUIET_CONFIG };
  for (const key of Object.keys(given)) {
    if (!(key in config)) throw new Error(`helm config: unknown quiet.${key}`);
  }
  for (const key of ["graceMinutes", "lowBattery"] as const) {
    const value = given[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`helm config: quiet.${key} must be a whole number`);
    }
    config[key] = value;
  }
  for (const key of ["heavy", "light"] as const) {
    const value = given[key];
    if (value === undefined) continue;
    if (
      !Array.isArray(value) ||
      value.some((one) => typeof one !== "string" || !one.trim())
    ) {
      throw new Error(`helm config: quiet.${key} must be a list of commands`);
    }
    config[key] = value.map((one: string) => one.trim());
  }
  return config;
}

export function keepAwakeConfig(raw: unknown): KeepAwakeConfig {
  const config = { ...DEFAULT_KEEP_AWAKE_CONFIG };
  if (raw === undefined) return config;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: keepAwake must be an object");
  }
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!(key in config)) {
      throw new Error(`helm config: unknown keepAwake.${key}`);
    }
  }
  if (given.enabled !== undefined) {
    if (typeof given.enabled !== "boolean") {
      throw new Error("helm config: keepAwake.enabled must be true or false");
    }
    config.enabled = given.enabled;
  }
  for (const key of ["minPercent", "minWatts", "graceMinutes"] as const) {
    const value = given[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`helm config: keepAwake.${key} must be a whole number`);
    }
    config[key] = value;
  }
  return config;
}

export function redCiConfig(raw: unknown): RedCiConfig {
  const config: RedCiConfig = { ...DEFAULT_RED_CI_CONFIG, off: [] };
  if (raw === undefined) return config;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: redCi must be an object");
  }
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!(key in config) && key !== "tracker" && key !== "claimCheck") {
      throw new Error(`helm config: unknown redCi.${key}`);
    }
  }
  if (given.enabled !== undefined) {
    if (typeof given.enabled !== "boolean") {
      throw new Error("helm config: redCi.enabled must be true or false");
    }
    config.enabled = given.enabled;
  }
  if (given.pollMinutes !== undefined) {
    const minutes = given.pollMinutes;
    if (typeof minutes !== "number" || !(minutes >= 1 && minutes <= 1440)) {
      throw new Error("helm config: redCi.pollMinutes must be from 1 to 1440");
    }
    config.pollMinutes = minutes;
  }
  config.off = stringList(given.off, "redCi.off") ?? [];
  if (given.tracker !== undefined) {
    if (typeof given.tracker !== "string" || !given.tracker.trim()) {
      throw new Error("helm config: redCi.tracker must be words");
    }
    config.tracker = given.tracker.trim();
  }
  if (given.claimCheck !== undefined) {
    const where = "helm config: redCi.claimCheck";
    const check = given.claimCheck;
    if (typeof check !== "object" || check === null || Array.isArray(check)) {
      throw new Error(`${where} must be an object`);
    }
    const { command, cwd, ...rest } = check as Record<string, unknown>;
    const extra = Object.keys(rest)[0];
    if (extra) throw new Error(`${where}: unknown key ${extra}`);
    if (
      !Array.isArray(command) || command.length === 0 ||
      command.some((word) => typeof word !== "string")
    ) {
      throw new Error(`${where}.command must be a list of words`);
    }
    if (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim())) {
      throw new Error(`${where}.cwd must be a directory`);
    }
    config.claimCheck = {
      command: command as string[],
      ...(typeof cwd === "string" ? { cwd: expandHome(cwd.trim()) } : {}),
    };
  }
  return config;
}

export function indicatorConfig(raw: unknown): IndicatorConfig | null {
  if (raw === undefined || raw === null) return null;
  const where = "helm config: indicator";
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${where} must be an object`);
  }
  const { command, cwd, key, ...rest } = raw as Record<string, unknown>;
  for (const name of Object.keys(rest)) {
    throw new Error(`${where}: unknown key ${name}`);
  }
  if (
    !Array.isArray(command) || command.length === 0 ||
    command.some((word) => typeof word !== "string" || !word)
  ) {
    throw new Error(`${where}.command must be a list of words`);
  }
  if (
    key !== undefined && (
      !Array.isArray(key) || key.length === 0 ||
      key.some((word) => typeof word !== "string" || !word)
    )
  ) {
    throw new Error(`${where}.key must be a list of words`);
  }
  if (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim())) {
    throw new Error(`${where}.cwd must be a directory`);
  }
  const words = (list: string[]) =>
    list.map((word) => word.startsWith("~/") ? expandHome(word) : word);
  return {
    command: words(command as string[]),
    ...(key ? { key: words(key as string[]) } : {}),
    ...(typeof cwd === "string" ? { cwd: expandHome(cwd.trim()) } : {}),
  };
}

export function cpuWatchConfig(raw: unknown): CpuWatchConfig {
  const config: CpuWatchConfig = { ...DEFAULT_CPU_WATCH_CONFIG, remotes: [] };
  if (raw === undefined || raw === null) return config;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("helm config: cpuWatch must be an object");
  }
  const given = raw as Record<string, unknown>;
  for (const key of ["hotPercent", "hotMinutes"] as const) {
    const value = given[key];
    if (value === undefined) continue;
    const most = key === "hotPercent" ? 100 : 30;
    if (typeof value !== "number" || !(value > 0 && value <= most)) {
      throw new Error(
        `helm config: cpuWatch.${key} must be a number from 1 to ${most}`,
      );
    }
    config[key] = value;
  }
  if (given.remotes === undefined) return config;
  if (!Array.isArray(given.remotes)) {
    throw new Error("helm config: cpuWatch.remotes must be a list");
  }
  given.remotes.forEach((item, i) => {
    const remote = (item ?? {}) as Record<string, unknown>;
    if (
      typeof remote.name !== "string" || !remote.name.trim() ||
      typeof remote.command !== "string" || !remote.command.trim()
    ) {
      throw new Error(
        `helm config: cpuWatch.remotes[${i}] needs a name and a command`,
      );
    }
    config.remotes.push({
      name: remote.name.trim(),
      command: remote.command.trim(),
    });
  });
  return config;
}

export function watchConfig(raw: unknown): WatchConfig {
  if (raw === undefined || raw === null) return { ...DEFAULT_WATCH_CONFIG };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("helm config: lifecycleWatch must be an object");
  }
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!(key in DEFAULT_WATCH_CONFIG)) {
      throw new Error(`helm config: unknown lifecycleWatch.${key}`);
    }
  }
  const { max, tellAgent } = given;
  if (
    max !== undefined &&
    (!Number.isInteger(max) || (max as number) < 0 || (max as number) > 200)
  ) throw new Error("helm config: lifecycleWatch.max must be from 0 to 200");
  if (tellAgent !== undefined && typeof tellAgent !== "boolean") {
    throw new Error(
      "helm config: lifecycleWatch.tellAgent must be true or false",
    );
  }
  return {
    max: (max as number | undefined) ?? DEFAULT_WATCH_CONFIG.max,
    tellAgent: (tellAgent as boolean | undefined) ??
      DEFAULT_WATCH_CONFIG.tellAgent,
  };
}

function profileColors(raw: unknown): Record<string, number> | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw !== "object" || Array.isArray(raw) ||
    Object.values(raw).some((slot) =>
      !Number.isInteger(slot) || slot < 0 || slot > 7
    )
  ) {
    throw new Error(
      "helm config: profileColors must map profile names to 0 to 7",
    );
  }
  return raw as Record<string, number>;
}

function profileEmails(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw !== "object" || Array.isArray(raw) ||
    Object.values(raw).some((email) => typeof email !== "string")
  ) {
    throw new Error(
      "helm config: profileEmails must map profiles to email addresses",
    );
  }
  return raw as Record<string, string>;
}

export function limitResumeConfig(raw: unknown): LimitResumeConfig {
  const given = typeof raw === "object" && raw !== null
    ? raw as Record<string, unknown>
    : {};
  const positive = (value: unknown, fallback: number) =>
    typeof value === "number" && value > 0 ? value : fallback;
  return {
    concurrent: Math.floor(
      positive(given.concurrent, DEFAULT_LIMIT_RESUME.concurrent),
    ),
    spacingMinutes: positive(
      given.spacingMinutes,
      DEFAULT_LIMIT_RESUME.spacingMinutes,
    ),
    rankAbove: Math.floor(
      positive(given.rankAbove, DEFAULT_LIMIT_RESUME.rankAbove),
    ),
    rankerModel: typeof given.rankerModel === "string" &&
        given.rankerModel.trim()
      ? given.rankerModel.trim()
      : DEFAULT_LIMIT_RESUME.rankerModel,
  };
}

export function busConfig(raw: unknown): BusConfig {
  if (raw === undefined) return { ...DEFAULT_BUS_CONFIG };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: bus must be an object");
  }
  const given = raw as Record<string, unknown>;
  const config = { ...DEFAULT_BUS_CONFIG };
  for (const key of Object.keys(given)) {
    // Retired: the burn watch took the place of a firm cap.
    if (key === "maxLiveSessions") continue;
    if (!(key in config)) throw new Error(`helm config: unknown bus.${key}`);
  }
  for (const key of ["enabled", "nativeSubagents", "askGate"] as const) {
    if (given[key] === undefined) continue;
    if (typeof given[key] !== "boolean") {
      throw new Error(`helm config: bus.${key} must be true or false`);
    }
    config[key] = given[key];
  }
  for (
    const key of [
      "maxDepth",
      "maxLiveChildren",
      "messagesPerMinute",
      "spawnsPerHour",
      "unattendedTurns",
      "chatterRounds",
      "burnTurnsPerHour",
      "burnSpawnsPerHour",
      "burnWorking",
      "burnFiveHourPerHour",
      "burnWeeklyPerHour",
      "burnAutoFactor",
    ] as const
  ) {
    const value = given[key];
    if (value === undefined) continue;
    // A limit is never lifted by a typo: it is a whole number or an error.
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`helm config: bus.${key} must be a whole number`);
    }
    config[key] = value;
  }
  return config;
}

export function selfParkConfig(raw: unknown): SelfParkConfig {
  const config = { ...DEFAULT_SELF_PARK_CONFIG };
  if (raw === undefined) return config;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: selfPark must be an object");
  }
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!(key in config)) {
      throw new Error(`helm config: unknown selfPark.${key}`);
    }
  }
  if (given.enabled !== undefined) {
    if (typeof given.enabled !== "boolean") {
      throw new Error("helm config: selfPark.enabled must be true or false");
    }
    config.enabled = given.enabled;
  }
  if (given.judgeModel !== undefined) {
    if (typeof given.judgeModel !== "string" || !given.judgeModel.trim()) {
      throw new Error("helm config: selfPark.judgeModel must be a model name");
    }
    config.judgeModel = given.judgeModel.trim();
  }
  if (given.judgeCallsPerDay !== undefined) {
    const value = given.judgeCallsPerDay;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(
        "helm config: selfPark.judgeCallsPerDay must be a whole number",
      );
    }
    config.judgeCallsPerDay = value;
  }
  if (given.refReaders !== undefined) {
    config.refReaders = refReaders(given.refReaders);
  }
  if (given.deployTargets !== undefined) {
    config.deployTargets = deployTargets(given.deployTargets);
  }
  if (given.releaseTargets !== undefined) {
    config.releaseTargets = releaseTargets(given.releaseTargets);
  }
  return config;
}

/**
 * `selfPark.releaseTargets`: by name, a GitHub repository and, optionally,
 * globs its release tags and build assets must match, and whether a
 * prerelease counts.
 */
function releaseTargets(raw: unknown): Record<string, ReleaseTarget> {
  const where = "helm config: selfPark.releaseTargets";
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${where} must be an object of targets by name`);
  }
  const targets: Record<string, ReleaseTarget> = {};
  for (const [name, item] of Object.entries(raw)) {
    const at = `${where}.${name}`;
    if (!/^[\w.-]+$/.test(name)) {
      throw new Error(`${at}: a name is letters, digits, ".", "_" or "-"`);
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`${at} must be an object`);
    }
    const given = item as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (!["repo", "tag", "asset", "prerelease"].includes(key)) {
        throw new Error(`${at}: unknown key ${key}`);
      }
    }
    const { repo, tag, asset, prerelease } = given;
    if (typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new Error(`${at}.repo must be a GitHub owner/name`);
    }
    for (const [key, value] of [["tag", tag], ["asset", asset]] as const) {
      if (
        value !== undefined &&
        (typeof value !== "string" || !value.trim() || value.startsWith("-"))
      ) {
        throw new Error(`${at}.${key} must be a glob, such as app-*`);
      }
    }
    if (prerelease !== undefined && typeof prerelease !== "boolean") {
      throw new Error(`${at}.prerelease must be true or false`);
    }
    targets[name] = {
      repo,
      ...(typeof tag === "string" ? { tag: tag.trim() } : {}),
      ...(typeof asset === "string" ? { asset: asset.trim() } : {}),
      ...(typeof prerelease === "boolean" ? { prerelease } : {}),
    };
  }
  return targets;
}

/**
 * `selfPark.deployTargets`: by name, each a check command that names
 * `{commit}`, and its time limit, directory and not-yet exit codes.
 */
function deployTargets(raw: unknown): Record<string, DeployTarget> {
  const where = "helm config: selfPark.deployTargets";
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${where} must be an object of targets by name`);
  }
  const targets: Record<string, DeployTarget> = {};
  for (const [name, item] of Object.entries(raw)) {
    const at = `${where}.${name}`;
    if (!/^[\w.-]+$/.test(name)) {
      throw new Error(`${at}: a name is letters, digits, ".", "_" or "-"`);
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`${at} must be an object`);
    }
    const given = item as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (
        !["check", "cwd", "timeoutSeconds", "notYetExitCodes"].includes(key)
      ) {
        throw new Error(`${at}: unknown key ${key}`);
      }
    }
    const { check, cwd, timeoutSeconds, notYetExitCodes } = given;
    if (
      !Array.isArray(check) || check.length === 0 ||
      check.some((word) => typeof word !== "string" || !word)
    ) {
      throw new Error(`${at}.check must be a list of words`);
    }
    if (!check.some((word: string) => word.includes("{commit}"))) {
      throw new Error(`${at}.check must name {commit}, the commit asked about`);
    }
    if (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim())) {
      throw new Error(`${at}.cwd must be a directory`);
    }
    const timeout = timeoutSeconds ?? 60;
    if (
      typeof timeout !== "number" || !Number.isInteger(timeout) ||
      timeout < 1 || timeout > 600
    ) {
      throw new Error(`${at}.timeoutSeconds must be 1 to 600`);
    }
    const codes = notYetExitCodes ?? [1];
    if (
      !Array.isArray(codes) ||
      codes.some((code) =>
        typeof code !== "number" || !Number.isInteger(code) || code <= 0 ||
        code > 255
      )
    ) {
      throw new Error(`${at}.notYetExitCodes must be exit codes, 1 to 255`);
    }
    targets[name] = {
      check: check as string[],
      ...(typeof cwd === "string" ? { cwd: expandHome(cwd.trim()) } : {}),
      timeoutSeconds: timeout,
      notYetExitCodes: codes as number[],
    };
  }
  return targets;
}

/** `selfPark.refReaders`: each a name, a pattern, a command and a cwd. */
function refReaders(raw: unknown): RefReader[] {
  const where = "helm config: selfPark.refReaders";
  if (!Array.isArray(raw)) throw new Error(`${where} must be a list`);
  return raw.map((item, index) => {
    const at = `${where}[${index}]`;
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`${at} must be an object`);
    }
    const given = item as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (!["name", "pattern", "command", "follow", "cwd"].includes(key)) {
        throw new Error(`${at}: unknown key ${key}`);
      }
    }
    const { name, pattern, command, follow, cwd } = given;
    if (typeof name !== "string" || !name.trim()) {
      throw new Error(`${at}.name must be a name`);
    }
    if (typeof pattern !== "string" || !pattern) {
      throw new Error(`${at}.pattern must be a regular expression`);
    }
    try {
      new RegExp(pattern);
    } catch {
      throw new Error(`${at}.pattern is not a regular expression`);
    }
    if (
      !Array.isArray(command) || command.length === 0 ||
      command.some((word) => typeof word !== "string")
    ) {
      throw new Error(`${at}.command must be a list of words`);
    }
    if (
      follow !== undefined &&
      (!Array.isArray(follow) || follow.length === 0 ||
        follow.some((word) => typeof word !== "string") ||
        !follow.some((word: string) => word.includes("{ref}")))
    ) {
      throw new Error(
        `${at}.follow must be a list of words that names {ref}`,
      );
    }
    if (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim())) {
      throw new Error(`${at}.cwd must be a directory`);
    }
    return {
      name: name.trim(),
      pattern,
      command: command as string[],
      ...(follow ? { follow: follow as string[] } : {}),
      ...(typeof cwd === "string" ? { cwd: cwd.trim() } : {}),
    };
  });
}

function coordinatorConfig(raw: unknown): CoordinatorConfig {
  if (raw === undefined) return { ...DEFAULT_COORDINATOR_CONFIG };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: coordinator must be an object");
  }
  const given = raw as Record<string, unknown>;
  const config = { ...DEFAULT_COORDINATOR_CONFIG };
  for (const key of Object.keys(given)) {
    if (!(key in config)) {
      throw new Error(`helm config: unknown coordinator.${key}`);
    }
  }
  if (given.enabled !== undefined) {
    if (typeof given.enabled !== "boolean") {
      throw new Error("helm config: coordinator.enabled must be true or false");
    }
    config.enabled = given.enabled;
  }
  if (given.hotBurn !== undefined) {
    const value = given.hotBurn;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new Error(
        "helm config: coordinator.hotBurn must be a positive whole number",
      );
    }
    config.hotBurn = value;
  }
  if (given.model !== undefined) {
    if (typeof given.model !== "string" || !given.model.trim()) {
      throw new Error("helm config: coordinator.model must be a model name");
    }
    config.model = given.model.trim();
  }
  return config;
}

/** The `idleSweep` part of the config. */
export function idleSweepConfig(raw: unknown): IdleSweepConfig {
  if (raw === undefined) return { ...DEFAULT_IDLE_SWEEP_CONFIG };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: idleSweep must be an object");
  }
  const given = raw as Record<string, unknown>;
  const config = { ...DEFAULT_IDLE_SWEEP_CONFIG };
  for (const key of Object.keys(given)) {
    if (!(key in config)) {
      throw new Error(`helm config: unknown idleSweep.${key}`);
    }
  }
  if (given.enabled !== undefined) {
    if (typeof given.enabled !== "boolean") {
      throw new Error("helm config: idleSweep.enabled must be true or false");
    }
    config.enabled = given.enabled;
  }
  if (given.afterHours !== undefined) {
    const value = given.afterHours;
    if (typeof value !== "number" || !(value >= 1) || value > 24 * 90) {
      throw new Error(
        "helm config: idleSweep.afterHours must be from 1 to 2160",
      );
    }
    config.afterHours = value;
  }
  return config;
}

/**
 * The `claims` part of the config. Everything has a default, and `agents`
 * is off unless set true: helm spends no quota on claims until asked to.
 */
export function claimsConfig(raw: unknown): ClaimsConfig {
  const config: ClaimsConfig = { ...DEFAULT_CLAIMS_CONFIG };
  if (raw === undefined) return config;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: claims must be an object");
  }
  const given = raw as Record<string, unknown>;
  const values = config as unknown as Record<string, unknown>;
  const bounds: Record<string, [number, number]> = CLAIMS_CONFIG_BOUNDS;
  for (const key of Object.keys(config)) {
    const value = given[key];
    if (value === undefined) continue;
    if (typeof value !== typeof values[key]) {
      throw new Error(
        `helm config: claims.${key} must be a ${typeof values[key]}`,
      );
    }
    if (typeof value === "number") {
      const [least, most] = bounds[key];
      if (!(value >= least && value <= most)) {
        throw new Error(
          `helm config: claims.${key} must be from ${least} to ${most}`,
        );
      }
    }
    values[key] = value;
  }
  return config;
}

/**
 * Where Claude Account Handoff (`claude-desktop-switch`) keeps its settings.
 * Only its `profilePriorities` are read: configuration, not credentials.
 */
export const HANDOFF_CONFIG = join(
  homedir(),
  "Library/Application Support/Claude Account Handoff/desktop/config.json",
);

/**
 * The Claude profiles Claude Account Handoff keeps in reserve: those it gives
 * a positive priority, by their directory's name (`claude-spare` is
 * `~/.claude-spare`). None when the file is missing or unreadable.
 */
export function handoffReserves(path: string = HANDOFF_CONFIG): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Deno.readTextFileSync(path));
  } catch {
    return [];
  }
  const priorities = typeof parsed === "object" && parsed !== null &&
      !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>).profilePriorities
    : undefined;
  if (typeof priorities !== "object" || priorities === null) return [];
  return Object.entries(priorities)
    .filter(([name, priority]) =>
      typeof priority === "number" && priority > 0 && /^[\w.-]+$/.test(name)
    )
    .map(([name]) => `~/.${name}`);
}

function allowedOriginsConfig(raw: unknown): string[] {
  const list = stringList(raw, "allowedOrigins") ?? [];
  const out: string[] = [];
  for (const item of list) {
    const trimmed = item.trim();
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(
        `helm config: allowedOrigins entry "${item}" is not a valid origin`,
      );
    }
    const host = url.hostname.toLowerCase();
    const loopback = host === "127.0.0.1" || host === "localhost" ||
      host === "[::1]" || host === "::1";
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.origin !== trimmed || !loopback
    ) {
      throw new Error(
        `helm config: allowedOrigins entry "${item}" must be a loopback origin ` +
          "(e.g. http://127.0.0.1:5173)",
      );
    }
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function workspacesConfig(raw: unknown): Record<string, WorkspacePolicy> {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: workspaces must be an object");
  }
  const out: Record<string, WorkspacePolicy> = {};
  for (const [slug, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!WORKSPACE_PATTERN.test(slug)) {
      throw new Error(
        `helm config: workspaces key "${slug}" is not a valid workspace slug`,
      );
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`helm config: workspaces.${slug} must be an object`);
    }
    const given = value as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (key !== "maxWorking" && key !== "reserveHeadroom") {
        throw new Error(`helm config: unknown workspaces.${slug}.${key}`);
      }
    }
    const policy: WorkspacePolicy = {};
    if (given.maxWorking !== undefined) {
      if (
        typeof given.maxWorking !== "number" ||
        !Number.isInteger(given.maxWorking) ||
        given.maxWorking < 1
      ) {
        throw new Error(
          `helm config: workspaces.${slug}.maxWorking must be an integer >= 1`,
        );
      }
      policy.maxWorking = given.maxWorking;
    }
    if (given.reserveHeadroom !== undefined) {
      if (
        typeof given.reserveHeadroom !== "number" ||
        !Number.isFinite(given.reserveHeadroom) ||
        !(given.reserveHeadroom > 0 && given.reserveHeadroom < 1)
      ) {
        throw new Error(
          `helm config: workspaces.${slug}.reserveHeadroom must be between 0 and 1`,
        );
      }
      policy.reserveHeadroom = given.reserveHeadroom;
    }
    out[slug] = policy;
  }
  return out;
}

/** Applies defaults to a parsed config file. `baseDir` anchors `dataDir`. */
/**
 * Seconds between looks at origin's main: `upstreamCheckSeconds`, else the
 * older `upstreamFetchMinutes` in seconds, else 60.
 */
export function upstreamCheckSeconds(raw: Record<string, unknown>): number {
  const { upstreamCheckSeconds: seconds, upstreamFetchMinutes: minutes } = raw;
  if (typeof seconds === "number" && seconds >= 0) return seconds;
  if (typeof minutes === "number" && minutes >= 0) return minutes * 60;
  return 60;
}

export function resolveConfig(
  raw: Record<string, unknown>,
  baseDir: string,
  /** Claude Account Handoff's settings, read for its reserve profiles. */
  handoffConfig: string = HANDOFF_CONFIG,
  /** Where profiles are looked for when none are listed. */
  home: string = homedir(),
): HelmConfig {
  const ignore = (stringList(raw.ignoreProfiles, "ignoreProfiles") ?? []).map(
    (profile) => contractHome(expandHome(profile)),
  );
  const listed = stringList(raw.profiles, "profiles");
  const profiles = (listed ??
    discoverProfiles("claude", ["projects", "settings.json"], ignore, home))
    .map(
      contractHome,
    );
  if (profiles.length === 0) profiles.push("~/.claude");
  let defaultProfile = typeof raw.defaultProfile === "string"
    ? contractHome(expandHome(raw.defaultProfile))
    : profiles[0];
  if (listed === undefined) {
    defaultProfile = discoveredDefault(defaultProfile, profiles, "claude");
  }
  if (!profiles.includes(defaultProfile)) {
    throw new Error(
      `helm config: defaultProfile ${defaultProfile} is not in profiles`,
    );
  }
  const listedCodex = stringList(raw.codexProfiles, "codexProfiles");
  const codexProfiles = (listedCodex ??
    discoverProfiles(
      "codex",
      ["config.toml", "sessions", "history.jsonl"],
      ignore,
      home,
    ))
    .map(contractHome);
  if (codexProfiles.length === 0) codexProfiles.push("~/.codex");
  let defaultCodexProfile = typeof raw.defaultCodexProfile === "string"
    ? contractHome(expandHome(raw.defaultCodexProfile))
    : codexProfiles.includes("~/.codex")
    ? "~/.codex"
    : codexProfiles[0];
  if (listedCodex === undefined) {
    defaultCodexProfile = discoveredDefault(
      defaultCodexProfile,
      codexProfiles,
      "codex",
    );
  }
  if (!codexProfiles.includes(defaultCodexProfile)) {
    throw new Error(
      `helm config: defaultCodexProfile ${defaultCodexProfile} is not in ` +
        "codexProfiles",
    );
  }
  const dataDir = expandHome(
    typeof raw.dataDir === "string" ? raw.dataDir : "data",
  );
  const port = raw.port === undefined ? 4780 : raw.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0) {
    throw new Error("helm config: port must be a whole number");
  }
  return {
    port,
    dataDir: isAbsolute(dataDir) ? dataDir : resolve(baseDir, dataDir),
    allowedLogins: (stringList(raw.allowedLogins, "allowedLogins") ?? [])
      .map((login) => login.trim().toLowerCase()).filter(Boolean),
    allowedOrigins: allowedOriginsConfig(raw.allowedOrigins),
    workspaces: workspacesConfig(raw.workspaces),
    profiles,
    defaultProfile,
    ignoreProfiles: ignore,
    defaultMode: typeof raw.defaultMode === "string" ? raw.defaultMode : "auto",
    codexProfiles,
    defaultCodexProfile,
    reserveProfiles: [
      ...new Set([
        ...(stringList(raw.reserveProfiles, "reserveProfiles") ?? []).map(
          (profile) => contractHome(expandHome(profile)),
        ),
        ...handoffReserves(handoffConfig).filter((profile) =>
          profiles.includes(profile)
        ),
      ]),
    ],
    defaultSandbox: raw.defaultSandbox === true,
    allowBypassPermissions: raw.allowBypassPermissions === true,
    nameSessions: raw.nameSessions !== false,
    artifacts: artifactsConfig(raw.artifacts),
    keeper: raw.keeper !== false,
    suggestTemplates: raw.suggestTemplates !== false,
    claudeExecutable: typeof raw.claudeExecutable === "string"
      ? expandHome(raw.claudeExecutable)
      : null,
    codexExecutable: typeof raw.codexExecutable === "string"
      ? expandHome(raw.codexExecutable)
      : null,
    antigravityExecutable: typeof raw.antigravityExecutable === "string"
      ? expandHome(raw.antigravityExecutable)
      : null,
    idleReleaseMinutes: typeof raw.idleReleaseMinutes === "number"
      ? raw.idleReleaseMinutes
      : 30,
    backupRemote: typeof raw.backupRemote === "string" && raw.backupRemote
      ? raw.backupRemote
      : null,
    backupIntervalMinutes: typeof raw.backupIntervalMinutes === "number" &&
        raw.backupIntervalMinutes > 0
      ? raw.backupIntervalMinutes
      : 5,
    upstreamCheckSeconds: upstreamCheckSeconds(raw),
    updateAutomatically: raw.updateAutomatically === true,
    repos: reposConfig(raw.repos),
    worktreesRoot: expandHome(
      typeof raw.worktreesRoot === "string" && raw.worktreesRoot
        ? raw.worktreesRoot
        : "~/Code/worktrees",
    ),
    bus: busConfig(raw.bus),
    limitResume: limitResumeConfig(raw.limitResume),
    coordinator: coordinatorConfig(raw.coordinator),
    selfPark: selfParkConfig(raw.selfPark),
    claims: claimsConfig(raw.claims),
    topTierModels: stringList(raw.topTierModels, "topTierModels") ?? null,
    profileColors: profileColors(raw.profileColors),
    profileEmails: profileEmails(raw.profileEmails),
    instance: instanceIdentity(raw.instance, "helm config: instance"),
    lifecycle: lifecycleConfig(raw.lifecycle),
    redCi: redCiConfig(raw.redCi),
    idleSweep: idleSweepConfig(raw.idleSweep),
    quiet: quietConfig(raw.quiet),
    keepAwake: keepAwakeConfig(raw.keepAwake),
    browser: browserConfig(raw.browser),
    lifecycleWatch: watchConfig(raw.lifecycleWatch),
    cpuWatch: cpuWatchConfig(raw.cpuWatch),
    indicator: indicatorConfig(raw.indicator),
  };
}

/** The config file in use, whether or not it exists. */
export function configPath(projectDir: string): string {
  return Deno.env.get("HELM_CONFIG") ?? join(projectDir, "helm.config.json");
}

export function loadConfig(projectDir: string): HelmConfig {
  const path = configPath(projectDir);
  let raw: Record<string, unknown> = {};
  if (existsSync(path)) {
    const parsed = JSON.parse(Deno.readTextFileSync(path));
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error(`helm config: ${path} must hold a JSON object`);
    }
    raw = parsed;
  }
  return resolveConfig(raw, projectDir);
}
