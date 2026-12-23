/**
 * The web half: serves the page and relays between page WebSockets and the
 * agent host. It keeps no state of its own that matters; everything durable
 * is the host's.
 */

import {
  type HostApi,
  type HostNotification,
  type SessionOverview,
} from "../host/types.ts";
import { diffOverview } from "./overview-diff.ts";
import { pageTag, panelCsp, panelPage, parsePanelPath } from "./panel-page.ts";
import {
  infoResponse,
  MEDIA_REFRESH_MS,
  mediaCapHolds,
  mediaKey,
  mediaResponse,
  mintMediaCap,
  missingResponse,
  PANEL_INFO,
  PANEL_MEDIA,
  panelInfoBase,
  panelInfoSources,
  panelMediaBase,
  panelMediaSources,
  parsePanelMediaPath,
} from "./panel-media.ts";
import {
  PANEL_FILES,
  panelFilesBase,
  panelFilesSources,
  parsePanelFilesPath,
  sourcesFor,
  vendorSources,
} from "./panel-files.ts";
import { importMap, VENDOR, vendorResponse } from "./vendor.ts";
import {
  MODEL_FILES,
  MODEL_VIEW,
  modelDirectory,
  wholeModelPath,
} from "../host/model-paths.ts";
import {
  mintModelCap,
  modelCapDirectory,
  modelFilesBase,
  modelViewHtml,
  parseModelFilesPath,
} from "./model-view.ts";
import {
  type BrowserView,
  parseBrowserInput,
  parseViewControl,
  type Viewer,
} from "../browser/view.ts";
import { SERVICE_WORKER } from "./service-worker.ts";
import { ATTACHED_IMAGES, LOCAL_IMAGES } from "../host/images.ts";
import { LOCAL_FILES, parseLocalFileHref } from "../host/html-files.ts";
import { PANEL_PAST, parsePastPanelPath } from "../host/artifacts.ts";
import type { PageAssets } from "./assets.ts";
import { workingReport } from "./working.ts";
import {
  authorize,
  exactOrigin,
  KEY_HEADER,
  keyMatches,
  machineAddresses,
  onThisMachine,
  sameOrigin,
  SOCKET_PROTOCOL,
  socketKey,
} from "./auth.ts";
import { createApiV1Handler } from "./api-v1.ts";
import type { TokenStore } from "./tokens.ts";
import {
  type InstanceIdentity,
  tintedIcon,
  touchIconHref,
  touchIconKey,
} from "../shared/instance.ts";
import { JOIN_HEADER, joinAddress, joinScript } from "../machines/join.ts";
import { MACHINE_HEADER, MACHINE_KEY_HEADER } from "../machines/protocol.ts";
import {
  MAX_CATCH_UP,
  PAGE_SIZE,
  parseClientMessage,
  refusedCommandId,
  type ServerMessage,
  type UpdateStatus,
} from "./protocol.ts";

/** Where the pages learn of an update, and agree to it. */
export interface Updates {
  status(): UpdateStatus | null;
  /** Returns why the answer could not be taken, or null. */
  approve(
    commit: string,
    approved: boolean,
    now?: boolean,
    whenIdle?: boolean,
  ): string | null;
  /**
   * Hands a commit that failed its checks to a session to fix, at `issuedBy`'s
   * word. Resolves with why it could not, or null.
   */
  fix(commit: string, issuedBy: string): Promise<string | null>;
  /**
   * The user's Restart helm, from the page: the banner then offers a restart
   * onto the code that runs now. Returns why it could not, or null.
   */
  offerRestart(): string | null;
  subscribe(listener: () => void): () => void;
}

/** Where linked machines are let in. */
export interface MachineDoor {
  authenticate(name: string | null, key: string | null): Promise<boolean>;
  attach(name: string, socket: WebSocket): void;
  /** Links a new machine by the code it made. Throws with why not. */
  enrol(code: string): Promise<void>;
  /** helm's code as a gzipped tar, for a Mac that is joining. */
  source(): Promise<Uint8Array<ArrayBuffer>>;
}

export interface WebServerOptions {
  host: HostApi;
  /** Absent, no other Mac can be linked. */
  machines?: MachineDoor;
  /** Absent where helm cannot update itself. */
  updates?: Updates;
  port: number;
  allowedLogins: readonly string[];
  /**
   * What a page on this machine must present to open a WebSocket. Without
   * one, any local process may.
   */
  localKey?: string;
  /** Scoped API token store for `/api/v1` clients. */
  tokens?: TokenStore;
  /** Extra loopback browser origins allowed to call `/api/v1` with a token. */
  allowedOrigins?: readonly string[];
  /**
   * The page and its version. They can change while the server runs, and
   * every open page is told so it can reload.
   */
  assets: PageAssets;
  /** The time, for a panel's media capability. For tests. */
  now?: () => number;
  /** This Mac's own addresses (`machineAddresses`). For tests. */
  machineAddresses?: () => string[];
}

/** The header every response carries, so a page can notice a new server. */
export const VERSION_HEADER = "x-helm-version";

/**
 * A socket this far behind is dropped rather than buffered without bound.
 * Its page reconnects and catches up from the seq it holds.
 */
const MAX_BUFFERED_BYTES = 8_000_000;

type RowNotification = Extract<HostNotification, { type: "session" }>;

/**
 * The longest an overview's or a session row's change waits, gathered with
 * any that follow.
 */
const OVERVIEW_COALESCE_MS = 150;

interface Connection {
  socket: WebSocket;
  user: string;
  openSession: string | null;
  /** The page is on helm's own Mac (`onThisMachine`). */
  local: boolean;
  /**
   * The overview this page was last sent, so the next can go as a diff
   * (`overview-diff.ts`). Null until one is sent.
   */
  overview: { version: number; overview: SessionOverview } | null;
}

/**
 * Lets a browser install helm as an app of its own: on a phone's home screen,
 * in a Mac's Dock from Safari, or from Chrome. It then opens in a window with
 * no browser around it, which the system's window management treats as any
 * other app's.
 */
const MANIFEST = {
  name: "helm",
  short_name: "helm",
  id: "/",
  start_url: "/",
  scope: "/",
  display: "standalone",
  icons: [
    { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" },
  ],
};

/**
 * The manifest, under this helm's name when it has one, and with its own
 * Home Screen icon when it has a badge (src/shared/instance.ts).
 */
export function manifest(instance: InstanceIdentity): typeof MANIFEST {
  const key = touchIconKey(instance);
  const icons = key === undefined ? MANIFEST.icons : [
    { ...MANIFEST.icons[0], src: touchIconHref(key) },
    ...MANIFEST.icons.slice(1),
  ];
  return {
    ...MANIFEST,
    icons,
    ...(instance.name
      ? { name: `${instance.name} · helm`, short_name: instance.name }
      : {}),
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * A Home Screen icon a page drew, as bytes, if it is a PNG of a sensible
 * size: the page is trusted (it is helm's, behind `authorize()`), but what
 * it sends is checked all the same before helm serves it.
 */
export function touchIconPng(
  base64: string,
): Uint8Array<ArrayBuffer> | null {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (bytes.length > 128_000) return null;
  if (!PNG_SIGNATURE.every((byte, at) => bytes[at] === byte)) return null;
  return bytes;
}

/** The icon, its orange in this helm's colour when it has one. */
export function favicon(svg: string, instance: InstanceIdentity): string {
  return instance.color ? tintedIcon(svg, instance.color) : svg;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function shell(
  version: string,
  instance: InstanceIdentity = {},
): string {
  const v = encodeURIComponent(version);
  // The name before the page loads, and under its icon on a Home Screen.
  const name = escapeHtml(instance.name ?? "helm");
  const title = instance.name ? `${name} · helm` : "helm";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="color-scheme" content="light dark">
<meta name="helm-version" content="${version.replace(/[^\w.:+-]/g, "")}">
<title>${title}</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="${touchIconHref(touchIconKey(instance))}">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${name}">
<link rel="stylesheet" href="/assets/app.css?v=${v}">
<script type="module" src="/assets/app.js?v=${v}"></script>
</head>
<body><helm-app></helm-app></body>
</html>
`;
}

export function createHandler(options: WebServerOptions) {
  const { host, updates, assets } = options;
  const connections = new Set<Connection>();
  // The Home Screen icon a page last drew for this helm's badge, and the
  // identity it was drawn for (src/client/touch-icon.ts). In memory: after a
  // restart the first page to connect draws it again.
  let drawnIcon: { key: string; png: Uint8Array<ArrayBuffer> } | null = null;
  const apiV1 = createApiV1Handler({
    host,
    version: () => assets.version,
    localKey: options.localKey,
    tokens: options.tokens,
    allowedOrigins: options.allowedOrigins,
  });

  const send = (connection: Connection, message: ServerMessage) => {
    const { socket } = connection;
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      socket.close(1013, "too far behind");
      return;
    }
    socket.send(JSON.stringify(message));
  };

  // An overview as the page receives it, and as it stays when the host's
  // folds move on: a later diff is made against exactly what the page holds.
  const snapshot = (sessionId: string): SessionOverview | undefined => {
    const overview = host.sessionOverview(sessionId);
    return overview && JSON.parse(JSON.stringify(overview));
  };

  // The open session's overview, whole: on open, and when the page asks.
  const sendOverview = (connection: Connection, sessionId: string) => {
    const overview = snapshot(sessionId);
    if (!overview) return;
    const version = (connection.overview?.version ?? 0) + 1;
    connection.overview = { version, overview };
    send(connection, { type: "overview", overview, version });
  };

  // What changed since the overview this page holds, or the whole overview
  // if it holds another session's.
  const sendOverviewChange = (
    connection: Connection,
    overview: SessionOverview,
  ) => {
    const last = connection.overview;
    if (!last || last.overview.sessionId !== overview.sessionId) {
      const version = (last?.version ?? 0) + 1;
      connection.overview = { version, overview };
      send(connection, { type: "overview", overview, version });
      return;
    }
    const diff = diffOverview(last.overview, overview);
    if (!diff) return;
    const version = last.version + 1;
    connection.overview = { version, overview };
    send(connection, {
      type: "overview-diff",
      sessionId: overview.sessionId,
      base: last.version,
      version,
      diff,
    });
  };

  // Overviews that changed, sent at most once per OVERVIEW_COALESCE_MS: a
  // busy session's changes on most of its events, and a long family's
  // overview is tens of kilobytes to put together and to draw
  // (docs/perf.md).
  const changedOverviews = new Set<string>();
  let overviewTimer: ReturnType<typeof setTimeout> | undefined;
  const flushOverviews = () => {
    overviewTimer = undefined;
    const changed = [...changedOverviews];
    changedOverviews.clear();
    // Each overview is put together once, however many pages show it.
    const overviews = new Map<string, SessionOverview | undefined>();
    for (const connection of connections) {
      const open = connection.openSession;
      if (!open || !changed.includes(open)) continue;
      if (!overviews.has(open)) overviews.set(open, snapshot(open));
      const overview = overviews.get(open);
      if (overview) sendOverviewChange(connection, overview);
    }
  };

  // A session's row goes out at once, then at most once per
  // OVERVIEW_COALESCE_MS while it keeps changing, the newest winning: a busy
  // session's row changes on many of its events, and every page is sent it.
  const rows = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>;
      pending: RowNotification | null;
    }
  >();
  const sendRow = (notification: RowNotification) => {
    for (const connection of connections) send(connection, notification);
  };
  const throttleRow = (id: string, notification: RowNotification) => {
    const row = rows.get(id);
    if (row) {
      row.pending = notification;
      return;
    }
    sendRow(notification);
    const tick = () => {
      const row = rows.get(id)!;
      if (row.pending) {
        sendRow(row.pending);
        row.pending = null;
        row.timer = setTimeout(tick, OVERVIEW_COALESCE_MS);
      } else {
        rows.delete(id);
      }
    };
    rows.set(id, {
      timer: setTimeout(tick, OVERVIEW_COALESCE_MS),
      pending: null,
    });
  };

  const unsubscribe = host.subscribe((notification: HostNotification) => {
    if (notification.type === "session") {
      throttleRow(notification.session.id, notification);
      return;
    }
    if (notification.type === "overview") {
      for (const id of notification.sessionIds) changedOverviews.add(id);
      overviewTimer ??= setTimeout(flushOverviews, OVERVIEW_COALESCE_MS);
      return;
    }
    for (const connection of connections) {
      if (notification.type === "event") {
        if (connection.openSession === notification.event.sessionId) {
          send(connection, notification);
        }
      } else {
        send(connection, notification);
      }
    }
  });

  // A new page: each open one loads it, as after a restart, but nothing else
  // stops.
  const unsubscribeAssets = assets.subscribe(() => {
    for (const connection of connections) {
      send(connection, { type: "version", version: assets.version });
    }
  });

  const unsubscribeUpdates = updates?.subscribe(() => {
    const update = updates.status();
    for (const connection of connections) {
      send(connection, { type: "update", update });
    }
  });

  const onMessage = async (connection: Connection, data: unknown) => {
    if (typeof data !== "string") return;
    let message;
    try {
      message = parseClientMessage(data, connection.user);
    } catch (error) {
      const text = error instanceof Error ? error.message : "Bad message";
      // A command the parser refuses still gets its receipt: without one the
      // page keeps it pending and sends it again at every reconnect.
      const commandId = refusedCommandId(data);
      if (commandId) {
        send(connection, {
          type: "receipt",
          receipt: {
            commandId,
            sessionId: null,
            status: "failed",
            error: { code: "bad-command", message: text },
            updatedAt: new Date().toISOString(),
          },
        });
      } else send(connection, { type: "error", message: text });
      return;
    }
    switch (message.type) {
      case "open": {
        const { sessionId, afterSeq } = message;
        // Reading the log and starting to follow it happen in one
        // synchronous step, so no event falls between the two.
        connection.openSession = sessionId;
        const after = afterSeq === undefined
          ? undefined
          // One more than may be sent is enough to know it is too many.
          : host.eventsAfter(sessionId, afterSeq, MAX_CATCH_UP + 1);
        if (after && after.length <= MAX_CATCH_UP) {
          send(connection, {
            type: "events",
            sessionId,
            events: after,
            reset: false,
          });
        } else {
          const page = host.eventsTail(sessionId, PAGE_SIZE);
          send(connection, {
            type: "events",
            sessionId,
            events: page.events,
            reset: true,
            hasMoreBefore: page.hasMoreBefore,
          });
        }
        sendOverview(connection, sessionId);
        return;
      }
      case "close":
        connection.openSession = null;
        return;
      case "overview":
        if (connection.openSession === message.sessionId) {
          sendOverview(connection, message.sessionId);
        }
        return;
      case "landing": {
        const landing = await host.familyLanding(
          message.sessionId,
          message.fresh,
        );
        if (landing) send(connection, { type: "landing", landing });
        return;
      }
      case "panel-check": {
        // What a live panel's page would be served now, as a tag: its
        // files are read again, as when the page is served, so data that
        // changed is pushed and a failed read is said (`panelPage`).
        const { panelId, page } = message;
        const html = await host.panelPage(panelId, page);
        send(connection, {
          type: "panel-tag",
          panelId,
          ...(page !== undefined ? { page } : {}),
          ...(html !== undefined ? { tag: pageTag(html) } : {}),
        });
        return;
      }
      case "older": {
        const page = host.eventsBefore(
          message.sessionId,
          message.beforeSeq,
          PAGE_SIZE,
        );
        send(connection, {
          type: "older",
          sessionId: message.sessionId,
          events: page.events,
          hasMoreBefore: page.hasMoreBefore,
        });
        return;
      }
      case "ping": {
        send(connection, { type: "pong" });
        return;
      }
      case "front": {
        host.lookUpstream();
        return;
      }
      case "burn": {
        send(connection, { type: "burn", report: host.burn() });
        return;
      }
      case "indicator-key": {
        try {
          send(connection, {
            type: "indicator-key",
            key: await host.indicatorKey(),
          });
        } catch (error) {
          send(connection, {
            type: "indicator-key",
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      case "answers": {
        const page = host.answerHistory(message.sessionId, message.before);
        if (page) send(connection, { type: "answers", page });
        return;
      }
      case "details": {
        const details = await host.sessionDetails(
          message.sessionId,
          message.fresh,
        );
        if (details) send(connection, { type: "details", details });
        return;
      }
      case "artifacts": {
        const artifacts = host.artifacts(message.sessionId);
        if (artifacts) send(connection, { type: "artifacts", artifacts });
        return;
      }
      case "approve-update": {
        const refused = updates
          ? updates.approve(
            message.commit,
            message.approved,
            message.now,
            message.whenIdle,
          )
          : "helm cannot update itself here.";
        if (refused !== null) {
          send(connection, { type: "error", message: refused });
        }
        return;
      }
      case "restart-helm": {
        const refused = updates
          ? updates.offerRestart()
          : "helm cannot restart itself here.";
        if (refused !== null) {
          send(connection, { type: "error", message: refused });
        }
        return;
      }
      case "fix-update": {
        const refused = updates
          ? await updates.fix(message.commit, connection.user)
          : "helm cannot update itself here.";
        if (refused !== null) {
          send(connection, { type: "error", message: refused });
        }
        return;
      }
      case "directory":
        send(connection, {
          type: "directory",
          cwd: message.cwd,
          info: host.directoryInfo(message.cwd) ?? null,
          suggestions: host.folderSuggestions(message.cwd),
        });
        return;
      case "choose-folder":
        if (!connection.local) {
          send(connection, {
            type: "error",
            message: "The folder dialog opens only on helm's own Mac.",
          });
          return;
        }
        send(connection, {
          type: "folder-chosen",
          path: await host.chooseFolder(message.near),
        });
        return;
      case "touch-icon": {
        // Only for the identity helm has now: a page behind on a change
        // does not put back the old look.
        if (message.key !== touchIconKey(host.instance())) return;
        const png = touchIconPng(message.png);
        if (png) drawnIcon = { key: message.key, png };
        return;
      }
      case "claims":
        send(connection, {
          type: "claims-snapshot",
          snapshot: host.claims(message.claimId),
        });
        return;
      case "command": {
        const receipt = await host.execute(message.command);
        send(connection, { type: "receipt", receipt });
        return;
      }
    }
  };

  const upgrade = (request: Request, user: string): Response => {
    const local = onThisMachine(
      request.headers,
      user,
      options.machineAddresses ?? machineAddresses,
    );
    const offered = request.headers.get("sec-websocket-protocol") ?? "";
    const { socket, response } = Deno.upgradeWebSocket(
      request,
      offered.split(",").some((name) => name.trim() === SOCKET_PROTOCOL)
        ? { protocol: SOCKET_PROTOCOL }
        : {},
    );
    const connection: Connection = {
      socket,
      user,
      openSession: null,
      overview: null,
      local,
    };
    socket.onopen = () => {
      connections.add(connection);
      send(connection, {
        type: "hello",
        version: assets.version,
        user,
        onThisMachine: local,
        description: host.describe(),
        sessions: host.listSessions(),
        held: host.pendingHeldActs(),
        panels: host.openPanels(),
        limits: host.limits(),
        update: updates?.status() ?? null,
        claims: host.claimsSummary(),
      });
    };
    socket.onmessage = (event) => {
      onMessage(connection, event.data).catch((error) => {
        console.error("helm: handling a page message failed", error);
        send(connection, { type: "error", message: "Internal error" });
      });
    };
    socket.onclose = () => connections.delete(connection);
    socket.onerror = () => connections.delete(connection);
    return response;
  };

  /**
   * A new Mac joining (`machines/join.ts`). The Tailscale login is what lets
   * it: linking a Mac lets home act on that Mac, and lets it do nothing here.
   */
  const join = async (
    request: Request,
    door: MachineDoor,
    path: string,
    local: boolean,
    needsKey: boolean,
  ): Promise<Response> => {
    if (request.headers.has("origin")) {
      return new Response("Not for pages", { status: 403 });
    }
    if (
      needsKey &&
      !keyMatches(request.headers.get(KEY_HEADER), options.localKey!)
    ) {
      return new Response("A machine joins over the tailnet", { status: 403 });
    }
    const plain = { "cache-control": "no-store", "content-type": "text/plain" };
    if (path === "/join/enrol") {
      if (
        request.method !== "POST" || request.headers.get(JOIN_HEADER) !== "1"
      ) {
        return new Response("Run the script from /join", { status: 405 });
      }
      try {
        await door.enrol((await request.text()).slice(0, 200));
        return new Response("linked", { headers: plain });
      } catch (error) {
        return new Response(
          error instanceof Error ? error.message : String(error),
          { status: 409 },
        );
      }
    }
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405 });
    }
    if (path === "/join/source") {
      return new Response(await door.source(), {
        headers: { ...plain, "content-type": "application/gzip" },
      });
    }
    const home = joinAddress(request.headers, local);
    return home === null
      ? new Response("Open this at helm's tailnet address", { status: 400 })
      : new Response(joinScript(home, Deno.version.deno), { headers: plain });
  };

  /** A linked machine connecting. `authorize()` has already passed it. */
  const machine = async (
    request: Request,
    door: MachineDoor,
    needsKey: boolean,
  ): Promise<Response> => {
    // Browsers always say where a WebSocket comes from, and no page has
    // business here.
    if (request.headers.has("origin")) {
      return new Response("Not for pages", { status: 403 });
    }
    if (
      needsKey &&
      !keyMatches(request.headers.get(KEY_HEADER), options.localKey!)
    ) {
      return new Response("A machine connects over the tailnet", {
        status: 403,
      });
    }
    const name = request.headers.get(MACHINE_HEADER);
    if (
      !await door.authenticate(name, request.headers.get(MACHINE_KEY_HEADER))
    ) {
      return new Response("This machine is not linked, or its code is wrong", {
        status: 403,
      });
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const { socket, response } = Deno.upgradeWebSocket(request);
    door.attach(name!, socket);
    return response;
  };

  /**
   * The user's view of helm's browser. Each frame goes out as two messages:
   * its size as JSON, then the JPEG itself as bytes. The view is told who
   * has the browser in their hands as it changes, a dialog a page opened,
   * and the windows open. What comes back is a take-over, a resume or a
   * hand-back, and the user's own mouse and keys, a dialog's answer and a
   * window to show, which reach the tab only while this view holds it;
   * anything else is dropped. Nothing that comes in is logged, nor any
   * error it leads to: it can be a password, typed in secret mode or not.
   */
  const browser = (
    request: Request,
    view: BrowserView,
    user: string,
  ): Response => {
    const offered = request.headers.get("sec-websocket-protocol") ?? "";
    const { socket, response } = Deno.upgradeWebSocket(
      request,
      offered.split(",").some((name) => name.trim() === SOCKET_PROTOCOL)
        ? { protocol: SOCKET_PROTOCOL }
        : {},
    );
    let viewer: Viewer | null = null;
    const say = (message: Record<string, unknown>) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    };
    socket.onopen = () => {
      viewer = view.open(user, {
        frame(frame) {
          if (socket.readyState !== WebSocket.OPEN) return;
          // A slow link gets the newest picture, not a queue of old ones.
          if (socket.bufferedAmount > 2_000_000) return;
          say({ type: "size", width: frame.width, height: frame.height });
          socket.send(
            Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0)),
          );
        },
        state(state) {
          say({ type: "state", ...state });
        },
      });
    };
    const stop = () => {
      viewer?.close();
      viewer = null;
    };
    socket.onclose = stop;
    socket.onerror = stop;
    socket.onmessage = (event) => {
      if (
        !viewer || typeof event.data !== "string" ||
        event.data.length > 200_000
      ) return;
      let raw: unknown;
      try {
        raw = JSON.parse(event.data);
      } catch {
        return;
      }
      const control = parseViewControl(raw);
      if (control?.kind === "dialog") {
        viewer.answerDialog(control.id, control.accept, control.text);
        return;
      }
      if (control?.kind === "window") {
        viewer.showWindow(control.id);
        return;
      }
      if (control?.kind === "secret-mode") {
        viewer.secretMode(control.on);
        return;
      }
      if (control) {
        const held = (secret: string | null) =>
          say(secret ? { type: "held", secret } : { type: "not-held" });
        if (control.kind === "take-over") {
          viewer.takeOver().then(held, () => held(null));
        } else if (control.kind === "resume") {
          viewer.resume(control.secret).then(held, () => held(null));
        } else {
          viewer.handBack({
            clean: control.clean === true,
            clear: control.clear === true,
          }).catch(() => {});
        }
        return;
      }
      const input = parseBrowserInput(raw);
      if (input) viewer.input(input);
    };
    return response;
  };

  const headers = (contentType: string, hostHeader: string | null) => {
    // Safari does not let `'self'` cover WebSockets, so the socket's origin
    // is named. The host is echoed only if it is plainly a host.
    const wsHost = hostHeader && /^[\w.\-\[\]:]+$/.test(hostHeader)
      ? ` ws://${hostHeader} wss://${hostHeader}`
      : "";
    return {
      "content-type": contentType,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cross-origin-resource-policy": "same-origin",
      // Transcripts are untrusted text. Nothing may load from elsewhere, so
      // a hostile transcript cannot send anything out through an image or a
      // script.
      "content-security-policy": "default-src 'none'; script-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; img-src 'self' data:; manifest-src 'self'; " +
        `connect-src 'self'${wsHost}; base-uri 'none'; form-action 'none'; ` +
        "frame-src 'self'; frame-ancestors 'none'",
      [VERSION_HEADER]: assets.version,
    };
  };

  /**
   * A panel's page, for the frame helm's page puts it in, while it waits on
   * the human. Only helm's own page loads it: a browser says where a request
   * comes from, and a request from anywhere else is refused.
   */
  const panel = async (request: Request, url: URL): Promise<Response> => {
    if (request.headers.get("sec-fetch-site") !== "same-origin") {
      return new Response("Panels load only in helm's page", { status: 403 });
    }
    // A live panel's files are read again here, and another page under its
    // root is named by the address (`docs/agent-panels.md`, step 11).
    const named = parsePanelPath(url.pathname);
    if (!named) return new Response("Not found", { status: 404 });
    const { id } = named;
    const html = await host.panelPage(id, named.page);
    if (html === undefined) {
      return named.page === undefined
        ? new Response("This panel is no longer on show", { status: 404 })
        : new Response("Not found", { status: 404 });
    }
    // Each serving of the page carries a new right to read its session's
    // media (`panel-media.ts`), so a reloaded page never holds a dead one.
    // The same right reads the files its agent declared (`panel-files.ts`).
    const sources = panelMediaSources(id, request.headers);
    const cap = sources ? mintMediaCap(panelMediaKey, id, now()) : undefined;
    // Where a plain relative <img src> in a page that is a file is taken
    // from, as a browser would: the page's own directory.
    const dir = host.panelPageDir(id, named.page);
    const media = cap
      ? {
        base: panelMediaBase(id, cap),
        refreshMs: MEDIA_REFRESH_MS,
        files: panelFilesBase(id, cap),
        info: panelInfoBase(id, cap),
        ...(dir ? { dir } : {}),
      }
      : undefined;
    const map = importMap(assets.files.vendor);
    return new Response(panelPage(html, media, map, pageTag(html)), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": panelCsp(sources, {
          // Only a page given files reads at all; one given them later
          // reads them from its next load.
          filesSources: cap && host.panelReads(id)
            ? panelFilesSources(id, request.headers)
            : "",
          vendorSources: map ? vendorSources(request.headers) : "",
          infoSources: cap ? panelInfoSources(id, request.headers) : "",
        }),
      },
    });
  };

  /**
   * A closed panel's last page, or a kept version of a panel's page, viewed
   * again from the session's artifacts:
   * only by helm's own page, under a panel's policy, with no capability to
   * read media or files, and nothing it offers can be sent.
   */
  const pastPanel = async (request: Request, url: URL): Promise<Response> => {
    if (request.headers.get("sec-fetch-site") !== "same-origin") {
      return new Response("Panels load only in helm's page", { status: 403 });
    }
    const id = parsePastPanelPath(url.pathname);
    // `?v=` names a kept version of its page, open or closed.
    const v = url.searchParams.get("v");
    const version = v !== null && /^\d{1,15}$/.test(v) ? Number(v) : undefined;
    if (v !== null && version === undefined) {
      return new Response("Not found", { status: 404 });
    }
    const html = id === undefined
      ? undefined
      : await host.pastPanelHtml(id, version);
    if (html === undefined) return new Response("Not found", { status: 404 });
    const map = importMap(assets.files.vendor);
    return new Response(panelPage(html, undefined, map), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": panelCsp("", {
          vendorSources: map ? vendorSources(request.headers) : "",
        }),
      },
    });
  };

  const panelMediaKey = mediaKey(options.localKey);
  const now = options.now ?? Date.now;

  /**
   * A media file a panel's page shows by path. The page's origin is opaque,
   * so where the request comes from tells nothing; the capability in its
   * address does (`panel-media.ts`). Every refusal is the same answer: a
   * wrong or ended capability, a panel no longer on show, a file that is
   * missing, outside the session's directories, or not media.
   */
  const panelMedia = async (request: Request, url: URL): Promise<Response> => {
    const gone = () => new Response("Not found", { status: 404 });
    const named = parsePanelMediaPath(url.pathname);
    const path = url.searchParams.get("path");
    if (!named || !path) return gone();
    if (!mediaCapHolds(panelMediaKey, named.panelId, named.cap, now())) {
      return gone();
    }
    const media = await host.panelMedia(named.panelId, path);
    return media
      ? mediaResponse(
        media,
        request.headers.get("range"),
        false,
        request.headers.get("if-none-match"),
      )
      : gone();
  };

  /**
   * How old a file a panel's page shows or reads is, and how big
   * (`helm.fileInfo`, `<helm-live>`): a media file of its session's, or one
   * its agent declared for it, with helm's clock. Never the bytes. As for
   * media, the capability is the right, and every refusal is the same.
   */
  const panelInfo = async (url: URL): Promise<Response> => {
    const gone = () => new Response("Not found", { status: 404 });
    const named = parsePanelMediaPath(url.pathname, PANEL_INFO);
    const path = url.searchParams.get("path");
    if (!named || !path) return gone();
    if (!mediaCapHolds(panelMediaKey, named.panelId, named.cap, now())) {
      return gone();
    }
    const file = await host.panelMedia(named.panelId, path) ??
      await host.panelFile(named.panelId, path);
    if (file) return infoResponse(file, now());
    // The page's own picture would not load (`panel-page.ts`): it is told
    // why, in words it shows in its place, and helm keeps it for the
    // agent. Only a page holding the capability asks, of a path it names.
    if (url.searchParams.get("why") === "1") {
      const missing = await host.panelMediaMissing(named.panelId, path);
      if (missing) return missingResponse(missing);
    }
    return gone();
  };

  /**
   * A file a panel's page reads, which its agent declared for it. As for
   * media, the capability in the address is the right, and every refusal is
   * the same answer.
   */
  const panelFile = async (request: Request, url: URL): Promise<Response> => {
    const gone = () => new Response("Not found", { status: 404 });
    const named = parsePanelFilesPath(url.pathname);
    if (!named) return gone();
    if (!mediaCapHolds(panelMediaKey, named.panelId, named.cap, now())) {
      return gone();
    }
    const file = await host.panelFile(named.panelId, named.path);
    return file
      ? mediaResponse(
        file,
        request.headers.get("range"),
        true,
        request.headers.get("if-none-match"),
      )
      : gone();
  };

  /**
   * helm's viewer of a model a session's message names (`model-view.ts`).
   * Only helm's own page loads it, as a panel's page: it carries the right
   * to read the model's directory.
   */
  const modelView = (request: Request, url: URL): Response => {
    if (request.headers.get("sec-fetch-site") !== "same-origin") {
      return new Response("The viewer loads only in helm's page", {
        status: 403,
      });
    }
    let sessionId: string;
    try {
      sessionId = decodeURIComponent(url.pathname.slice(MODEL_VIEW.length));
    } catch {
      return new Response("Not found", { status: 404 });
    }
    const path = wholeModelPath(url.searchParams.get("path") ?? "");
    if (!sessionId || sessionId.includes("/") || !path) {
      return new Response("Not found", { status: 404 });
    }
    const cap = mintModelCap(
      panelMediaKey,
      sessionId,
      modelDirectory(path),
      now(),
    );
    const map = importMap(assets.files.vendor);
    const page = panelPage(
      modelViewHtml(path),
      {
        base: "",
        refreshMs: MEDIA_REFRESH_MS,
        files: modelFilesBase(sessionId, cap),
      },
      map,
    );
    return new Response(page, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": panelCsp("", {
          filesSources: /^[\w.-]+$/.test(sessionId)
            ? sourcesFor(`${MODEL_FILES}${sessionId}/`, request.headers)
            : "",
          vendorSources: map ? vendorSources(request.headers) : "",
        }),
      },
    });
  };

  /** A model, or a file beside it, its viewer reads. One answer for all refusals. */
  const modelFile = async (request: Request, url: URL): Promise<Response> => {
    const gone = () => new Response("Not found", { status: 404 });
    const named = parseModelFilesPath(url.pathname);
    if (!named) return gone();
    const dir = modelCapDirectory(
      panelMediaKey,
      named.sessionId,
      named.path,
      named.cap,
      now(),
    );
    if (!dir) return gone();
    const file = await host.modelFile(named.sessionId, named.path, dir);
    return file
      ? mediaResponse(
        file,
        request.headers.get("range"),
        true,
        request.headers.get("if-none-match"),
      )
      : gone();
  };

  /**
   * An image attached to a message, for the transcript to show. Like a
   * panel, only helm's own page may load it: its address is unguessable,
   * and a request from another site is refused all the same.
   */
  const attached = (request: Request, url: URL): Response => {
    if (request.headers.get("sec-fetch-site") !== "same-origin") {
      return new Response("Attachments load only in helm's page", {
        status: 403,
      });
    }
    const ref = decodeURIComponent(url.pathname.slice(ATTACHED_IMAGES.length));
    const image = host.attachedImage(ref);
    if (!image) return new Response("Not found", { status: 404 });
    return new Response(image.data, {
      headers: {
        "content-type": image.type,
        // Never changed once written.
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "referrer-policy": "no-referrer",
      },
    });
  };

  /**
   * An image an agent's message names by its path, for the transcript to
   * show. Only helm's own page may load it, and the host serves it only
   * from the directories that session works in.
   */
  const local = (request: Request, url: URL): Response => {
    if (request.headers.get("sec-fetch-site") !== "same-origin") {
      return new Response("Images load only in helm's page", { status: 403 });
    }
    const sessionId = decodeURIComponent(
      url.pathname.slice(LOCAL_IMAGES.length),
    );
    const path = url.searchParams.get("path");
    const image = path ? host.localImage(sessionId, path) : undefined;
    if (!image) return new Response("Not found", { status: 404 });
    return new Response(image.data, {
      headers: {
        "content-type": image.type,
        // The file may change under the same path.
        "cache-control": "private, no-cache",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "referrer-policy": "no-referrer",
      },
    });
  };

  /**
   * An HTML page an agent's message names, or a file it loads beside it
   * (`src/host/local-files.ts` says which), for a tab or the side panel.
   * Unlike an image it is opened in a tab, by a link, or loaded by the page
   * itself from an opaque origin, so where the request comes from is not
   * asked. What makes it safe is the sandbox: the page runs its scripts in
   * an origin of its own, so it can read nothing of helm's and call nothing
   * of helm's that a page on any other site could not.
   */
  const localFile = async (request: Request, url: URL): Promise<Response> => {
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405 });
    }
    const named = parseLocalFileHref(url.pathname);
    const file = named && await host.localFile(named.sessionId, named.path);
    if (!file) return new Response("Not found", { status: 404 });
    return new Response(file.data, {
      headers: {
        "content-type": file.type,
        // The file may change under the same path.
        "cache-control": "private, no-cache",
        "x-content-type-options": "nosniff",
        "content-security-policy": LOCAL_FILE_CSP,
        // Its own requests elsewhere do not carry the session's id.
        "referrer-policy": "no-referrer",
      },
    });
  };

  const handler = (request: Request): Response | Promise<Response> => {
    const auth = authorize(request.headers, options.allowedLogins);
    if (!auth.ok) return new Response(auth.reason, { status: 403 });
    const url = new URL(request.url);
    const hostHeader = request.headers.get("host");
    const { localKey } = options;
    // A Tailscale login is its own proof. The local user has none, so it
    // presents the key.
    const needsKey = auth.user === "local" && localKey !== undefined;
    if (
      options.machines && /^\/join(\/source|\/enrol)?$/.test(url.pathname)
    ) {
      return join(
        request,
        options.machines,
        url.pathname,
        auth.user === "local",
        needsKey,
      );
    }
    if (url.pathname.startsWith("/api/v1/")) {
      return apiV1.handle(request, url, auth.user);
    }
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405 });
    }
    const { version } = assets;
    const files = assets.files;
    switch (url.pathname) {
      case "/":
        return new Response(shell(version, host.instance()), {
          headers: headers("text/html; charset=utf-8", hostHeader),
        });
      case "/assets/app.js":
        return new Response(files.script, {
          headers: headers("text/javascript; charset=utf-8", hostHeader),
        });
      case "/assets/app.css":
        return new Response(files.styles, {
          headers: headers("text/css; charset=utf-8", hostHeader),
        });
      case "/favicon.svg":
        if (files.favicon === undefined) break;
        // `?plain`: helm's own, for the page to tint as it draws.
        return new Response(
          url.searchParams.has("plain")
            ? files.favicon
            : favicon(files.favicon, host.instance()),
          { headers: headers("image/svg+xml", hostHeader) },
        );
      case "/apple-touch-icon.png": {
        // This helm's own while a page's drawing matches its identity; else,
        // and with `?plain`, helm's.
        const drawn = !url.searchParams.has("plain") &&
            drawnIcon?.key === touchIconKey(host.instance())
          ? drawnIcon?.png
          : undefined;
        const png = drawn ?? files.touchIcon;
        if (png === undefined) break;
        return new Response(png, {
          headers: headers("image/png", hostHeader),
        });
      }
      case "/manifest.webmanifest":
        return new Response(JSON.stringify(manifest(host.instance())), {
          headers: headers("application/manifest+json", hostHeader),
        });
      case "/sw.js":
        // Covers a reload while helm is restarting (service-worker.ts).
        return new Response(SERVICE_WORKER, {
          headers: headers("text/javascript; charset=utf-8", hostHeader),
        });
      case "/version":
        return Response.json({ version }, {
          headers: headers("application/json", hostHeader),
        });
      case "/whoami":
        // Lets a page learn, before it tries a socket, whether the key it
        // holds is the one wanted.
        return Response.json({
          user: auth.user,
          keyOk: !needsKey ||
            keyMatches(request.headers.get(KEY_HEADER), localKey),
        }, { headers: headers("application/json", hostHeader) });
      case "/working":
        // The Mac app asks before it quits (apps/macos). It names sessions,
        // so the local user presents the key, as a page's socket does.
        if (
          needsKey && !keyMatches(request.headers.get(KEY_HEADER), localKey)
        ) {
          return new Response("The local key is missing or wrong", {
            status: 403,
          });
        }
        return Response.json(workingReport(host.listSessions()), {
          headers: headers("application/json", hostHeader),
        });
      case "/ws":
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response("Expected a WebSocket", { status: 426 });
        }
        if (!sameOrigin(request.headers)) {
          return new Response("Cross-origin WebSocket refused", {
            status: 403,
          });
        }
        if (needsKey && !keyMatches(socketKey(request.headers), localKey)) {
          return new Response("The local key is missing or wrong", {
            status: 403,
          });
        }
        return upgrade(request, auth.user);
      case "/machine":
        if (!options.machines) break;
        return machine(request, options.machines, needsKey);
      case "/browser": {
        const view = host.browserView();
        if (!view) break;
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response("Expected a WebSocket", { status: 426 });
        }
        // It acts as the user in their signed-in browser: only helm's own
        // page, at exactly the address it is served on.
        if (!exactOrigin(request.headers, auth.user)) {
          return new Response("Cross-origin WebSocket refused", {
            status: 403,
          });
        }
        if (needsKey && !keyMatches(socketKey(request.headers), localKey)) {
          return new Response("The local key is missing or wrong", {
            status: 403,
          });
        }
        return browser(request, view, auth.user);
      }
    }
    if (url.pathname.startsWith("/panel/")) return panel(request, url);
    if (url.pathname.startsWith(PANEL_PAST)) return pastPanel(request, url);
    if (url.pathname.startsWith(PANEL_MEDIA)) return panelMedia(request, url);
    if (url.pathname.startsWith(PANEL_FILES)) return panelFile(request, url);
    if (url.pathname.startsWith(PANEL_INFO)) return panelInfo(url);
    if (url.pathname.startsWith(MODEL_VIEW)) return modelView(request, url);
    if (url.pathname.startsWith(MODEL_FILES)) return modelFile(request, url);
    if (url.pathname.startsWith(VENDOR)) {
      return vendorResponse(assets.files.vendor, url.pathname);
    }
    if (url.pathname.startsWith(ATTACHED_IMAGES)) return attached(request, url);
    if (url.pathname.startsWith(LOCAL_IMAGES)) return local(request, url);
    if (url.pathname.startsWith(LOCAL_FILES)) return localFile(request, url);
    return new Response("Not found", { status: 404 });
  };

  return {
    handler,
    /** Closes every socket and stops listening to the host. */
    close() {
      apiV1.close();
      unsubscribe();
      clearTimeout(overviewTimer);
      for (const { timer } of rows.values()) clearTimeout(timer);
      unsubscribeAssets();
      unsubscribeUpdates?.();
      for (const { socket } of connections) {
        try {
          socket.close(1001, "server stopping");
        } catch {
          // Already closed.
        }
      }
      connections.clear();
    },
  };
}

/**
 * What an agent's HTML page runs under, in a tab or in helm's panel: its
 * scripts run, in an opaque origin (no `allow-same-origin`), so it cannot
 * read helm's storage or local key nor read helm's answers; no popups, no
 * forms, no navigating the page around it.
 *
 * It may load from the network, as a preview pulling a library from a CDN
 * would: a trade-off taken on purpose. So a hostile page could tell a server
 * it was opened, and its address; what it could carry off of the user's is
 * bounded by what is served (`src/host/local-files.ts`). No
 * `frame-ancestors`: WebKit may weigh it against the opaque origin and
 * refuse helm's own panel, and a sandboxed page framed elsewhere gains
 * nothing. Never add `Access-Control-Allow-Origin` to make a page's module
 * scripts or `fetch` work: every site could then read what is served.
 */
export const LOCAL_FILE_CSP = "sandbox allow-scripts";

/** Serves on loopback only. helm must never listen on another interface. */
export function serve(options: WebServerOptions) {
  const web = createHandler(options);
  const server = Deno.serve({
    hostname: "127.0.0.1",
    port: options.port,
    onListen: ({ port }) =>
      console.log(`helm ${options.assets.version} on http://127.0.0.1:${port}`),
  }, web.handler);
  return {
    port: (server.addr as Deno.NetAddr).port,
    async stop() {
      web.close();
      await server.shutdown();
    },
  };
}
