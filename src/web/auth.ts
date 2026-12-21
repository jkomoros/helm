/**
 * Who may talk to helm. helm runs commands on this Mac for whoever reaches
 * it, so this is the whole security boundary on the network side.
 *
 * helm binds loopback only. A request therefore comes from one of two places:
 *
 * 1. A process on this machine, directly. It carries no proxy headers and
 *    names a loopback host. It is `local`. To open a WebSocket, which is
 *    where everything helm can do happens, it must also present this
 *    install's local key (see `LOCAL_KEY_FILE`): otherwise any process on
 *    the Mac could drive helm, including an agent helm is running, which
 *    could then allow its own held acts.
 * 2. `tailscale serve`, proxying a tailnet device. Tailscale strips any
 *    `Tailscale-User-Login` the client sent and sets its own for a logged-in
 *    user, so the header is trusted, and must name an allowlisted login.
 *
 * Everything else is refused: a proxied request with no login (a tagged
 * device, or Funnel traffic from the internet), a login not on the list, and a
 * direct request naming a non-loopback host (DNS rebinding from a web page).
 */

export const LOGIN_HEADER = "tailscale-user-login";

/** The file in the data directory holding the local key, mode 0600. */
export const LOCAL_KEY_FILE = "local-key";
/** The header a page presents the key in on an ordinary request. */
export const KEY_HEADER = "x-helm-key";
/** The WebSocket subprotocol every page offers, and the server selects. */
export const SOCKET_PROTOCOL = "helm";
/**
 * A page presents the key on a WebSocket upgrade as a second subprotocol
 * with this prefix: the one place a browser lets a page put a value on an
 * upgrade request without it being a URL or a cookie. A cookie would not do:
 * cookies ignore ports, so every other server on 127.0.0.1 would be sent it.
 */
export const KEY_PROTOCOL_PREFIX = "helm-key.";
/**
 * A browser client on another loopback origin (a second UI) presents its
 * scoped `/api/v1` token on a WebSocket upgrade as a subprotocol with this
 * prefix, just as helm's own page presents `helm-key.`.
 */
export const TOKEN_PROTOCOL_PREFIX = "helm-token.";
/** The WebSocket subprotocol `/api/v1/ws` selects when offered. */
export const API_V1_PROTOCOL = "helm-v1";

/** Reads this install's local key, making one on first use. */
export function loadLocalKey(dataDir: string): string {
  const path = `${dataDir}/${LOCAL_KEY_FILE}`;
  try {
    const key = Deno.readTextFileSync(path).trim();
    if (/^[0-9a-f]{64}$/.test(key)) return key;
  } catch {
    // Not made yet.
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  Deno.writeTextFileSync(path, `${key}\n`, { mode: 0o600 });
  Deno.chmodSync(path, 0o600);
  return key;
}

/** The key offered among a WebSocket upgrade's subprotocols, if any. */
export function socketKey(headers: Headers): string | null {
  const offered = (headers.get("sec-websocket-protocol") ?? "").split(",")
    .map((protocol) => protocol.trim());
  const carrier = offered.find((name) => name.startsWith(KEY_PROTOCOL_PREFIX));
  return carrier ? carrier.slice(KEY_PROTOCOL_PREFIX.length) : null;
}

/** The scoped API token offered via `Authorization: Bearer <token>`, if any. */
export function bearerToken(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  return match ? match[1] : null;
}

/** The scoped API token offered among a WebSocket upgrade's subprotocols, if any. */
export function socketToken(headers: Headers): string | null {
  const offered = (headers.get("sec-websocket-protocol") ?? "").split(",")
    .map((protocol) => protocol.trim());
  const carrier = offered.find((name) =>
    name.startsWith(TOKEN_PROTOCOL_PREFIX)
  );
  return carrier ? carrier.slice(TOKEN_PROTOCOL_PREFIX.length) : null;
}

/**
 * Whether `origin` is a valid loopback HTTP origin (`http://127.0.0.1:<port>`,
 * `http://localhost:<port>`, or `http://[::1]:<port>`), suitable for
 * `allowedOrigins` in `helm.config.json`. Never accepts wildcards, paths, or
 * non-loopback hosts.
 */
export function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.origin !== origin) return false;
  return isLoopbackHost(url.host);
}

/**
 * Whether a request's `Origin` header is allowed for `/api/v1`: absent (a
 * non-browser HTTP client), `sameOrigin`, or an exact match in `allowedOrigins`.
 */
export function originAllowed(
  headers: Headers,
  allowedOrigins: readonly string[],
): { ok: boolean; origin: string | null; crossOrigin: boolean } {
  const origin = headers.get("origin");
  if (!origin) return { ok: true, origin: null, crossOrigin: false };
  if (sameOrigin(headers)) return { ok: true, origin, crossOrigin: false };
  if (allowedOrigins.includes(origin)) {
    return { ok: true, origin, crossOrigin: true };
  }
  return { ok: false, origin, crossOrigin: true };
}

export { keyMatches } from "../shared/keys.ts";

/** Headers a reverse proxy adds; a direct local request has none of them. */
const PROXY_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "forwarded",
  "via",
  "tailscale-user-name",
  "tailscale-user-profile-pic",
  "tailscale-headers-info",
  "tailscale-funnel-request",
];

export type AuthResult =
  | { ok: true; user: string }
  | { ok: false; reason: string };

export function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return name === "127.0.0.1" || name === "localhost" || name === "[::1]";
}

export function authorize(
  headers: Headers,
  allowedLogins: readonly string[],
): AuthResult {
  const login = headers.get(LOGIN_HEADER);
  if (login !== null) {
    const normalized = login.trim().toLowerCase();
    if (normalized && allowedLogins.includes(normalized)) {
      return { ok: true, user: normalized };
    }
    return { ok: false, reason: "This Tailscale login is not allowed." };
  }
  const proxied = PROXY_HEADERS.find((name) => headers.has(name));
  if (proxied) {
    return {
      ok: false,
      reason: "A proxied request must carry a Tailscale user login.",
    };
  }
  if (!isLoopbackHost(headers.get("host"))) {
    return { ok: false, reason: "A direct request must name a loopback host." };
  }
  return { ok: true, user: "local" };
}

/**
 * Whether an authorized request comes from a browser on this Mac: a local
 * one, or a tailnet one whose address (the last `X-Forwarded-For` entry,
 * the one `tailscale serve` adds) is one of this Mac's own. Only what opens
 * on this Mac's screen, such as its folder dialog, goes by it: it widens
 * nothing a page may do.
 */
export function onThisMachine(
  headers: Headers,
  user: string,
  ownAddresses: () => string[],
): boolean {
  if (user === "local") return true;
  const forwarded = headers.get("x-forwarded-for");
  if (!forwarded) return false;
  const last = forwarded.split(",").pop()!.trim().replace(/^\[|\]$/g, "");
  return last !== "" && ownAddresses().includes(last);
}

/** This Mac's own addresses, on every interface. */
export function machineAddresses(): string[] {
  try {
    return Deno.networkInterfaces().map((each) =>
      each.address.replace(/%.*$/, "")
    );
  } catch {
    return [];
  }
}

/**
 * Whether a WebSocket upgrade comes from helm's own page. Browsers send
 * cookies and reach loopback from any site, and do not apply the same-origin
 * policy to WebSockets, so without this any web page open on an allowed
 * device could drive helm. A browser always sends `Origin` on an upgrade and
 * a page cannot forge it.
 */
export function sameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (!origin) return false;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const hosts = [headers.get("host"), headers.get("x-forwarded-host")]
    .filter((host): host is string => host !== null)
    .map((host) => host.toLowerCase());
  // The default port is left off one side or the other depending on who
  // wrote the header.
  const bare = (host: string) => host.replace(/:(443|80)$/, "");
  return hosts.some((host) => bare(host) === bare(originHost));
}

/**
 * Whether a WebSocket upgrade comes from helm's own page at exactly the
 * address it is served on: the scheme as well as the host and port. A local
 * page is served over plain HTTP on loopback; `tailscale serve` serves the
 * tailnet over HTTPS. Stricter than `sameOrigin()`, which compares hosts
 * alone; used where a socket acts as the user in their signed-in browser.
 */
export function exactOrigin(headers: Headers, user: string): boolean {
  const origin = headers.get("origin");
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  const scheme = user === "local" ? "http:" : "https:";
  if (url.protocol !== scheme) return false;
  const hosts =
    (user === "local"
      ? [headers.get("host")]
      : [headers.get("x-forwarded-host"), headers.get("host")])
      .filter((host): host is string => host !== null)
      .map((host) => host.toLowerCase());
  const bare = (host: string) =>
    host.replace(scheme === "https:" ? /:443$/ : /:80$/, "");
  return hosts.some((host) => bare(host) === bare(url.host.toLowerCase()));
}
