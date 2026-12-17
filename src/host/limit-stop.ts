/**
 * A turn cut off by the provider's usage limit: recognised from the error
 * the turn ended on, with the time the limit lifts when the provider says it.
 * helm then pauses the session and resumes it once the limit lifts, on the
 * same account (docs/limit-stop.md). Pure, so it is tested apart from the
 * host.
 */

import { acpTurnEnd } from "./acp.ts";
import { dialectOf } from "./dialect.ts";
import { PROVIDERS } from "./providers.ts";
import type { ProviderId } from "./types.ts";

/**
 * The window helm records a limit stop under, beside the provider's own: a
 * refusing one until the reset, so the account counts as blocked
 * (`blockedUntil`, src/client/usage.ts) even when the provider reported no
 * figures.
 */
export const LIMIT_STOP_WINDOW = "limit_stop";

/** How long after the reset helm resumes, so the provider has caught up. */
export const RESUME_MARGIN_MS = 2 * 60_000;
/** With no reset to go by, the first retry; each one after waits twice as long. */
export const FIRST_BACKOFF_MS = 30 * 60_000;
export const MAX_BACKOFF_MS = 4 * 3_600_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The error a turn-ending event reports, in words; null for an event that
 * is not one. Claude's error result (or an assistant message the binary
 * marked as an error), Codex's failed turn or error notification, ACP's
 * error reply to a prompt, and helm's own `helm.error`.
 */
export function turnErrorText(kind: string, native: unknown): string | null {
  if (!isRecord(native)) return null;
  if (kind === "helm.error") {
    return typeof native.message === "string" ? native.message : null;
  }
  switch (dialectOf(native)) {
    case "claude": {
      if (native.type === "result") {
        if (native.subtype === "success" && native.is_error !== true) {
          return null;
        }
        const errors = Array.isArray(native.errors)
          ? native.errors.map(String).join("\n")
          : "";
        const result = typeof native.result === "string" ? native.result : "";
        return [result, errors].filter(Boolean).join("\n") || null;
      }
      if (native.type === "assistant" && typeof native.error === "string") {
        const content = isRecord(native.message) &&
            Array.isArray(native.message.content)
          ? native.message.content
          : [];
        const text = content.flatMap((block) =>
          isRecord(block) && typeof block.text === "string" ? [block.text] : []
        ).join("\n");
        return `${native.error}: ${text}`;
      }
      return null;
    }
    case "codex": {
      const params = isRecord(native.params) ? native.params : {};
      const error = native.method === "error"
        ? params.error
        : native.method === "turn/completed" && isRecord(params.turn)
        ? params.turn.error
        : null;
      if (!isRecord(error)) return null;
      const info = typeof error.codexErrorInfo === "string"
        ? ` (${error.codexErrorInfo})`
        : isRecord(error.codexErrorInfo)
        ? ` (${Object.keys(error.codexErrorInfo).join(", ")})`
        : "";
      return `${String(error.message ?? "")}${info}`;
    }
    case "acp":
      return acpTurnEnd(native)?.error ?? null;
    default:
      return null;
  }
}

/**
 * A provider's notice of its usage limit given as the turn's own last words
 * rather than as an error: Gemini's CLI ends the turn normally on
 * "⚠ Individual quota reached … Resets in 2h21m55s." The warning sign and
 * the shortness keep an agent's own words about some limit from counting.
 */
export function limitNoticeText(text: string | null): string | null {
  const trimmed = text?.trim() ?? "";
  return trimmed.startsWith("\u26a0") && trimmed.length <= 500 ? trimmed : null;
}

/** Words that say a usage limit stopped it, not a context or other limit. */
const LIMIT_WORDS = new RegExp(
  [
    String.raw`usage[ _-]?limit`,
    "usagelimitexceeded",
    String.raw`rate[ _-]?limit`,
    String.raw`hit your (?:usage )?limit`,
    String.raw`(?:session|weekly|5-hour|five-hour|daily|opus|sonnet) limit`,
    String.raw`quota (?:reached|exceeded|exhausted)`,
    "resource_exhausted",
    String.raw`out of (?:extra )?usage`,
  ].join("|"),
  "i",
);

/** A limit stop, as the error said it. */
export interface LimitStop {
  /** When the limit lifts, ms; null when the error did not say. */
  resetsAt: number | null;
  /** The error, in a line, for the log. */
  text: string;
}

/**
 * Whether an error is a usage limit's, and when it lifts if it says:
 * "Resets in 2h20m13s", "try again in 3 days 1 hour", "resets 3pm
 * (Europe/London)", "try again at 3:04 PM", or a trailing `|<epoch>`.
 */
export function parseLimitStop(text: string, now: number): LimitStop | null {
  if (!LIMIT_WORDS.test(text) || /context (?:window|limit)/i.test(text)) {
    return null;
  }
  return {
    resetsAt: epochIn(text) ?? spanIn(text, now) ?? clockIn(text, now),
    text: text.replace(/\s+/g, " ").trim().slice(0, 300),
  };
}

function epochIn(text: string): number | null {
  const match = /\|(\d{10})\b/.exec(text);
  return match ? Number(match[1]) * 1000 : null;
}

const UNIT_MS: [RegExp, number][] = [
  [/^d/i, 86_400_000],
  [/^h/i, 3_600_000],
  [/^m/i, 60_000],
  [/^s/i, 1000],
];

function spanIn(text: string, now: number): number | null {
  const lead =
    /(?:resets?|try(?: again)?|again|available|lifts?)\s+in\s+((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*(?:and\s+)?)+)/i
      .exec(text);
  if (!lead) return null;
  let total = 0;
  for (
    const part of lead[1].matchAll(
      /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi,
    )
  ) {
    const unit = UNIT_MS.find(([pattern]) => pattern.test(part[2]));
    if (unit) total += Number(part[1]) * unit[1];
  }
  return total > 0 ? now + total : null;
}

/** "resets 3pm (Europe/London)", "try again at 3:04 PM", "resets at 15:00". */
function clockIn(text: string, now: number): number | null {
  const match =
    /(?:resets?|try again|until|lifts?)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*\(([A-Za-z_]+\/[A-Za-z_/+-]+)\))?/i
      .exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const half = match[3]?.toLowerCase().replaceAll(".", "");
  if (!half && !match[2]) return null;
  if (half === "pm" && hour < 12) hour += 12;
  if (half === "am" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  const zone = match[4] && validZone(match[4]) ? match[4] : null;
  for (let days = 0; days < 2; days++) {
    const at = wallClock(now, days, hour, minute, zone);
    if (at > now) return at;
  }
  return null;
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The time `hour:minute`, `days` after today, in `zone` (null: local). */
function wallClock(
  now: number,
  days: number,
  hour: number,
  minute: number,
  zone: string | null,
): number {
  if (!zone) {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, minute, 0, 0);
    return date.getTime();
  }
  const parts = zoned(now, zone);
  const guess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day + days,
    hour,
    minute,
  );
  // The zone's offset at that moment, read back from the formatter.
  const seen = zoned(guess, zone);
  const offset = Date.UTC(
    seen.year,
    seen.month - 1,
    seen.day,
    seen.hour,
    seen.minute,
  ) - Math.floor(guess / 60_000) * 60_000;
  return guess - offset;
}

function zoned(at: number, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(at).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

/**
 * When helm resumes a session a limit stopped: the reset the error gave,
 * else the latest reset of the account's refusing windows, else a backoff
 * that doubles with each stop in a row (`previousBackoff`), capped. Always
 * a little after, so the provider has caught up.
 */
export function resumeAt(
  stop: LimitStop,
  refusing: readonly { resetsAt: number | null }[],
  now: number,
  previousBackoff: number | null,
): { at: number; backoffMs: number | null } {
  const known = stop.resetsAt ??
    refusing.reduce<number | null>((latest, each) => {
      const at = each.resetsAt === null ? null : each.resetsAt * 1000;
      return at !== null && at > now && (latest === null || at > latest)
        ? at
        : latest;
    }, null);
  if (known !== null && known > now) {
    return { at: known + RESUME_MARGIN_MS, backoffMs: null };
  }
  // The error gave a reset that has already passed (a stop helm only now
  // looks at, from before it was restarted): resume shortly.
  if (stop.resetsAt !== null) {
    return { at: now + RESUME_MARGIN_MS, backoffMs: null };
  }
  const backoffMs = previousBackoff === null
    ? FIRST_BACKOFF_MS
    : Math.min(previousBackoff * 2, MAX_BACKOFF_MS);
  return { at: now + backoffMs, backoffMs };
}

/** A provider's name, for people and agents. */
export function providerLabel(provider: string): string {
  return PROVIDERS[provider as ProviderId]?.label ?? provider;
}

/** The prompt that resumes a session a limit stopped. */
export function resumePrompt(provider: string, byUser: boolean): string {
  provider = providerLabel(provider);
  return byUser
    ? `Resumed by the user: your last turn was cut off by ${provider}'s ` +
      "usage limit, which may not have reset yet. Carry on where you " +
      "stopped."
    : `Your last turn was cut off by ${provider}'s usage limit, which has ` +
      "now reset. Carry on where you stopped.";
}

/** A clock time for an agent: "12:02" today, "Fri 12:02" later. */
export function clockFor(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${date.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
}

/** Why a child on a provider whose every account is blocked is refused. */
export function blockedRefusal(
  provider: string,
  until: number,
  now: number,
): string {
  return `all ${providerLabel(provider)} accounts are at their usage limit ` +
    `until ~${clockFor(until, now)}; use another provider or wait.`;
}
