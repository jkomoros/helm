/**
 * helm's configuration: one optional JSON file, `helm.config.json` beside
 * `main.ts` (or the path in `HELM_CONFIG`). Everything has a default except
 * the login allowlist, which is empty until its owner fills it in: with an
 * empty list helm serves loopback requests only.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { type BusConfig, DEFAULT_BUS_CONFIG } from "./host/bus.ts";
import {
  CLAIMS_CONFIG_BOUNDS,
  type ClaimsConfig,
  DEFAULT_CLAIMS_CONFIG,
} from "./host/claims/engine.ts";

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
   * Claude configuration directories a session may run under. Each is a
   * separate login. Found on disk (`~/.claude`, `~/.claude-*`) when omitted.
   */
  profiles: string[];
  defaultProfile: string;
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
  /** The installed Claude Code binary the Agent SDK runs. */
  claudeExecutable: string;
  /**
   * The installed Codex CLI, whose `app-server` helm drives. Found on disk
   * when omitted; null when there is none, and then Codex is not offered.
   */
  codexExecutable: string | null;
  /**
   * The installed Antigravity CLI (`agy`), whose ACP server helm drives.
   * Found on disk when omitted; null when there is none, and then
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
   * Where a repository's first linked worktree goes, as
   * `<worktreesRoot>/<repository>/<branch>`, when a new session asks for
   * one. Later ones go beside the repository's others.
   */
  worktreesRoot: string;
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

/**
 * The configuration directories named `~/.<name>` or `~/.<name>-*` that the
 * provider has used: one holding any of `marks`, not any dot-directory that
 * happens to share the prefix (`.claude-worktrees`, caches). Only names are
 * looked at; no file in them is read.
 */
function discoverProfiles(name: string, marks: string[]): string[] {
  const home = homedir();
  const found: string[] = [];
  const pattern = new RegExp(`^\\.${name}(-[\\w.-]+)?$`);
  for (const entry of Deno.readDirSync(home)) {
    if (!entry.isDirectory && !entry.isSymlink) continue;
    if (!pattern.test(entry.name)) continue;
    if (marks.some((mark) => existsSync(join(home, entry.name, mark)))) {
      found.push(`~/${entry.name}`);
    }
  }
  return found.sort();
}

function discoverClaudeExecutable(): string {
  const candidates = [
    join(homedir(), ".local/bin/claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ];
  return candidates.find((path) => existsSync(path)) ?? "claude";
}

/**
 * Where a CLI may be. helm may run under launchd with a bare PATH, so the
 * usual places are looked in by name, then PATH.
 */
function usualPlaces(name: string): string[] {
  return [
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(Deno.env.get("PATH") ?? "").split(":").filter(Boolean),
  ].map((dir) => join(dir, name));
}

function discoverAntigravityExecutable(): string | null {
  return usualPlaces("agy").find((path) => existsSync(path)) ?? null;
}

/**
 * The Codex CLI: the usual places, then each Node version nvm keeps (where
 * `npm install -g @openai/codex` puts it), newest first.
 */
function discoverCodexExecutable(): string | null {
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
  return candidates.find((path) => existsSync(path)) ?? null;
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

function busConfig(raw: unknown): BusConfig {
  if (raw === undefined) return { ...DEFAULT_BUS_CONFIG };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("helm config: bus must be an object");
  }
  const given = raw as Record<string, unknown>;
  const config = { ...DEFAULT_BUS_CONFIG };
  for (const key of Object.keys(given)) {
    if (!(key in config)) throw new Error(`helm config: unknown bus.${key}`);
  }
  for (const key of ["enabled", "nativeSubagents"] as const) {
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
      "maxLiveSessions",
      "messagesPerMinute",
      "spawnsPerHour",
      "unattendedTurns",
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
 * a positive priority, by their directory's name (`claude-other` is
 * `~/.claude-other`). None when the file is missing or unreadable.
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

/** Applies defaults to a parsed config file. `baseDir` anchors `dataDir`. */
export function resolveConfig(
  raw: Record<string, unknown>,
  baseDir: string,
  /** Claude Account Handoff's settings, read for its reserve profiles. */
  handoffConfig: string = HANDOFF_CONFIG,
): HelmConfig {
  const profiles = (stringList(raw.profiles, "profiles") ??
    discoverProfiles("claude", ["projects", "settings.json"])).map(
      contractHome,
    );
  if (profiles.length === 0) profiles.push("~/.claude");
  const defaultProfile = typeof raw.defaultProfile === "string"
    ? contractHome(raw.defaultProfile)
    : profiles[0];
  if (!profiles.includes(defaultProfile)) {
    throw new Error(
      `helm config: defaultProfile ${defaultProfile} is not in profiles`,
    );
  }
  const codexProfiles = (stringList(raw.codexProfiles, "codexProfiles") ??
    discoverProfiles("codex", ["config.toml", "sessions", "history.jsonl"]))
    .map(contractHome);
  if (codexProfiles.length === 0) codexProfiles.push("~/.codex");
  const defaultCodexProfile = typeof raw.defaultCodexProfile === "string"
    ? contractHome(raw.defaultCodexProfile)
    : codexProfiles.includes("~/.codex")
    ? "~/.codex"
    : codexProfiles[0];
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
    profiles,
    defaultProfile,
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
    claudeExecutable: typeof raw.claudeExecutable === "string"
      ? expandHome(raw.claudeExecutable)
      : discoverClaudeExecutable(),
    codexExecutable: typeof raw.codexExecutable === "string"
      ? expandHome(raw.codexExecutable)
      : discoverCodexExecutable(),
    antigravityExecutable: typeof raw.antigravityExecutable === "string"
      ? expandHome(raw.antigravityExecutable)
      : discoverAntigravityExecutable(),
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
    updateAutomatically: raw.updateAutomatically === true,
    worktreesRoot: expandHome(
      typeof raw.worktreesRoot === "string" && raw.worktreesRoot
        ? raw.worktreesRoot
        : "~/Code/worktrees",
    ),
    bus: busConfig(raw.bus),
    claims: claimsConfig(raw.claims),
    topTierModels: stringList(raw.topTierModels, "topTierModels") ?? null,
    profileColors: profileColors(raw.profileColors),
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
