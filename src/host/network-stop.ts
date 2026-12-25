/**
 * A turn cut off by a lost network connection: recognised from the error the
 * turn ended on, so helm can pause the session and resume it once the
 * connection is back (docs/network-stop.md). Pure, so it is tested apart from
 * the host.
 *
 * Why: when the machine loses its connection mid-turn, each provider's CLI
 * gives up after its own retries and ends the turn on an error ("Can't reach
 * the API server (ENOTFOUND)", "stream disconnected", "fetch failed"). Left
 * alone, the session sits idle until someone pokes it.
 */

import { acpTurnEnd } from "./acp.ts";
import { dialectOf } from "./dialect.ts";
import { parseLimitStop, providerLabel, turnErrorText } from "./limit-stop.ts";

/**
 * The waits between resumes, by attempt: 1, 2, 5 and 10 minutes, then
 * longer, so an outage of hours does not loop. Attempts helm holds while
 * the machine has no network at all do not count.
 */
export const NETWORK_BACKOFF_MS = [1, 2, 5, 10, 10, 30, 30, 60, 60, 60].map(
  (minutes) => minutes * 60_000,
);
/** Past this many stops in a row, helm stops resuming: the user decides. */
export const MAX_NETWORK_RESUMES = NETWORK_BACKOFF_MS.length;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Words of a connection that failed, as Node, Rust and the CLIs say it. */
const NETWORK_WORDS = new RegExp(
  [
    "ENOTFOUND",
    "EAI_AGAIN",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "ENETDOWN",
    "getaddrinfo",
    String.raw`can'?t reach the API`,
    String.raw`unable to connect to (?:the )?API`,
    String.raw`API Error: (?:Connection error|Request timed out)`,
    "fetch failed",
    "socket hang up",
    String.raw`network (?:error|is unreachable)`,
    // Antigravity's notice: "There was a network issue connecting to the
    // server, please try again."
    String.raw`network issue connecting`,
    "stream disconnected",
    "error sending request",
    String.raw`dns error`,
    "failed to lookup address",
    "connection (?:refused|reset|closed before)",
    // Codex's own names for the failure.
    "httpConnectionFailed",
    "responseStreamConnectionFailed",
    "responseStreamDisconnected",
  ].join("|"),
  "i",
);

/** Words that make it something else: a sign-in or permission failure. */
const NOT_NETWORK = new RegExp(
  [
    String.raw`\b40[13]\b`,
    "unauthori[sz]ed",
    "authentication_error",
    "invalid api key",
    String.raw`token (?:has )?expired`,
    "forbidden",
    String.raw`context (?:window|limit)`,
  ].join("|"),
  "i",
);

/** Whether an error, in words, is a lost connection's and nothing else's. */
export function isNetworkError(text: string): boolean {
  if (!NETWORK_WORDS.test(text) || NOT_NETWORK.test(text)) return false;
  return parseLimitStop(text, 0) === null;
}

/**
 * The error a turn-ending event reports, for this purpose: as
 * `turnErrorText`, but a Codex error it will retry is not an end, and ACP's
 * error carries its details too (Gemini says "fetch failed" there).
 */
export function networkErrorText(kind: string, native: unknown): string | null {
  if (!isRecord(native)) return null;
  if (kind !== "helm.error") {
    const dialect = dialectOf(native);
    if (
      dialect === "codex" && native.method === "error" &&
      isRecord(native.params) && native.params.willRetry === true
    ) return null;
    if (dialect === "acp" && acpTurnEnd(native)?.error) {
      const error = native.error as Record<string, unknown>;
      return [
        String(error.message ?? ""),
        error.data === undefined ? "" : JSON.stringify(error.data),
      ].filter(Boolean).join(" ");
    }
  }
  return turnErrorText(kind, native);
}

/**
 * A turn's last words that are a CLI's notice of the failure rather than
 * the agent's own: Claude ends some turns normally on "API Error: …", and
 * Antigravity on "⚠ There was a network issue …" with an ordinary
 * end_turn. Only short ones that start so, so an agent's words about a
 * network error (say, in a build it ran) never count.
 */
export function networkNoticeText(text: string | null): string | null {
  const trimmed = text?.trim() ?? "";
  return /^(?:(?:✕\s*)?\[?API Error\b|⚠\uFE0F?\s*There was a network issue\b)/i
      .test(trimmed) &&
      trimmed.length <= 500 && isNetworkError(trimmed)
    ? trimmed
    : null;
}

/** When a resume after `attempt` stops in a row (from 1) falls due. */
export function networkResumeAt(attempt: number, now: number): number {
  const index = Math.min(attempt, NETWORK_BACKOFF_MS.length) - 1;
  return now + NETWORK_BACKOFF_MS[Math.max(0, index)];
}

/** The start of every network resume prompt, to tell a resumed turn. */
export const NETWORK_RESUME_LEAD = "Your last turn was cut off by a lost " +
  "network connection";

/**
 * The prompt that resumes a session the network cut off; `dropped` names
 * a park of the agent's that the pause replaced.
 */
export function networkResumePrompt(
  provider: string,
  byUser: boolean,
  dropped?: string,
): string {
  const park = dropped === undefined
    ? ""
    : ` Your park_until wait (for: ${dropped}) was dropped when the ` +
      "network cut you off: call park_until again if you still wait on it.";
  return (byUser
    ? `Resumed by the user: ${NETWORK_RESUME_LEAD[0].toLowerCase()}${
      NETWORK_RESUME_LEAD.slice(1)
    } to ${providerLabel(provider)}, which may not be back yet. Carry on ` +
      "where you stopped."
    : `${NETWORK_RESUME_LEAD} to ${providerLabel(provider)}; it looks back ` +
      "now. Carry on where you stopped.") + park;
}

/**
 * Whether the machine has a network at all: an interface up with an
 * address that is not loopback, link-local or a VPN's own (a tailnet's
 * 100.64/10 and fc00::/7 stay up offline). Sends nothing anywhere; it
 * cannot tell a dead upstream from a live one, which the backoff covers.
 * Null when it cannot look.
 */
export function hasNetwork(
  interfaces: () => Deno.NetworkInterfaceInfo[] = Deno.networkInterfaces,
): boolean | null {
  try {
    return interfaces().some((each) =>
      each.family === "IPv4"
        ? !/^(?:127\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/
          .test(each.address)
        : each.address !== "::1" && !/^(?:fe80:|f[cd])/i.test(each.address)
    );
  } catch {
    return null;
  }
}
