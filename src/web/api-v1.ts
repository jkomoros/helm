/**
 * Versioned public API (`/api/v1`) for external orchestrators, tools, and
 * custom UIs running on top of helm.
 *
 * Reaches the host strictly through `HostApi` (same layering invariant as
 * `src/web/server.ts`). Every request has already passed `authorize()` in
 * `server.ts` (loopback or allowlisted Tailscale login).
 */

import {
  API_V1_VERSION,
  type ApiV1Channel,
  type ApiV1ClientMessage,
  type ApiV1EventsResponse,
  type ApiV1HomesResponse,
  type ApiV1Info,
  type ApiV1NeedsResponse,
  type ApiV1OverviewResponse,
  type ApiV1Pool,
  type ApiV1ReceiptResponse,
  type ApiV1ResolveNeedRequest,
  type ApiV1ResolveNeedResponse,
  type ApiV1Scope,
  type ApiV1ServerMessage,
  type ApiV1SessionResponse,
  type ApiV1SessionsResponse,
  type ApiV1StartSessionRequest,
  type ProfileLoad,
  type WorkspaceLoad,
} from "../api/types.ts";
import {
  type Command,
  DEFAULT_WORKSPACE,
  type HostApi,
  type HostNotification,
  type NeedItem,
  PROVIDER_IDS,
  type ProviderId,
  type Receipt,
  type SessionFilter,
  type SessionRecord,
  TOKEN_ISSUER_PREFIX,
  WORKSPACE_PATTERN,
  workspaceOf,
} from "../host/types.ts";
import {
  API_V1_PROTOCOL,
  bearerToken,
  KEY_HEADER,
  keyMatches,
  originAllowed,
  socketKey,
  socketToken,
} from "./auth.ts";
import { PROVIDERS } from "../host/providers.ts";
import { DECLINED_CONFIG_TEXT } from "../shared/config-change.ts";
import { DECLINED_HAND_OVER_TEXT } from "../shared/browser-hand-over.ts";
import {
  DEFAULT_MODE_CEILING,
  insideDirs,
  modeCeilingName,
  TOKEN_SCOPES,
  type TokenStore,
} from "./tokens.ts";

const MAX_BUFFERED_BYTES = 8_000_000;
const MAX_BODY_BYTES = 1_048_576;
/** The longest a change to needs or the pool waits, gathered with any after. */
const PUSH_COALESCE_MS = 100;
const DEFAULT_EVENTS_LIMIT = 200;
const MAX_EVENTS_LIMIT = 500;
const VALID_CHANNELS = new Set<ApiV1Channel>(["sessions", "needs", "pool"]);

export interface ApiV1Options {
  host: HostApi;
  version: () => string;
  localKey?: string;
  tokens?: TokenStore;
  allowedOrigins?: readonly string[];
}

interface Principal {
  kind: "admin" | "token";
  workspace: string;
  scopes: ApiV1Scope[];
  /**
   * A token's is `token:<id>`: an outside program, which the host never
   * takes for the user. The user's own page issues as their login or `local`.
   */
  issuedBy: string;
  /** The token's name, for the host to show beside what it sent. */
  issuerName?: string;
  /**
   * Where a token may put a session and how wide it may make one. Scope
   * says which commands a token may send; this says where and how far, and
   * no scope lifts it, `admin` included. Left out for the user's own page
   * and the local key, which are not tokens and are not confined.
   */
  confine?: {
    /** Real directories; null for a record that predates confinement. */
    dirs: readonly string[] | null;
    /** The widest mode's width, on the scale of `PROVIDERS`. */
    modeCeiling: number;
  };
}

/** How wide a provider's mode is; one helm does not know is the widest. */
function widthOf(provider: ProviderId, mode: string): number {
  return PROVIDERS[provider]?.modes[mode]?.width ?? 99;
}

interface ApiConnection {
  socket: WebSocket;
  principal: Principal;
  channels: Set<ApiV1Channel>;
  /** Per-session stream subscriptions (already workspace-checked). */
  subscriptions: Map<string, Set<"events" | "overview">>;
  lastNeedsJson: string;
  lastPoolJson: string;
}

function hasScope(principal: Principal, scope: ApiV1Scope): boolean {
  return principal.scopes.includes("admin") || principal.scopes.includes(scope);
}

function workspaceMatches(principal: Principal, workspace: string): boolean {
  return principal.workspace === "*" || principal.workspace === workspace;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Builds the shared cross-workspace pool summary without leaking other workspaces' details. */
export function buildPoolSummary(host: HostApi): ApiV1Pool {
  const desc = host.describe();
  const sessions = host.listSessions();
  const byWorkspace = new Map<string, WorkspaceLoad>();
  const byProfile: Record<string, ProfileLoad> = {};

  for (const session of sessions) {
    if (session.archived || session.role === "claims") continue;
    const ws = workspaceOf(session);
    const load = byWorkspace.get(ws) ?? {
      workspace: ws,
      working: 0,
      waiting: 0,
      listening: 0,
      idle: 0,
      error: 0,
      total: 0,
    };
    load.total++;
    if (session.status === "working") load.working++;
    else if (session.status === "waiting") load.waiting++;
    else if (session.status === "listening") load.listening++;
    else if (session.status === "idle") load.idle++;
    else if (session.status === "error") load.error++;
    byWorkspace.set(ws, load);

    const prof = byProfile[session.profile] ?? {
      working: 0,
      waiting: 0,
      listening: 0,
      total: 0,
    };
    prof.total++;
    if (session.status === "working") prof.working++;
    else if (session.status === "waiting") prof.waiting++;
    else if (session.status === "listening") prof.listening++;
    byProfile[session.profile] = prof;
  }

  for (const [slug, policy] of Object.entries(desc.workspaces ?? {})) {
    const existing = byWorkspace.get(slug);
    if (existing) {
      existing.policy = policy;
    } else {
      byWorkspace.set(slug, {
        workspace: slug,
        working: 0,
        waiting: 0,
        listening: 0,
        idle: 0,
        error: 0,
        total: 0,
        policy,
      });
    }
  }

  const workspaces = [...byWorkspace.values()].sort((a, b) =>
    a.workspace.localeCompare(b.workspace)
  );

  const paused = desc.providers.flatMap((p) => p.pausedProfiles ?? []);
  const reserveProfiles = desc.providers.flatMap((p) => p.reserveProfiles);

  return {
    v: API_V1_VERSION,
    providers: desc.providers,
    accounts: desc.accounts,
    signedOut: desc.signedOut,
    paused,
    reserveProfiles,
    limits: host.limits(),
    quiet: desc.quiet,
    workspaces,
    byProfile,
  };
}

export function createApiV1Handler(options: ApiV1Options) {
  const { host, tokens, localKey } = options;
  const allowedOrigins = options.allowedOrigins ?? [];
  const connections = new Set<ApiConnection>();

  const send = (conn: ApiConnection, message: ApiV1ServerMessage) => {
    if (conn.socket.readyState !== WebSocket.OPEN) return;
    if (conn.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      conn.socket.close(1013, "too far behind");
      return;
    }
    conn.socket.send(JSON.stringify(message));
  };

  const filterFor = (principal: Principal): SessionFilter | undefined =>
    principal.workspace === "*"
      ? undefined
      : { workspace: principal.workspace };

  const pushNeeds = (conn: ApiConnection) => {
    if (!conn.channels.has("needs")) return;
    const needs = host.needs(filterFor(conn.principal));
    const json = JSON.stringify(needs);
    if (json === conn.lastNeedsJson) return;
    conn.lastNeedsJson = json;
    send(conn, { v: API_V1_VERSION, type: "needs", needs });
  };

  const pushPool = () => {
    let pool: ApiV1Pool | null = null;
    let json = "";
    for (const conn of connections) {
      if (!conn.channels.has("pool")) continue;
      if (!pool) {
        pool = buildPoolSummary(host);
        json = JSON.stringify(pool);
      }
      if (json === conn.lastPoolJson) continue;
      conn.lastPoolJson = json;
      send(conn, { v: API_V1_VERSION, type: "pool", pool });
    }
  };

  // Needs and the pool are worked out from every session helm has, so they
  // are sent at most once per PUSH_COALESCE_MS, not on each notification: a
  // busy helm notifies many times a second, and working them out each time
  // held the event loop (docs/perf.md, 2026-12-25).
  let pushTimer: ReturnType<typeof setTimeout> | undefined;
  const owed = { needs: new Set<ApiConnection>(), pool: false };
  const flushPushes = () => {
    pushTimer = undefined;
    const needs = [...owed.needs];
    owed.needs.clear();
    for (const conn of needs) if (connections.has(conn)) pushNeeds(conn);
    if (owed.pool) {
      owed.pool = false;
      pushPool();
    }
  };
  const pushSoon = (conn: ApiConnection | "pool") => {
    if (conn === "pool") owed.pool = true;
    else owed.needs.add(conn);
    pushTimer ??= setTimeout(flushPushes, PUSH_COALESCE_MS);
  };

  const onNotification = (notification: HostNotification) => {
    if (connections.size === 0) return;
    if (notification.type === "event") {
      const sessionId = notification.event.sessionId;
      for (const conn of connections) {
        const streams = conn.subscriptions.get(sessionId);
        if (streams?.has("events")) {
          send(conn, {
            v: API_V1_VERSION,
            type: "event",
            sessionId,
            event: notification.event,
          });
        }
      }
      return;
    }
    if (notification.type === "overview") {
      for (const conn of connections) {
        for (const sessionId of notification.sessionIds) {
          const streams = conn.subscriptions.get(sessionId);
          if (!streams?.has("overview")) continue;
          const overview = host.sessionOverview(sessionId);
          if (overview) {
            send(conn, {
              v: API_V1_VERSION,
              type: "overview",
              sessionId,
              overview,
            });
          }
        }
      }
      return;
    }
    if (notification.type === "session") {
      const ws = workspaceOf(notification.session);
      for (const conn of connections) {
        if (!workspaceMatches(conn.principal, ws)) continue;
        if (conn.channels.has("sessions")) {
          send(conn, {
            v: API_V1_VERSION,
            type: "session",
            session: notification.session,
          });
        }
        pushSoon(conn);
      }
      pushSoon("pool");
      return;
    }
    if (notification.type === "held" || notification.type === "panels") {
      for (const conn of connections) pushSoon(conn);
      return;
    }
    if (
      notification.type === "limits" ||
      notification.type === "account" ||
      notification.type === "login" ||
      notification.type === "paused" ||
      notification.type === "quiet"
    ) {
      pushSoon("pool");
    }
  };

  const unsubscribe = host.subscribe(onNotification);

  const responseHeaders = (
    origin: string | null,
    crossOrigin: boolean,
  ): Headers => {
    const h = new Headers({
      "content-type": "application/json; charset=utf-8",
      "x-helm-api-version": String(API_V1_VERSION),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    if (origin && crossOrigin) {
      h.set("access-control-allow-origin", origin);
      h.set("vary", "Origin");
    }
    return h;
  };

  const json = (
    body: unknown,
    status: number,
    origin: string | null,
    crossOrigin: boolean,
  ): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: responseHeaders(origin, crossOrigin),
    });

  const err = (
    status: number,
    code: string,
    message: string,
    origin: string | null,
    crossOrigin: boolean,
  ): Response =>
    json(
      { v: API_V1_VERSION, error: { code, message } },
      status,
      origin,
      crossOrigin,
    );

  async function authenticate(
    request: Request,
    authUser: string,
    isWs: boolean,
    crossOrigin: boolean,
  ): Promise<
    | { ok: true; principal: Principal }
    | { ok: false; status: number; code: string; message: string }
  > {
    const presented = isWs
      ? socketToken(request.headers) ?? bearerToken(request.headers)
      : bearerToken(request.headers);

    if (presented !== null) {
      if (!tokens) {
        return {
          ok: false,
          status: 401,
          code: "invalid-token",
          message: "API tokens are not enabled on this server.",
        };
      }
      const summary = await tokens.verify(presented);
      if (!summary) {
        return {
          ok: false,
          status: 401,
          code: "invalid-token",
          message: "The API token is invalid or revoked.",
        };
      }
      return {
        ok: true,
        principal: {
          kind: "token",
          workspace: summary.workspace,
          scopes: [...summary.scopes],
          issuedBy: `${TOKEN_ISSUER_PREFIX}${summary.id}`,
          issuerName: summary.name,
          confine: {
            dirs: summary.dirs ?? null,
            modeCeiling: summary.modeCeiling ?? DEFAULT_MODE_CEILING,
          },
        },
      };
    }

    if (crossOrigin) {
      return {
        ok: false,
        status: 401,
        code: "token-required",
        message: "Cross-origin /api/v1 requests require a scoped API token.",
      };
    }

    if (authUser !== "local") {
      return {
        ok: true,
        principal: {
          kind: "admin",
          workspace: "*",
          scopes: [...TOKEN_SCOPES],
          issuedBy: authUser,
        },
      };
    }

    if (localKey !== undefined) {
      const candidate = isWs
        ? socketKey(request.headers) ?? request.headers.get(KEY_HEADER)
        : request.headers.get(KEY_HEADER);
      if (!keyMatches(candidate, localKey)) {
        return {
          ok: false,
          status: 401,
          code: "unauthorized",
          message: "Present a Bearer API token or X-Helm-Key.",
        };
      }
    }

    return {
      ok: true,
      principal: {
        kind: "admin",
        workspace: "*",
        scopes: [...TOKEN_SCOPES],
        issuedBy: "local",
      },
    };
  }

  type Refusal = { ok: false; code: string; message: string };

  /**
   * The directory a principal may put a session in: for a token, the real
   * path of the one it named (symlinks and `..` resolved), which must be
   * inside a directory the token was given, or be a linked worktree of a
   * repository that is: helm makes those beside the repository, not in it.
   * One answer whether the directory is missing or out of bounds, so that a
   * token cannot learn what is on the machine by asking.
   */
  function directoryFor(
    principal: Principal,
    named: string,
  ): { ok: true; cwd: string } | Refusal {
    const confine = principal.confine;
    if (!confine) return { ok: true, cwd: named };
    if (confine.dirs === null) {
      return {
        ok: false,
        code: "token-unconfined",
        message:
          "This token was minted before tokens were confined to directories, " +
          "and can no longer start or move a session. Name its directories " +
          "with `deno task token confine <token-id> --dir <path>`.",
      };
    }
    const info = host.directoryInfo(named);
    const allowed = info !== undefined &&
      (insideDirs(confine.dirs, info.dir) ||
        (info.linkedWorktree && info.repoRoot !== null &&
          insideDirs(confine.dirs, info.repoRoot)));
    if (!info || !allowed) {
      return {
        ok: false,
        code: "directory-forbidden",
        message: confine.dirs.length === 0
          ? "This token was given no directories to start sessions in " +
            "(`deno task token confine <token-id> --dir <path>`)."
          : "cwd is not a directory inside those this token may start " +
            "sessions in.",
      };
    }
    return { ok: true, cwd: info.dir };
  }

  /**
   * The mode a principal may give a session on `provider`. A token's is no
   * wider than its ceiling: one it asks for that is wider is refused, and
   * where it asks for none it gets helm's usual mode if that fits, else the
   * widest of the provider's that does.
   */
  function modeFor(
    principal: Principal,
    provider: ProviderId,
    wanted: string | undefined,
  ): { ok: true; mode: string | undefined } | Refusal {
    const confine = principal.confine;
    if (!confine) return { ok: true, mode: wanted };
    const ceiling = confine.modeCeiling;
    const refusal = (mode: string): Refusal => ({
      ok: false,
      code: "mode-forbidden",
      message: `Mode ${mode} is wider than this token's ceiling (${
        modeCeilingName(ceiling)
      }).`,
    });
    if (wanted !== undefined) {
      return widthOf(provider, wanted) <= ceiling
        ? { ok: true, mode: wanted }
        : refusal(wanted);
    }
    const described = host.describe().providers.find((p) => p.id === provider);
    if (!described) return { ok: true, mode: undefined };
    if (widthOf(provider, described.defaultMode) <= ceiling) {
      return { ok: true, mode: described.defaultMode };
    }
    const fitting = described.modes.map((m) => m.id)
      .filter((id) => widthOf(provider, id) <= ceiling)
      .sort((a, b) => widthOf(provider, b) - widthOf(provider, a))[0];
    return fitting !== undefined
      ? { ok: true, mode: fitting }
      : refusal(described.defaultMode);
  }

  /**
   * Whether a token may move a session to another provider: the mode it
   * would arrive in there (`#modeAcross` in the host) must be within the
   * token's ceiling too.
   */
  function arrivalFor(
    principal: Principal,
    session: SessionRecord,
    to: ProviderId,
  ): { ok: true } | Refusal {
    const confine = principal.confine;
    if (!confine || to === session.provider) return { ok: true };
    const { arrival } = PROVIDERS[to];
    const width = widthOf(session.provider, session.mode);
    const usual = host.describe().providers.find((p) => p.id === to)
      ?.defaultMode;
    const candidates = width <= 1
      ? [arrival.asking]
      : width === 2
      ? [arrival.edits]
      : [arrival.wide, ...(usual !== undefined ? [usual] : [])];
    const widest = Math.max(...candidates.map((m) => widthOf(to, m)));
    return widest <= confine.modeCeiling ? { ok: true } : {
      ok: false,
      code: "mode-forbidden",
      message: `Moved to ${to}, the session's mode would be wider than ` +
        `this token's ceiling (${modeCeilingName(confine.modeCeiling)}).`,
    };
  }

  async function readJsonBody(
    request: Request,
  ): Promise<
    { ok: true; body: Record<string, unknown> } | {
      ok: false;
      status: number;
      code: string;
      message: string;
    }
  > {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        code: "body-too-large",
        message: "Request body exceeds 1 MiB.",
      };
    }
    if (raw.trim() === "") return { ok: true, body: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        ok: false,
        status: 400,
        code: "bad-json",
        message: "Request body must be valid JSON.",
      };
    }
    if (!isRecord(parsed)) {
      return {
        ok: false,
        status: 400,
        code: "bad-body",
        message: "Request body must be a JSON object.",
      };
    }
    return { ok: true, body: parsed };
  }

  function findSessionInScope(
    principal: Principal,
    sessionId: string,
  ): SessionRecord | undefined {
    return host.listSessions(filterFor(principal)).find((s) =>
      s.id === sessionId
    );
  }

  /** Runs a command, a token's with its name beside its issuer. */
  function execute(principal: Principal, command: Command): Promise<Receipt> {
    return host.execute(
      principal.issuerName === undefined
        ? command
        : { ...command, issuerName: principal.issuerName },
    );
  }

  function commandIdOf(
    request: Request,
    body: Record<string, unknown>,
  ): string {
    if (typeof body.commandId === "string" && body.commandId.trim()) {
      return body.commandId.trim().slice(0, 128);
    }
    const header = request.headers.get("idempotency-key");
    if (header && header.trim()) return header.trim().slice(0, 128);
    return crypto.randomUUID();
  }

  function receiptStatus(receipt: Receipt, acceptedStatus = 200): number {
    if (receipt.status === "succeeded" || receipt.status === "in-flight") {
      return acceptedStatus;
    }
    const code = receipt.error?.code;
    if (
      code === "workspace-busy" ||
      code === "workspace-headroom" ||
      code === "busy" ||
      code === "already-running"
    ) {
      return 409;
    }
    // A gate that asks for the user: a token is an outside program.
    if (code === "not-the-user" || code === "not-human") return 403;
    return 400;
  }

  function buildResolveCommand(
    need: NeedItem,
    body: ApiV1ResolveNeedRequest,
    id: string,
    issuedBy: string,
  ): { ok: true; command: Command } | {
    ok: false;
    code: string;
    message: string;
  } {
    const action = body.action;
    const text = typeof body.text === "string" ? body.text : undefined;
    const data = need.data ?? {};

    switch (need.kind) {
      case "held": {
        if (action !== "allow" && action !== "deny") {
          return {
            ok: false,
            code: "bad-action",
            message: 'Held acts accept action "allow" or "deny".',
          };
        }
        const heldActId = typeof data.heldActId === "string"
          ? data.heldActId
          : "";
        const digest = typeof data.digest === "string" ? data.digest : "";
        if (!heldActId || !digest) {
          return {
            ok: false,
            code: "stale-need",
            message: "Held act metadata is incomplete.",
          };
        }
        return {
          ok: true,
          command: {
            id,
            issuedBy,
            kind: "answer-held-act",
            sessionId: need.sessionId,
            heldActId,
            digest,
            decision: action,
            ...(text !== undefined ? { note: text } : {}),
            ...(isRecord(body.answers)
              ? { answers: body.answers as Record<string, string> }
              : {}),
            ...(typeof body.panelData === "string"
              ? { panelData: body.panelData }
              : {}),
          },
        };
      }
      case "overage": {
        if (action !== "allow" && action !== "deny") {
          return {
            ok: false,
            code: "bad-action",
            message: 'Overage holds accept action "allow" or "deny".',
          };
        }
        return {
          ok: true,
          command: {
            id,
            issuedBy,
            kind: "answer-overage",
            sessionId: need.sessionId,
            decision: action,
          },
        };
      }
      case "bus-vet": {
        if (action !== "allow" && action !== "deny") {
          return {
            ok: false,
            code: "bad-action",
            message: 'Bus vets accept action "allow" or "deny".',
          };
        }
        const messageId = typeof data.messageId === "string"
          ? data.messageId
          : "";
        if (!messageId) {
          return {
            ok: false,
            code: "missing-message-id",
            message: "This bus vet does not identify a specific message.",
          };
        }
        return {
          ok: true,
          command: {
            id,
            issuedBy,
            kind: "vet-bus-message",
            sessionId: need.sessionId,
            messageId,
            allow: action === "allow",
          },
        };
      }
      case "pitch":
      case "plan": {
        const mark = typeof data.mark === "number" ? data.mark : NaN;
        if (!Number.isInteger(mark)) {
          return {
            ok: false,
            code: "stale-need",
            message: "Mark sequence number is missing.",
          };
        }
        if (action === "approve" || action === "revise") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "decide",
              sessionId: need.sessionId,
              mark,
              verdict: action,
              ...(text !== undefined ? { note: text } : {}),
            },
          };
        }
        if (action === "dismiss") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "dismiss-mark",
              sessionId: need.sessionId,
              mark,
              dismissed: true,
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message:
            'Pitches and plans accept action "approve", "revise", or "dismiss".',
        };
      }
      case "handoff": {
        if (action === "handoff") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "handoff",
              sessionId: need.sessionId,
            },
          };
        }
        if (action === "keep") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text?.trim() || "Keep working in this session.",
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message: 'Handoffs accept action "handoff" or "keep".',
        };
      }
      case "model": {
        if (action === "switch") {
          const model =
            isRecord(data.model) && typeof data.model.id === "string"
              ? data.model.id
              : "";
          if (!model) {
            return {
              ok: false,
              code: "stale-need",
              message: "Suggested model id is missing.",
            };
          }
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "set-model",
              sessionId: need.sessionId,
              model,
            },
          };
        }
        if (action === "keep") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text?.trim() || "Keep the current model.",
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message: 'Model suggestions accept action "switch" or "keep".',
        };
      }
      case "config": {
        if (action === "apply" || action === "apply-now") {
          const config = isRecord(data.config) ? data.config : {};
          const proposal = typeof config.id === "string" ? config.id : "";
          if (!proposal) {
            return {
              ok: false,
              code: "stale-need",
              message: "The proposed config change is missing.",
            };
          }
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "apply-config",
              sessionId: need.sessionId,
              proposal,
              ...(action === "apply-now" ? { now: true } : {}),
            },
          };
        }
        if (action === "decline") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text?.trim() || DECLINED_CONFIG_TEXT,
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message:
            'Config changes accept action "apply", "apply-now" or "decline".',
        };
      }
      case "approval": {
        const options = isRecord(data.approve) &&
            Array.isArray(data.approve.options)
          ? data.approve.options
          : null;
        if (options) {
          // A decision among options: `decide:<n>` chooses one, which
          // answers its card; a reply is discussion and leaves it standing.
          const chosen = /^decide:(\d+)$/.exec(action);
          const option = chosen ? options[Number(chosen[1])] : undefined;
          if (isRecord(option) && typeof option.label === "string") {
            return {
              ok: true,
              command: {
                id,
                issuedBy,
                kind: "prompt",
                sessionId: need.sessionId,
                text: `Decided: ${need.title} → ${option.label}${
                  text?.trim() ? `\n\n${text.trim()}` : ""
                }`,
                answersApproval: true,
                ...cardOf(data),
              },
            };
          }
          if (action === "reply" && text?.trim()) {
            return {
              ok: true,
              command: {
                id,
                issuedBy,
                kind: "prompt",
                sessionId: need.sessionId,
                text: text.trim(),
              },
            };
          }
          if (action !== "done") {
            return {
              ok: false,
              code: "bad-action",
              message: 'A decision accepts "decide:<n>" for one of its ' +
                'options, "reply" with text, or "done".',
            };
          }
        }
        if (action === "approve") {
          const approve = isRecord(data.approve) ? data.approve : {};
          const act = typeof approve.act === "string"
            ? approve.act
            : need.title;
          const reply = approve.step
            ? (text?.trim() || "Done.")
            : `Approved: ${act}${text?.trim() ? `\n\n${text.trim()}` : ""}`;
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: reply,
              // An Approve card stands until answered from it: this one.
              ...(approve.guessed || approve.step
                ? {}
                : { answersApproval: true, ...cardOf(data) }),
            },
          };
        }
        if (action === "reply") {
          if (!text?.trim()) {
            return {
              ok: false,
              code: "missing-text",
              message: 'Action "reply" requires non-empty text.',
            };
          }
          const approve = isRecord(data.approve) ? data.approve : {};
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text.trim(),
              ...(approve.guessed || approve.step
                ? {}
                : { answersApproval: true, ...cardOf(data) }),
            },
          };
        }
        if (action === "done") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "set-read",
              sessionId: need.sessionId,
              state: "done",
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message: 'Approvals accept action "approve", "reply", or "done".',
        };
      }
      case "send": {
        if (action === "sent") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text?.trim() || "Sent.",
            },
          };
        }
        if (action === "reply") {
          if (!text?.trim()) {
            return {
              ok: false,
              code: "missing-text",
              message: 'Action "reply" requires non-empty text.',
            };
          }
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text.trim(),
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message: 'Send drafts accept action "sent" or "reply".',
        };
      }
      case "burn": {
        if (action !== "allow" && action !== "throttle") {
          return {
            ok: false,
            code: "bad-action",
            message: 'Burn flags accept action "allow" or "throttle".',
          };
        }
        return {
          ok: true,
          command: {
            id,
            issuedBy,
            kind: "answer-burn",
            sessionId: need.sessionId,
            throttle: action === "throttle",
          },
        };
      }
      case "browser": {
        // Taking the browser over is the user's own tap, in helm's page:
        // it goes over the Browser view's socket, which no token reaches.
        if (action === "take-over") {
          return {
            ok: false,
            code: "user-only",
            message: "Only the user takes helm's browser over, from the " +
              "Browser view in helm's own page.",
          };
        }
        if (action === "decline") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text?.trim() || DECLINED_HAND_OVER_TEXT,
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message: 'Browser hand-overs accept action "decline" here; ' +
            "\"take-over\" is the user's, in helm's page.",
        };
      }
      case "action":
      case "deadline":
      case "question":
      case "ci-failed": {
        if (action === "done") {
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "set-read",
              sessionId: need.sessionId,
              state: "done",
            },
          };
        }
        if (action === "reply") {
          if (!text?.trim()) {
            return {
              ok: false,
              code: "missing-text",
              message: 'Action "reply" requires non-empty text.',
            };
          }
          return {
            ok: true,
            command: {
              id,
              issuedBy,
              kind: "prompt",
              sessionId: need.sessionId,
              text: text.trim(),
            },
          };
        }
        return {
          ok: false,
          code: "bad-action",
          message: 'This need accepts action "reply" or "done".',
        };
      }
    }
  }

  function upgradeWs(
    request: Request,
    url: URL,
    principal: Principal,
  ): Response {
    const rawChannels = url.searchParams.get("channels");
    const channels = new Set<ApiV1Channel>();
    if (rawChannels === null) {
      channels.add("sessions");
      channels.add("needs");
      channels.add("pool");
    } else if (rawChannels.trim() !== "") {
      for (const part of rawChannels.split(",")) {
        const name = part.trim() as ApiV1Channel;
        if (!VALID_CHANNELS.has(name)) {
          return new Response(`Unknown channel "${part.trim()}"`, {
            status: 400,
          });
        }
        channels.add(name);
      }
    }

    const offered = (request.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const protocol = offered.includes(API_V1_PROTOCOL)
      ? API_V1_PROTOCOL
      : undefined;
    const { socket, response } = Deno.upgradeWebSocket(
      request,
      protocol ? { protocol } : {},
    );

    const conn: ApiConnection = {
      socket,
      principal,
      channels,
      subscriptions: new Map(),
      lastNeedsJson: "",
      lastPoolJson: "",
    };

    socket.onopen = () => {
      connections.add(conn);
      const filter = filterFor(principal);
      const sessions = channels.has("sessions")
        ? host.listSessions(filter)
        : undefined;
      const needs = channels.has("needs") ? host.needs(filter) : undefined;
      const pool = channels.has("pool") ? buildPoolSummary(host) : undefined;
      if (needs) conn.lastNeedsJson = JSON.stringify(needs);
      if (pool) conn.lastPoolJson = JSON.stringify(pool);
      send(conn, {
        v: API_V1_VERSION,
        type: "hello",
        version: options.version(),
        workspace: principal.workspace,
        scopes: principal.scopes,
        channels: [...channels],
        ...(sessions ? { sessions } : {}),
        ...(needs ? { needs } : {}),
        ...(pool ? { pool } : {}),
      });
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        send(conn, {
          v: API_V1_VERSION,
          type: "error",
          code: "bad-json",
          message: "WebSocket message must be valid JSON.",
        });
        return;
      }
      if (!isRecord(parsed) || typeof parsed.type !== "string") {
        send(conn, {
          v: API_V1_VERSION,
          type: "error",
          code: "bad-message",
          message: "WebSocket message must include a string type.",
        });
        return;
      }
      const msg = parsed as ApiV1ClientMessage;
      if (msg.type === "ping") {
        send(conn, { v: API_V1_VERSION, type: "pong" });
        return;
      }
      if (msg.type === "subscribe") {
        const sessionId = typeof msg.sessionId === "string"
          ? msg.sessionId
          : "";
        const session = sessionId
          ? findSessionInScope(principal, sessionId)
          : undefined;
        if (!session) {
          send(conn, {
            v: API_V1_VERSION,
            type: "error",
            code: "not-found",
            message: "Session not found.",
          });
          return;
        }
        const requested = Array.isArray(msg.stream) && msg.stream.length > 0
          ? msg.stream.filter((s): s is "events" | "overview" =>
            s === "events" || s === "overview"
          )
          : (["events"] as ("events" | "overview")[]);
        const streams = new Set<"events" | "overview">(requested);
        conn.subscriptions.set(sessionId, streams);
        send(conn, { v: API_V1_VERSION, type: "subscribed", sessionId });
        if (streams.has("events")) {
          const afterSeq = typeof msg.afterSeq === "number" &&
              Number.isInteger(msg.afterSeq) && msg.afterSeq >= 0
            ? msg.afterSeq
            : 0;
          const events = host.eventsAfter(
            sessionId,
            afterSeq,
            DEFAULT_EVENTS_LIMIT,
          );
          send(conn, {
            v: API_V1_VERSION,
            type: "events",
            sessionId,
            events,
          });
        }
        if (streams.has("overview")) {
          const overview = host.sessionOverview(sessionId);
          if (overview) {
            send(conn, {
              v: API_V1_VERSION,
              type: "overview",
              sessionId,
              overview,
            });
          }
        }
        return;
      }
      if (msg.type === "unsubscribe") {
        const sessionId = typeof msg.sessionId === "string"
          ? msg.sessionId
          : "";
        conn.subscriptions.delete(sessionId);
        send(conn, { v: API_V1_VERSION, type: "unsubscribed", sessionId });
        return;
      }
      send(conn, {
        v: API_V1_VERSION,
        type: "error",
        code: "unknown-message",
        message: `Unknown message type "${String(parsed.type)}".`,
      });
    };

    const drop = () => {
      connections.delete(conn);
    };
    socket.onclose = drop;
    socket.onerror = drop;
    return response;
  }

  async function handle(
    request: Request,
    url: URL,
    authUser: string,
  ): Promise<Response> {
    const check = originAllowed(request.headers, allowedOrigins);
    if (!check.ok) {
      return err(
        403,
        "origin-refused",
        "Origin is not allowed for /api/v1.",
        null,
        false,
      );
    }

    if (request.method === "OPTIONS") {
      const h = new Headers({
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers":
          "Authorization, Content-Type, Idempotency-Key, X-Helm-Key",
        "access-control-max-age": "600",
        "x-helm-api-version": String(API_V1_VERSION),
      });
      if (check.origin) {
        h.set("access-control-allow-origin", check.origin);
        h.set("vary", "Origin");
      }
      return new Response(null, { status: 204, headers: h });
    }

    const sub = url.pathname.slice("/api/v1".length);
    const isWs = sub === "/ws";
    const principalRes = await authenticate(
      request,
      authUser,
      isWs,
      check.crossOrigin,
    );
    if (!principalRes.ok) {
      return err(
        principalRes.status,
        principalRes.code,
        principalRes.message,
        check.origin,
        check.crossOrigin,
      );
    }
    const { principal } = principalRes;

    // WebSocket push stream: GET /api/v1/ws
    if (isWs) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return err(
          426,
          "upgrade-required",
          "Expected a WebSocket upgrade.",
          check.origin,
          check.crossOrigin,
        );
      }
      if (!hasScope(principal, "read")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "read" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      return upgradeWs(request, url, principal);
    }

    // GET /api/v1/info
    if (sub === "/info" && request.method === "GET") {
      if (!hasScope(principal, "read")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "read" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      const body: ApiV1Info = {
        v: API_V1_VERSION,
        version: options.version(),
        workspace: principal.workspace,
        scopes: principal.scopes,
        providers: host.describe().providers,
        ...(principal.confine
          ? {
            startDirs: [...(principal.confine.dirs ?? [])],
            modeCeiling: modeCeilingName(principal.confine.modeCeiling),
          }
          : {}),
      };
      return json(body, 200, check.origin, check.crossOrigin);
    }

    // GET /api/v1/pool
    if (sub === "/pool" && request.method === "GET") {
      if (!hasScope(principal, "read")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "read" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      return json(
        buildPoolSummary(host),
        200,
        check.origin,
        check.crossOrigin,
      );
    }

    // GET /api/v1/needs
    if (sub === "/needs" && request.method === "GET") {
      if (!hasScope(principal, "read")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "read" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      const requestedWs = url.searchParams.get("workspace");
      if (requestedWs !== null) {
        if (!WORKSPACE_PATTERN.test(requestedWs)) {
          return err(
            400,
            "bad-workspace",
            "Invalid workspace slug.",
            check.origin,
            check.crossOrigin,
          );
        }
        if (!workspaceMatches(principal, requestedWs)) {
          return err(
            403,
            "workspace-forbidden",
            "Token cannot access that workspace.",
            check.origin,
            check.crossOrigin,
          );
        }
      }
      const filter: SessionFilter | undefined = requestedWs
        ? { workspace: requestedWs }
        : filterFor(principal);
      const body: ApiV1NeedsResponse = {
        v: API_V1_VERSION,
        needs: host.needs(filter),
      };
      return json(body, 200, check.origin, check.crossOrigin);
    }

    // GET /api/v1/homes: which repository has a home, and whose panel
    if (sub === "/homes" && request.method === "GET") {
      if (!hasScope(principal, "read")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "read" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      const requestedWs = url.searchParams.get("workspace");
      if (requestedWs !== null) {
        if (!WORKSPACE_PATTERN.test(requestedWs)) {
          return err(
            400,
            "bad-workspace",
            "Invalid workspace slug.",
            check.origin,
            check.crossOrigin,
          );
        }
        if (!workspaceMatches(principal, requestedWs)) {
          return err(
            403,
            "workspace-forbidden",
            "Token cannot access that workspace.",
            check.origin,
            check.crossOrigin,
          );
        }
      }
      const filter: SessionFilter | undefined = requestedWs
        ? { workspace: requestedWs }
        : filterFor(principal);
      const body: ApiV1HomesResponse = {
        v: API_V1_VERSION,
        homes: host.homes(filter),
      };
      return json(body, 200, check.origin, check.crossOrigin);
    }

    // POST /api/v1/needs/:id/resolve
    const needResolve = /^\/needs\/([^/]+)\/resolve$/.exec(sub);
    if (needResolve && request.method === "POST") {
      if (!hasScope(principal, "needs:resolve")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "needs:resolve" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      const needId = decodeURIComponent(needResolve[1]);
      const need = host.needs(filterFor(principal)).find((item) =>
        item.id === needId
      );
      if (!need) {
        return err(
          404,
          "not-found",
          "Need item not found.",
          check.origin,
          check.crossOrigin,
        );
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return err(
          parsed.status,
          parsed.code,
          parsed.message,
          check.origin,
          check.crossOrigin,
        );
      }
      if (typeof parsed.body.action !== "string" || !parsed.body.action) {
        return err(
          400,
          "missing-action",
          "Body must specify an action string.",
          check.origin,
          check.crossOrigin,
        );
      }
      const built = buildResolveCommand(
        need,
        parsed.body as unknown as ApiV1ResolveNeedRequest,
        commandIdOf(request, parsed.body),
        principal.issuedBy,
      );
      if (!built.ok) {
        return err(
          400,
          built.code,
          built.message,
          check.origin,
          check.crossOrigin,
        );
      }
      const receipt = await execute(principal, built.command);
      const body: ApiV1ResolveNeedResponse = {
        v: API_V1_VERSION,
        needId,
        receipt,
      };
      return json(
        body,
        receiptStatus(receipt),
        check.origin,
        check.crossOrigin,
      );
    }

    // GET /api/v1/sessions
    if (sub === "/sessions" && request.method === "GET") {
      if (!hasScope(principal, "read")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "read" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      const requestedWs = url.searchParams.get("workspace");
      if (requestedWs !== null) {
        if (!WORKSPACE_PATTERN.test(requestedWs)) {
          return err(
            400,
            "bad-workspace",
            "Invalid workspace slug.",
            check.origin,
            check.crossOrigin,
          );
        }
        if (!workspaceMatches(principal, requestedWs)) {
          return err(
            403,
            "workspace-forbidden",
            "Token cannot access that workspace.",
            check.origin,
            check.crossOrigin,
          );
        }
      }
      const filter: SessionFilter | undefined = requestedWs
        ? { workspace: requestedWs }
        : filterFor(principal);
      const archivedParam = url.searchParams.get("archived") ?? "false";
      let sessions = host.listSessions(filter);
      if (archivedParam === "false") {
        sessions = sessions.filter((s) => !s.archived);
      } else if (archivedParam === "true") {
        sessions = sessions.filter((s) => s.archived);
      }
      const body: ApiV1SessionsResponse = { v: API_V1_VERSION, sessions };
      return json(body, 200, check.origin, check.crossOrigin);
    }

    // POST /api/v1/sessions
    if (sub === "/sessions" && request.method === "POST") {
      if (!hasScope(principal, "sessions:write")) {
        return err(
          403,
          "insufficient-scope",
          'Scope "sessions:write" is required.',
          check.origin,
          check.crossOrigin,
        );
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return err(
          parsed.status,
          parsed.code,
          parsed.message,
          check.origin,
          check.crossOrigin,
        );
      }
      const reqBody = parsed.body as unknown as ApiV1StartSessionRequest;
      if (typeof reqBody.cwd !== "string" || !reqBody.cwd.trim()) {
        return err(
          400,
          "missing-cwd",
          "cwd is required.",
          check.origin,
          check.crossOrigin,
        );
      }
      if (
        reqBody.provider !== undefined &&
        !(PROVIDER_IDS as readonly string[]).includes(reqBody.provider)
      ) {
        return err(
          400,
          "bad-provider",
          `Unknown provider "${String(reqBody.provider)}".`,
          check.origin,
          check.crossOrigin,
        );
      }
      if (
        reqBody.mode === "bypassPermissions" &&
        !hasScope(principal, "admin")
      ) {
        return err(
          403,
          "mode-forbidden",
          "Only admin credentials may request bypassPermissions.",
          check.origin,
          check.crossOrigin,
        );
      }
      if (
        reqBody.workspace !== undefined &&
        !WORKSPACE_PATTERN.test(reqBody.workspace)
      ) {
        return err(
          400,
          "bad-workspace",
          "Invalid workspace slug.",
          check.origin,
          check.crossOrigin,
        );
      }
      const targetWorkspace = principal.workspace === "*"
        ? (reqBody.workspace ?? DEFAULT_WORKSPACE)
        : principal.workspace;
      if (
        reqBody.workspace !== undefined &&
        reqBody.workspace !== targetWorkspace
      ) {
        return err(
          403,
          "workspace-forbidden",
          "Token cannot start sessions in another workspace.",
          check.origin,
          check.crossOrigin,
        );
      }
      // A token starts a session only where, and as wide as, the user said
      // when they minted it. Trusting a directory helm has not worked in,
      // and working unsandboxed, stay the user's own to say.
      if (principal.confine && reqBody.trustDirectory !== undefined) {
        return err(
          403,
          "trust-forbidden",
          "A token cannot set trustDirectory: the user trusts a directory " +
            "by starting a session there themselves.",
          check.origin,
          check.crossOrigin,
        );
      }
      if (principal.confine && reqBody.sandbox === false) {
        return err(
          403,
          "sandbox-forbidden",
          "A token cannot start a session with the sandbox off.",
          check.origin,
          check.crossOrigin,
        );
      }
      const startDir = directoryFor(principal, reqBody.cwd);
      if (!startDir.ok) {
        return err(
          403,
          startDir.code,
          startDir.message,
          check.origin,
          check.crossOrigin,
        );
      }
      const startMode = modeFor(
        principal,
        (reqBody.provider ?? "claude") as ProviderId,
        typeof reqBody.mode === "string" ? reqBody.mode : undefined,
      );
      if (!startMode.ok) {
        return err(
          403,
          startMode.code,
          startMode.message,
          check.origin,
          check.crossOrigin,
        );
      }
      const receipt = await execute(principal, {
        id: commandIdOf(request, parsed.body),
        issuedBy: principal.issuedBy,
        kind: "start",
        cwd: startDir.cwd,
        prompt: typeof reqBody.prompt === "string" ? reqBody.prompt : "",
        ...(reqBody.title !== undefined ? { title: reqBody.title } : {}),
        ...(reqBody.provider !== undefined
          ? { provider: reqBody.provider as ProviderId }
          : {}),
        ...(reqBody.profile !== undefined ? { profile: reqBody.profile } : {}),
        ...(startMode.mode !== undefined
          ? { mode: startMode.mode }
          : reqBody.mode !== undefined
          ? { mode: reqBody.mode }
          : {}),
        ...(reqBody.model !== undefined ? { model: reqBody.model } : {}),
        ...(reqBody.sandbox !== undefined ? { sandbox: reqBody.sandbox } : {}),
        ...(reqBody.worktree !== undefined
          ? { worktree: reqBody.worktree }
          : {}),
        ...(reqBody.trustDirectory === true ? { trustDirectory: true } : {}),
        ...(typeof reqBody.instructions === "string"
          ? { instructions: reqBody.instructions }
          : {}),
        workspace: targetWorkspace,
      });
      const body: ApiV1ReceiptResponse = { v: API_V1_VERSION, receipt };
      return json(
        body,
        receiptStatus(receipt, 201),
        check.origin,
        check.crossOrigin,
      );
    }

    // /api/v1/sessions/:id and sub-routes
    const sessionMatch = /^\/sessions\/([^/]+)(?:\/([^/]+))?$/.exec(sub);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2];

      if (!action && request.method === "GET") {
        if (!hasScope(principal, "read")) {
          return err(
            403,
            "insufficient-scope",
            'Scope "read" is required.',
            check.origin,
            check.crossOrigin,
          );
        }
        const session = findSessionInScope(principal, sessionId);
        if (!session) {
          return err(
            404,
            "not-found",
            "Session not found.",
            check.origin,
            check.crossOrigin,
          );
        }
        const body: ApiV1SessionResponse = { v: API_V1_VERSION, session };
        return json(body, 200, check.origin, check.crossOrigin);
      }

      if (action === "events" && request.method === "GET") {
        if (!hasScope(principal, "read")) {
          return err(
            403,
            "insufficient-scope",
            'Scope "read" is required.',
            check.origin,
            check.crossOrigin,
          );
        }
        const session = findSessionInScope(principal, sessionId);
        if (!session) {
          return err(
            404,
            "not-found",
            "Session not found.",
            check.origin,
            check.crossOrigin,
          );
        }
        const rawLimit = Number(
          url.searchParams.get("limit") ?? DEFAULT_EVENTS_LIMIT,
        );
        const limit = Number.isFinite(rawLimit)
          ? Math.max(1, Math.min(MAX_EVENTS_LIMIT, Math.floor(rawLimit)))
          : DEFAULT_EVENTS_LIMIT;
        const beforeSeqParam = url.searchParams.get("beforeSeq");
        const tailParam = url.searchParams.get("tail");
        let body: ApiV1EventsResponse;
        if (tailParam === "true" || tailParam === "1") {
          const page = host.eventsTail(sessionId, limit);
          body = {
            v: API_V1_VERSION,
            sessionId,
            events: page.events,
            hasMore: page.hasMoreBefore,
          };
        } else if (beforeSeqParam !== null) {
          const beforeSeq = Math.max(
            0,
            Math.floor(Number(beforeSeqParam) || 0),
          );
          const page = host.eventsBefore(sessionId, beforeSeq, limit);
          body = {
            v: API_V1_VERSION,
            sessionId,
            events: page.events,
            hasMore: page.hasMoreBefore,
          };
        } else {
          const afterSeq = Math.max(
            0,
            Math.floor(Number(url.searchParams.get("afterSeq") ?? 0) || 0),
          );
          const events = host.eventsAfter(sessionId, afterSeq, limit);
          body = { v: API_V1_VERSION, sessionId, events };
        }
        return json(body, 200, check.origin, check.crossOrigin);
      }

      if (action === "overview" && request.method === "GET") {
        if (!hasScope(principal, "read")) {
          return err(
            403,
            "insufficient-scope",
            'Scope "read" is required.',
            check.origin,
            check.crossOrigin,
          );
        }
        const session = findSessionInScope(principal, sessionId);
        if (!session) {
          return err(
            404,
            "not-found",
            "Session not found.",
            check.origin,
            check.crossOrigin,
          );
        }
        const overview = host.sessionOverview(sessionId);
        if (!overview) {
          return err(
            404,
            "not-found",
            "Session overview not found.",
            check.origin,
            check.crossOrigin,
          );
        }
        const body: ApiV1OverviewResponse = { v: API_V1_VERSION, overview };
        return json(body, 200, check.origin, check.crossOrigin);
      }

      if (request.method === "POST" && action) {
        if (!hasScope(principal, "sessions:write")) {
          return err(
            403,
            "insufficient-scope",
            'Scope "sessions:write" is required.',
            check.origin,
            check.crossOrigin,
          );
        }
        const session = findSessionInScope(principal, sessionId);
        if (!session) {
          return err(
            404,
            "not-found",
            "Session not found.",
            check.origin,
            check.crossOrigin,
          );
        }
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          return err(
            parsed.status,
            parsed.code,
            parsed.message,
            check.origin,
            check.crossOrigin,
          );
        }
        const id = commandIdOf(request, parsed.body);
        const issuedBy = principal.issuedBy;

        if (action === "prompt") {
          const text = parsed.body.text;
          if (typeof text !== "string" || !text.trim()) {
            return err(
              400,
              "missing-text",
              "text must be a non-empty string.",
              check.origin,
              check.crossOrigin,
            );
          }
          const receipt = await execute(principal, {
            id,
            issuedBy,
            kind: "prompt",
            sessionId,
            text,
          });
          return json(
            { v: API_V1_VERSION, receipt } satisfies ApiV1ReceiptResponse,
            receiptStatus(receipt),
            check.origin,
            check.crossOrigin,
          );
        }

        if (action === "interrupt") {
          const text = typeof parsed.body.text === "string"
            ? parsed.body.text
            : undefined;
          const receipt = await execute(principal, {
            id,
            issuedBy,
            kind: "interrupt",
            sessionId,
            ...(text !== undefined ? { text } : {}),
          });
          return json(
            { v: API_V1_VERSION, receipt } satisfies ApiV1ReceiptResponse,
            receiptStatus(receipt),
            check.origin,
            check.crossOrigin,
          );
        }

        if (action === "archive") {
          const archived = parsed.body.archived === undefined
            ? true
            : Boolean(parsed.body.archived);
          const family = parsed.body.family === "all" ||
              parsed.body.family === "only"
            ? parsed.body.family
            : undefined;
          const receipt = await execute(principal, {
            id,
            issuedBy,
            kind: "archive",
            sessionId,
            archived,
            ...(family ? { family } : {}),
          });
          return json(
            { v: API_V1_VERSION, receipt } satisfies ApiV1ReceiptResponse,
            receiptStatus(receipt),
            check.origin,
            check.crossOrigin,
          );
        }

        if (action === "mode") {
          const mode = parsed.body.mode;
          if (typeof mode !== "string" || !mode.trim()) {
            return err(
              400,
              "missing-mode",
              "mode must be a non-empty string.",
              check.origin,
              check.crossOrigin,
            );
          }
          if (mode === "bypassPermissions" && !hasScope(principal, "admin")) {
            return err(
              403,
              "mode-forbidden",
              "Only admin credentials may set bypassPermissions.",
              check.origin,
              check.crossOrigin,
            );
          }
          const allowedMode = modeFor(principal, session.provider, mode);
          if (!allowedMode.ok) {
            return err(
              403,
              allowedMode.code,
              allowedMode.message,
              check.origin,
              check.crossOrigin,
            );
          }
          const receipt = await execute(principal, {
            id,
            issuedBy,
            kind: "set-mode",
            sessionId,
            mode,
          });
          return json(
            { v: API_V1_VERSION, receipt } satisfies ApiV1ReceiptResponse,
            receiptStatus(receipt),
            check.origin,
            check.crossOrigin,
          );
        }

        if (action === "model") {
          const model = parsed.body.model;
          if (typeof model !== "string" || !model.trim()) {
            return err(
              400,
              "missing-model",
              "model must be a non-empty string.",
              check.origin,
              check.crossOrigin,
            );
          }
          const receipt = await execute(principal, {
            id,
            issuedBy,
            kind: "set-model",
            sessionId,
            model,
          });
          return json(
            { v: API_V1_VERSION, receipt } satisfies ApiV1ReceiptResponse,
            receiptStatus(receipt),
            check.origin,
            check.crossOrigin,
          );
        }

        if (action === "move") {
          const profile = typeof parsed.body.profile === "string"
            ? parsed.body.profile
            : undefined;
          const provider = typeof parsed.body.provider === "string"
            ? parsed.body.provider
            : undefined;
          const cwd = typeof parsed.body.cwd === "string"
            ? parsed.body.cwd
            : undefined;
          if (
            provider !== undefined &&
            !(PROVIDER_IDS as readonly string[]).includes(provider)
          ) {
            return err(
              400,
              "bad-provider",
              `Unknown provider "${provider}".`,
              check.origin,
              check.crossOrigin,
            );
          }
          // A move is a start by another name: the directory it goes to is
          // held to the token's own, and so is the mode it arrives in.
          let moveCwd = cwd;
          if (cwd !== undefined) {
            const to = directoryFor(principal, cwd);
            if (!to.ok) {
              return err(
                403,
                to.code,
                to.message,
                check.origin,
                check.crossOrigin,
              );
            }
            moveCwd = to.cwd;
          }
          if (provider !== undefined) {
            const arrives = arrivalFor(
              principal,
              session,
              provider as ProviderId,
            );
            if (!arrives.ok) {
              return err(
                403,
                arrives.code,
                arrives.message,
                check.origin,
                check.crossOrigin,
              );
            }
          }
          const receipt = await execute(principal, {
            id,
            issuedBy,
            kind: "move",
            sessionId,
            ...(profile !== undefined ? { profile } : {}),
            ...(provider !== undefined
              ? { provider: provider as ProviderId }
              : {}),
            ...(moveCwd !== undefined ? { cwd: moveCwd } : {}),
          });
          return json(
            { v: API_V1_VERSION, receipt } satisfies ApiV1ReceiptResponse,
            receiptStatus(receipt),
            check.origin,
            check.crossOrigin,
          );
        }
      }
    }

    return err(
      404,
      "not-found",
      "Unknown /api/v1 endpoint.",
      check.origin,
      check.crossOrigin,
    );
  }

  return {
    handle,
    close() {
      unsubscribe();
      clearTimeout(pushTimer);
      for (const conn of connections) {
        try {
          conn.socket.close(1001, "server stopping");
        } catch {
          // Already closed.
        }
      }
      connections.clear();
    },
  };
}

/** The Approve card a need item is, by its seq, when it names one. */
function cardOf(data: Record<string, unknown>): { approvalSeq?: number } {
  return typeof data.seq === "number" ? { approvalSeq: data.seq } : {};
}
