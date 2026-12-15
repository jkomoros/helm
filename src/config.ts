/**
 * helm's configuration: one optional JSON file, `helm.config.json` beside
 * `main.ts` (or the path in `HELM_CONFIG`). Everything has a default except
 * the login allowlist, which is empty until its owner fills it in: with an
 * empty list helm serves loopback requests only.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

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
  defaultMode: string;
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
  /** The installed Claude Code binary the Agent SDK runs. */
  claudeExecutable: string;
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
   * Restart onto new code as soon as no session is working, without a human
   * pressing Update. Off until a reload is known to lose nothing.
   */
  updateAutomatically: boolean;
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

function discoverProfiles(): string[] {
  const home = homedir();
  const found: string[] = [];
  for (const entry of Deno.readDirSync(home)) {
    if (!entry.isDirectory && !entry.isSymlink) continue;
    if (entry.name === ".claude" || /^\.claude-[\w.-]+$/.test(entry.name)) {
      // A profile is a directory Claude Code has used, not any dot-directory
      // that happens to share the prefix (`.claude-worktrees`, caches).
      const used = existsSync(join(home, entry.name, "projects")) ||
        existsSync(join(home, entry.name, "settings.json"));
      if (used) found.push(`~/${entry.name}`);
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

function stringList(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) || value.some((item) => typeof item !== "string")
  ) {
    throw new Error(`helm config: ${name} must be a list of strings`);
  }
  return value as string[];
}

/** Applies defaults to a parsed config file. `baseDir` anchors `dataDir`. */
export function resolveConfig(
  raw: Record<string, unknown>,
  baseDir: string,
): HelmConfig {
  const profiles = (stringList(raw.profiles, "profiles") ?? discoverProfiles())
    .map(contractHome);
  if (profiles.length === 0) profiles.push("~/.claude");
  const defaultProfile = typeof raw.defaultProfile === "string"
    ? contractHome(raw.defaultProfile)
    : profiles[0];
  if (!profiles.includes(defaultProfile)) {
    throw new Error(
      `helm config: defaultProfile ${defaultProfile} is not in profiles`,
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
    defaultSandbox: raw.defaultSandbox === true,
    allowBypassPermissions: raw.allowBypassPermissions === true,
    claudeExecutable: typeof raw.claudeExecutable === "string"
      ? expandHome(raw.claudeExecutable)
      : discoverClaudeExecutable(),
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
