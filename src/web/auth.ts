/**
 * Who may talk to helm. helm runs commands on this Mac for whoever reaches
 * it, so this is the whole security boundary on the network side.
 *
 * helm binds loopback only. A request therefore comes from one of two places:
 *
 * 1. A process on this machine, directly. It carries no proxy headers and
 *    names a loopback host. Anything already running as this user could do
 *    worse than use helm, so it is accepted as `local`.
 * 2. `tailscale serve`, proxying a tailnet device. Tailscale strips any
 *    `Tailscale-User-Login` the client sent and sets its own for a logged-in
 *    user, so the header is trusted, and must name an allowlisted login.
 *
 * Everything else is refused: a proxied request with no login (a tagged
 * device, or Funnel traffic from the internet), a login not on the list, and a
 * direct request naming a non-loopback host (DNS rebinding from a web page).
 */

export const LOGIN_HEADER = "tailscale-user-login";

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
