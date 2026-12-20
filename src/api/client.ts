/**
 * Typed client SDK for helm's `/api/v1` HTTP and WebSocket API.
 *
 * Works in Deno, Node, and browser UIs with zero DOM-specific dependencies
 * and zero imports of helm host internals.
 */

import type {
  EventRecord,
  NeedItem,
  ProjectHome,
  Receipt,
  SessionOverview,
  SessionRecord,
} from "../host/types.ts";
import type {
  ApiV1Channel,
  ApiV1ClientMessage,
  ApiV1EventsResponse,
  ApiV1HomesResponse,
  ApiV1Info,
  ApiV1NeedsResponse,
  ApiV1OverviewResponse,
  ApiV1Pool,
  ApiV1ReceiptResponse,
  ApiV1ResolveNeedRequest,
  ApiV1ResolveNeedResponse,
  ApiV1ServerMessage,
  ApiV1SessionResponse,
  ApiV1SessionsResponse,
  ApiV1StartSessionRequest,
} from "./types.ts";

export * from "./types.ts";

const API_V1_PROTOCOL = "helm-v1";
const KEY_PROTOCOL_PREFIX = "helm-key.";
const TOKEN_PROTOCOL_PREFIX = "helm-token.";

export class HelmApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly receipt?: Receipt,
  ) {
    super(message);
    this.name = "HelmApiError";
  }
}

export interface HelmClientOptions {
  /** Base HTTP URL of the helm daemon, e.g. `"http://127.0.0.1:4780"`. */
  baseUrl: string;
  /** Scoped workspace API token (`helm_tok_...`), preferred for external clients. */
  token?: string;
  /** Install local key (for local admin callers). */
  localKey?: string;
  /** Custom fetch implementation (for tests or proxies). */
  fetch?: typeof globalThis.fetch;
}

export interface HelmStream {
  readonly socket: WebSocket;
  send(message: ApiV1ClientMessage): void;
  subscribe(
    sessionId: string,
    options?: { afterSeq?: number; stream?: ("events" | "overview")[] },
  ): void;
  unsubscribe(sessionId: string): void;
  onMessage(listener: (message: ApiV1ServerMessage) => void): () => void;
  close(): Promise<void>;
}

export class HelmClient {
  readonly #baseUrl: string;
  readonly #token?: string;
  readonly #localKey?: string;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: HelmClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#token = options.token;
    this.#localKey = options.localKey;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  #headers(extra?: Record<string, string>): Headers {
    const h = new Headers(extra);
    if (this.#token) h.set("authorization", `Bearer ${this.#token}`);
    else if (this.#localKey) h.set("x-helm-key", this.#localKey);
    return h;
  }

  async #request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const extra: Record<string, string> = {};
    if (body !== undefined) extra["content-type"] = "application/json";
    if (idempotencyKey) extra["idempotency-key"] = idempotencyKey;
    const res = await this.#fetch(`${this.#baseUrl}/api/v1${path}`, {
      method,
      headers: this.#headers(extra),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // Non-JSON error response.
      }
    }
    if (!res.ok) {
      const errObj = parsed.error as
        | { code?: string; message?: string }
        | undefined;
      const receipt = parsed.receipt as Receipt | undefined;
      throw new HelmApiError(
        res.status,
        errObj?.code ?? receipt?.error?.code ?? "http-error",
        (errObj?.message ?? receipt?.error?.message ?? text) ||
          `HTTP ${res.status}`,
        receipt,
      );
    }
    return parsed as unknown as T;
  }

  info(): Promise<ApiV1Info> {
    return this.#request<ApiV1Info>("GET", "/info");
  }

  pool(): Promise<ApiV1Pool> {
    return this.#request<ApiV1Pool>("GET", "/pool");
  }

  async listSessions(options?: {
    workspace?: string;
    archived?: "true" | "false" | "all";
  }): Promise<SessionRecord[]> {
    const params = new URLSearchParams();
    if (options?.workspace) params.set("workspace", options.workspace);
    if (options?.archived) params.set("archived", options.archived);
    const qs = params.toString();
    const res = await this.#request<ApiV1SessionsResponse>(
      "GET",
      `/sessions${qs ? `?${qs}` : ""}`,
    );
    return res.sessions;
  }

  async getSession(sessionId: string): Promise<SessionRecord> {
    const res = await this.#request<ApiV1SessionResponse>(
      "GET",
      `/sessions/${encodeURIComponent(sessionId)}`,
    );
    return res.session;
  }

  async startSession(
    request: ApiV1StartSessionRequest,
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      "/sessions",
      request,
      request.commandId,
    );
    return res.receipt;
  }

  async prompt(
    sessionId: string,
    text: string,
    options?: { commandId?: string },
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      `/sessions/${encodeURIComponent(sessionId)}/prompt`,
      { text, ...(options?.commandId ? { commandId: options.commandId } : {}) },
      options?.commandId,
    );
    return res.receipt;
  }

  async interrupt(
    sessionId: string,
    options?: { text?: string; commandId?: string },
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      `/sessions/${encodeURIComponent(sessionId)}/interrupt`,
      options ?? {},
      options?.commandId,
    );
    return res.receipt;
  }

  async archive(
    sessionId: string,
    archived = true,
    options?: { family?: "only" | "all"; commandId?: string },
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      `/sessions/${encodeURIComponent(sessionId)}/archive`,
      {
        archived,
        ...(options?.family ? { family: options.family } : {}),
        ...(options?.commandId ? { commandId: options.commandId } : {}),
      },
      options?.commandId,
    );
    return res.receipt;
  }

  async setMode(
    sessionId: string,
    mode: string,
    options?: { commandId?: string },
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      `/sessions/${encodeURIComponent(sessionId)}/mode`,
      { mode, ...(options?.commandId ? { commandId: options.commandId } : {}) },
      options?.commandId,
    );
    return res.receipt;
  }

  async setModel(
    sessionId: string,
    model: string,
    options?: { commandId?: string },
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      `/sessions/${encodeURIComponent(sessionId)}/model`,
      {
        model,
        ...(options?.commandId ? { commandId: options.commandId } : {}),
      },
      options?.commandId,
    );
    return res.receipt;
  }

  async move(
    sessionId: string,
    options: {
      profile?: string;
      provider?: string;
      cwd?: string;
      commandId?: string;
    },
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ReceiptResponse>(
      "POST",
      `/sessions/${encodeURIComponent(sessionId)}/move`,
      options,
      options.commandId,
    );
    return res.receipt;
  }

  async events(
    sessionId: string,
    options?: {
      afterSeq?: number;
      beforeSeq?: number;
      tail?: boolean;
      limit?: number;
    },
  ): Promise<{ events: EventRecord[]; hasMore?: boolean }> {
    const params = new URLSearchParams();
    if (options?.afterSeq !== undefined) {
      params.set("afterSeq", String(options.afterSeq));
    }
    if (options?.beforeSeq !== undefined) {
      params.set("beforeSeq", String(options.beforeSeq));
    }
    if (options?.tail) params.set("tail", "1");
    if (options?.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    const qs = params.toString();
    const res = await this.#request<ApiV1EventsResponse>(
      "GET",
      `/sessions/${encodeURIComponent(sessionId)}/events${qs ? `?${qs}` : ""}`,
    );
    return {
      events: res.events,
      ...(res.hasMore !== undefined ? { hasMore: res.hasMore } : {}),
    };
  }

  async overview(sessionId: string): Promise<SessionOverview> {
    const res = await this.#request<ApiV1OverviewResponse>(
      "GET",
      `/sessions/${encodeURIComponent(sessionId)}/overview`,
    );
    return res.overview;
  }

  async needs(options?: { workspace?: string }): Promise<NeedItem[]> {
    const params = new URLSearchParams();
    if (options?.workspace) params.set("workspace", options.workspace);
    const qs = params.toString();
    const res = await this.#request<ApiV1NeedsResponse>(
      "GET",
      `/needs${qs ? `?${qs}` : ""}`,
    );
    return res.needs;
  }

  /** Each repository's home, in the workspaces the caller may read. */
  async homes(options?: { workspace?: string }): Promise<ProjectHome[]> {
    const params = new URLSearchParams();
    if (options?.workspace) params.set("workspace", options.workspace);
    const qs = params.toString();
    const res = await this.#request<ApiV1HomesResponse>(
      "GET",
      `/homes${qs ? `?${qs}` : ""}`,
    );
    return res.homes;
  }

  async resolveNeed(
    needId: string,
    request: ApiV1ResolveNeedRequest,
  ): Promise<Receipt> {
    const res = await this.#request<ApiV1ResolveNeedResponse>(
      "POST",
      `/needs/${encodeURIComponent(needId)}/resolve`,
      request,
      request.commandId,
    );
    return res.receipt;
  }

  /**
   * Opens a `/api/v1/ws` push stream. Uses subprotocol auth (`helm-token.` or
   * `helm-key.`), so it works identically in browsers and server runtimes.
   */
  async connect(options?: {
    channels?: ApiV1Channel[];
    onMessage?: (message: ApiV1ServerMessage) => void;
  }): Promise<HelmStream> {
    const wsBase = this.#baseUrl.replace(/^http/i, "ws");
    const params = new URLSearchParams();
    if (options?.channels) params.set("channels", options.channels.join(","));
    const qs = params.toString();
    const url = `${wsBase}/api/v1/ws${qs ? `?${qs}` : ""}`;
    const protocols = [API_V1_PROTOCOL];
    if (this.#token) protocols.push(`${TOKEN_PROTOCOL_PREFIX}${this.#token}`);
    else if (this.#localKey) {
      protocols.push(`${KEY_PROTOCOL_PREFIX}${this.#localKey}`);
    }

    const socket = new WebSocket(url, protocols);
    const listeners = new Set<(message: ApiV1ServerMessage) => void>();
    if (options?.onMessage) listeners.add(options.onMessage);

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      const msg = JSON.parse(event.data) as ApiV1ServerMessage;
      for (const listener of listeners) listener(msg);
    };

    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error(`Failed to connect to ${url}`));
    });

    return {
      socket,
      send(message) {
        socket.send(JSON.stringify(message));
      },
      subscribe(sessionId, subOptions) {
        socket.send(JSON.stringify({
          type: "subscribe",
          sessionId,
          ...(subOptions?.afterSeq !== undefined
            ? { afterSeq: subOptions.afterSeq }
            : {}),
          ...(subOptions?.stream ? { stream: subOptions.stream } : {}),
        }));
      },
      unsubscribe(sessionId) {
        socket.send(JSON.stringify({ type: "unsubscribe", sessionId }));
      },
      onMessage(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      close() {
        if (
          socket.readyState === WebSocket.CLOSED ||
          socket.readyState === WebSocket.CLOSING
        ) {
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          socket.addEventListener("close", () => resolve(), { once: true });
          socket.close();
        });
      },
    };
  }
}
