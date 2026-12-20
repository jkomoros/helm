/**
 * Version 1 public API wire types, shared by `src/web/api-v1.ts` (server) and
 * `src/api/client.ts` (typed SDK client). Depends only on `src/host/types.ts`.
 */

import type {
  EventRecord,
  NeedItem,
  ProfileAccount,
  ProfileLimit,
  ProjectHome,
  ProviderDescription,
  ProviderId,
  QuietStatus,
  Receipt,
  SessionOverview,
  SessionRecord,
  WorkspacePolicy,
} from "../host/types.ts";

export const API_V1_VERSION = 1 as const;

export type ApiV1Scope =
  | "read"
  | "sessions:write"
  | "needs:resolve"
  | "admin";

export type ApiV1Channel = "sessions" | "needs" | "pool";

export interface ApiV1Info {
  v: 1;
  version: string;
  workspace: string;
  scopes: ApiV1Scope[];
  providers: ProviderDescription[];
  /**
   * For a token: the directories it may start a session in or move one to
   * (each with everything under it, and the linked worktrees of a
   * repository inside one). Left out for the user's own credentials, which
   * are not confined.
   */
  startDirs?: string[];
  /**
   * For a token: the widest mode it may start a session in or set, as
   * `plan`, `ask`, `edits`, `auto` or `bypass`.
   */
  modeCeiling?: string;
}

export interface WorkspaceLoad {
  workspace: string;
  working: number;
  waiting: number;
  listening: number;
  idle: number;
  error: number;
  total: number;
  policy?: WorkspacePolicy;
}

export interface ProfileLoad {
  working: number;
  waiting: number;
  listening: number;
  total: number;
}

/**
 * Shared cross-workspace machine coordination view (`GET /api/v1/pool`).
 * Exposes account health, quota windows, quiet mode, and aggregate per-workspace
 * and per-profile counts — never another workspace's titles, prompts, or paths.
 */
export interface ApiV1Pool {
  v: 1;
  providers: ProviderDescription[];
  accounts: Record<string, ProfileAccount>;
  signedOut: string[];
  paused: string[];
  reserveProfiles: string[];
  limits: ProfileLimit[];
  quiet: QuietStatus;
  workspaces: WorkspaceLoad[];
  byProfile: Record<string, ProfileLoad>;
}

export interface ApiV1SessionsResponse {
  v: 1;
  sessions: SessionRecord[];
}

export interface ApiV1SessionResponse {
  v: 1;
  session: SessionRecord;
}

export interface ApiV1EventsResponse {
  v: 1;
  sessionId: string;
  events: EventRecord[];
  hasMore?: boolean;
}

export interface ApiV1OverviewResponse {
  v: 1;
  overview: SessionOverview;
}

export interface ApiV1NeedsResponse {
  v: 1;
  needs: NeedItem[];
}

/** Each repository's home: the session and the open panel that is it. */
export interface ApiV1HomesResponse {
  v: 1;
  homes: ProjectHome[];
}

export interface ApiV1ReceiptResponse {
  v: 1;
  receipt: Receipt;
}

export interface ApiV1ResolveNeedResponse {
  v: 1;
  needId: string;
  receipt: Receipt;
}

export interface ApiV1StartSessionRequest {
  /**
   * From a token, a directory inside those it was given (`startDirs` of
   * `ApiV1Info`); a token may also not send `trustDirectory`, nor
   * `sandbox: false`, nor a `mode` wider than its `modeCeiling`.
   */
  cwd: string;
  prompt?: string;
  title?: string;
  provider?: ProviderId;
  profile?: string;
  mode?: string;
  model?: string;
  sandbox?: boolean;
  worktree?: string;
  workspace?: string;
  trustDirectory?: boolean;
  instructions?: string;
  commandId?: string;
}

export interface ApiV1ResolveNeedRequest {
  action: string;
  text?: string;
  answers?: Record<string, string>;
  panelData?: string;
  commandId?: string;
}

export type ApiV1ClientMessage =
  | {
    type: "subscribe";
    sessionId: string;
    afterSeq?: number;
    stream?: ("events" | "overview")[];
  }
  | { type: "unsubscribe"; sessionId: string }
  | { type: "ping" };

export type ApiV1ServerMessage =
  | {
    v: 1;
    type: "hello";
    version: string;
    workspace: string;
    scopes: ApiV1Scope[];
    channels: ApiV1Channel[];
    sessions?: SessionRecord[];
    needs?: NeedItem[];
    pool?: ApiV1Pool;
  }
  | { v: 1; type: "session"; session: SessionRecord }
  | { v: 1; type: "needs"; needs: NeedItem[] }
  | { v: 1; type: "pool"; pool: ApiV1Pool }
  | { v: 1; type: "event"; sessionId: string; event: EventRecord }
  | {
    v: 1;
    type: "events";
    sessionId: string;
    events: EventRecord[];
  }
  | { v: 1; type: "overview"; sessionId: string; overview: SessionOverview }
  | { v: 1; type: "subscribed"; sessionId: string }
  | { v: 1; type: "unsubscribed"; sessionId: string }
  | { v: 1; type: "error"; code: string; message: string }
  | { v: 1; type: "pong" };
