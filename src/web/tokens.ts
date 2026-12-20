/**
 * Scoped workspace API tokens for `/api/v1` clients (other local tools,
 * orchestrators, or custom UIs on top of helm).
 *
 * Tokens live in `<dataDir>/tokens.json` (mode 0600) — NEVER in SQLite,
 * because `src/backup/export.ts` backs up every SQLite table automatically,
 * and `/tokens.json` is excluded from backups alongside `/local-key`.
 *
 * Security baseline (CNSA 2.0): tokens are 256 bits of CSPRNG entropy,
 * hashed at rest with SHA-384 (FIPS 180-4) and verified in constant time
 * via `keyMatches`. The plaintext secret is returned once on creation and
 * never stored.
 */

import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { WORKSPACE_PATTERN } from "../host/types.ts";
import { keyMatches } from "../shared/keys.ts";

export const TOKENS_FILE = "tokens.json";
export const TOKEN_PREFIX = "helm_tok_";

export const TOKEN_SCOPES = [
  "read",
  "sessions:write",
  "needs:resolve",
  "admin",
] as const;

export type TokenScope = (typeof TOKEN_SCOPES)[number];

export interface TokenRecord {
  id: string;
  name: string;
  /** Hex-encoded SHA-384 digest (96 lowercase hex chars) of the plaintext token. */
  hash: string;
  /** Workspace slug (`WORKSPACE_PATTERN`) or `"*"` for all workspaces. */
  workspace: string;
  scopes: TokenScope[];
  createdAt: string;
  revokedAt?: string;
  /**
   * The directories the token may start a session in, or move one to: real
   * absolute paths, each standing for itself and everything under it. Empty,
   * it starts none. Left out in a record written before tokens were
   * confined, which starts none either until `confine` names some.
   */
  dirs?: string[];
  /**
   * The widest mode the token may start a session in or set, as a width on
   * the providers' shared scale (`TOKEN_MODE_CEILINGS`). Left out,
   * `DEFAULT_MODE_CEILING`.
   */
  modeCeiling?: number;
}

/**
 * The names a mode ceiling goes by, with the width each stands for on the
 * scale of `PROVIDERS` in `src/host/providers.ts`: a token's mode may be no
 * wider than its ceiling, whatever the provider calls its modes.
 */
export const TOKEN_MODE_CEILINGS = {
  plan: 0,
  ask: 1,
  edits: 2,
  auto: 3,
  bypass: 4,
} as const;

export type TokenModeCeiling = keyof typeof TOKEN_MODE_CEILINGS;

/** The ceiling of a token minted without one: it asks before it acts. */
export const DEFAULT_MODE_CEILING = TOKEN_MODE_CEILINGS.ask;

/** How a ceiling's width is named to the user. */
export function modeCeilingName(width: number): string {
  return Object.entries(TOKEN_MODE_CEILINGS).find(([, w]) => w === width)
    ?.[0] ?? String(width);
}

function validModeCeiling(value: unknown): value is number {
  return typeof value === "number" &&
    (Object.values(TOKEN_MODE_CEILINGS) as number[]).includes(value);
}

/** Whether a real path is one of `dirs`, or under one. */
export function insideDirs(dirs: readonly string[], real: string): boolean {
  return dirs.some((dir) =>
    real === dir || real.startsWith(dir.endsWith(sep) ? dir : dir + sep)
  );
}

/**
 * The real paths of the directories a token is given, which must exist:
 * symlinks resolved now, so that what is compared later is what the user
 * named, not what a link points at then.
 */
export function realDirs(named: readonly string[]): string[] {
  const out: string[] = [];
  for (const one of named) {
    if (!isAbsolute(one)) {
      throw new Error(`"${one}" is not an absolute directory.`);
    }
    let real: string;
    try {
      real = Deno.realPathSync(one);
      if (!Deno.statSync(real).isDirectory) throw new Error("not a directory");
    } catch {
      throw new Error(`"${one}" is not a directory.`);
    }
    if (!out.includes(real)) out.push(real);
  }
  return out;
}

/**
 * Whether a token is one written before tokens were confined, that could
 * start sessions then and cannot now: it is named to the user at startup
 * and in `deno task token list`.
 */
export function predatesConfinement(record: TokenSummary): boolean {
  return record.dirs === undefined && !record.revokedAt &&
    record.scopes.some((s) => s === "sessions:write" || s === "admin");
}

/** Public view of a token record, safe to list without its digest. */
export type TokenSummary = Omit<TokenRecord, "hash">;

export interface MintedToken {
  /** Plaintext token — shown once to the caller, never stored. */
  token: string;
  record: TokenSummary;
}

export interface CreateTokenOptions {
  name: string;
  workspace: string;
  scopes: readonly TokenScope[];
  /** Directories it may start sessions in. Left out, none. */
  dirs?: readonly string[];
  /** A width of `TOKEN_MODE_CEILINGS`. Left out, `DEFAULT_MODE_CEILING`. */
  modeCeiling?: number;
  now?: () => Date;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** SHA-384 hex digest of a plaintext token (CNSA 2.0 compliant). */
export async function hashToken(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-384", bytes);
  return toHex(new Uint8Array(digest));
}

export function validTokenWorkspace(workspace: string): boolean {
  return workspace === "*" || WORKSPACE_PATTERN.test(workspace);
}

export function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === "string" &&
    (TOKEN_SCOPES as readonly string[]).includes(value);
}

function summarize(record: TokenRecord): TokenSummary {
  const { hash: _hash, ...rest } = record;
  return rest;
}

interface StoredFile {
  version: 1;
  tokens: TokenRecord[];
}

/**
 * Disk-backed store of SHA-384 hashed API tokens.
 *
 * Automatically reloads from disk when `tokens.json`'s mtime changes, so
 * tokens minted or revoked via `deno task token` take effect immediately
 * without restarting helm.
 */
export class TokenStore {
  readonly path: string;
  #records: TokenRecord[] = [];
  #mtimeMs: number | null = null;

  constructor(dataDirOrPath: string, options: { isFilePath?: boolean } = {}) {
    this.path = options.isFilePath
      ? dataDirOrPath
      : join(dataDirOrPath, TOKENS_FILE);
    this.#reloadIfChanged();
  }

  #reloadIfChanged(): void {
    if (!existsSync(this.path)) {
      if (this.#mtimeMs !== null) {
        this.#records = [];
        this.#mtimeMs = null;
      }
      return;
    }
    let mtimeMs: number;
    try {
      const stat = Deno.statSync(this.path);
      mtimeMs = stat.mtime?.getTime() ?? 0;
    } catch {
      return;
    }
    if (this.#mtimeMs !== null && mtimeMs === this.#mtimeMs) return;
    try {
      const raw = JSON.parse(Deno.readTextFileSync(this.path)) as Partial<
        StoredFile
      >;
      const list = Array.isArray(raw.tokens) ? raw.tokens : [];
      this.#records = list.filter((rec): rec is TokenRecord =>
        typeof rec === "object" && rec !== null &&
        typeof rec.id === "string" &&
        typeof rec.name === "string" &&
        typeof rec.hash === "string" &&
        /^[0-9a-f]{96}$/.test(rec.hash) &&
        typeof rec.workspace === "string" &&
        validTokenWorkspace(rec.workspace) &&
        Array.isArray(rec.scopes) &&
        rec.scopes.every(isTokenScope) &&
        typeof rec.createdAt === "string" &&
        // A record whose confinement cannot be read is no token at all:
        // never one read as unconfined.
        (rec.dirs === undefined ||
          (Array.isArray(rec.dirs) &&
            rec.dirs.every((d) => typeof d === "string" && isAbsolute(d)))) &&
        (rec.modeCeiling === undefined || validModeCeiling(rec.modeCeiling))
      );
      this.#mtimeMs = mtimeMs;
    } catch {
      // Malformed file: fail closed with empty token list.
      this.#records = [];
      this.#mtimeMs = mtimeMs;
    }
  }

  #save(): void {
    Deno.mkdirSync(dirname(this.path), { recursive: true });
    const payload: StoredFile = { version: 1, tokens: this.#records };
    const text = `${JSON.stringify(payload, null, 2)}\n`;
    const tmp = `${this.path}.tmp.${crypto.randomUUID()}`;
    Deno.writeTextFileSync(tmp, text, { mode: 0o600 });
    Deno.chmodSync(tmp, 0o600);
    Deno.renameSync(tmp, this.path);
    try {
      this.#mtimeMs = Deno.statSync(this.path).mtime?.getTime() ?? Date.now();
    } catch {
      this.#mtimeMs = null;
    }
  }

  /** Mints a new token, persists only its SHA-384 digest, and returns the secret once. */
  async create(options: CreateTokenOptions): Promise<MintedToken> {
    this.#reloadIfChanged();
    const name = options.name.trim();
    if (!name || name.length > 80) {
      throw new Error("Token name must be 1 to 80 characters.");
    }
    if (!validTokenWorkspace(options.workspace)) {
      throw new Error(
        `Invalid token workspace "${options.workspace}": must be "*" or ` +
          "lowercase letters, digits, hyphens, and underscores (1-64 chars).",
      );
    }
    const scopes = [...new Set(options.scopes)];
    if (scopes.length === 0 || !scopes.every(isTokenScope)) {
      throw new Error(
        `Token scopes must be one or more of: ${TOKEN_SCOPES.join(", ")}.`,
      );
    }
    const { dirs, modeCeiling } = this.#confinement(options, scopes);
    const secret = `${TOKEN_PREFIX}${
      toHex(crypto.getRandomValues(new Uint8Array(32)))
    }`;
    const id = `tok_${toHex(crypto.getRandomValues(new Uint8Array(6)))}`;
    const hash = await hashToken(secret);
    const record: TokenRecord = {
      id,
      name,
      hash,
      workspace: options.workspace,
      scopes,
      createdAt: (options.now?.() ?? new Date()).toISOString(),
      dirs,
      modeCeiling,
    };
    this.#records.push(record);
    this.#save();
    return { token: secret, record: summarize(record) };
  }

  /** What a token is confined to, checked: real directories and a ceiling. */
  #confinement(
    options: { dirs?: readonly string[]; modeCeiling?: number },
    scopes: readonly TokenScope[],
  ): { dirs: string[]; modeCeiling: number } {
    const modeCeiling = options.modeCeiling ?? DEFAULT_MODE_CEILING;
    if (!validModeCeiling(modeCeiling)) {
      throw new Error(
        `Mode ceiling must be one of: ${
          Object.keys(TOKEN_MODE_CEILINGS).join(", ")
        }.`,
      );
    }
    if (
      modeCeiling === TOKEN_MODE_CEILINGS.bypass && !scopes.includes("admin")
    ) {
      throw new Error(
        'Only a token with scope "admin" may have ceiling bypass.',
      );
    }
    return { dirs: realDirs(options.dirs ?? []), modeCeiling };
  }

  /**
   * Sets where an existing token may start sessions, and its mode ceiling,
   * in place of what it had: how a token minted before confinement is given
   * its directories without a new secret. Returns null if there is no such
   * active token.
   */
  confine(
    id: string,
    options: { dirs: readonly string[]; modeCeiling?: number },
  ): TokenSummary | null {
    this.#reloadIfChanged();
    const record = this.#records.find((r) => r.id === id);
    if (!record || record.revokedAt) return null;
    const { dirs, modeCeiling } = this.#confinement({
      dirs: options.dirs,
      modeCeiling: options.modeCeiling ?? record.modeCeiling,
    }, record.scopes);
    record.dirs = dirs;
    record.modeCeiling = modeCeiling;
    this.#save();
    return summarize(record);
  }

  /** Lists all tokens (without digests). */
  list(): TokenSummary[] {
    this.#reloadIfChanged();
    return this.#records.map(summarize);
  }

  /** Revokes a token by id. Returns true if it existed and was active. */
  revoke(id: string, now: () => Date = () => new Date()): boolean {
    this.#reloadIfChanged();
    const record = this.#records.find((r) => r.id === id);
    if (!record || record.revokedAt) return false;
    record.revokedAt = now().toISOString();
    this.#save();
    return true;
  }

  /**
   * Verifies a plaintext token against active stored digests in constant time.
   * Returns its summary on match, or null if unknown or revoked.
   */
  async verify(token: string | null | undefined): Promise<TokenSummary | null> {
    if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
    this.#reloadIfChanged();
    const candidate = await hashToken(token);
    let matched: TokenRecord | null = null;
    for (const record of this.#records) {
      if (record.revokedAt) continue;
      if (keyMatches(candidate, record.hash)) {
        matched = record;
      }
    }
    return matched ? summarize(matched) : null;
  }
}
