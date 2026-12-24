/**
 * Usage-limit resets: a credit a provider grants an account, which the user
 * may spend to refill its limits before they reset by themselves
 * (docs/limit-resets.md). Each provider reports them in its own usage
 * answer, the one helm already reads; this turns each into one shape. Pure,
 * so it is tested apart from the drivers.
 *
 * Only Codex's shape has been seen filled in. Antigravity's field names are
 * its CLI's own, and Claude's block is undocumented, so both are read
 * tolerantly and the provider's block is kept beside what helm made of it.
 */

import { isRecord } from "./json-rpc.ts";
import type { ReportedResets, ResetOffer } from "./types.ts";

/** How much of a provider's block is kept for the page. */
const RAW_LIMIT = 2000;

function rawOf(block: unknown): string {
  const text = JSON.stringify(block) ?? "";
  return text.length > RAW_LIMIT ? `${text.slice(0, RAW_LIMIT)}…` : text;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A count a provider gave: a whole number of zero or more, else null. */
function count(value: unknown): number | null {
  const number = typeof value === "string" && /^\d+$/.test(value)
    ? Number(value)
    : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 0
    ? Math.floor(number)
    : null;
}

/** An instant a provider gave, as ISO: a date string, or seconds or ms. */
function instant(value: unknown): string | null {
  const ms = typeof value === "number"
    ? (value > 1e11 ? value : value * 1000)
    : typeof value === "string"
    ? Date.parse(value)
    : NaN;
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function report(offers: ResetOffer[], raw?: string): ReportedResets {
  return {
    available: offers.reduce((sum, offer) => sum + offer.count, 0),
    offers: offers.toSorted((a, b) =>
      (a.expiresAt ?? "9999").localeCompare(b.expiresAt ?? "9999")
    ),
    ...(raw === undefined ? {} : { raw }),
  };
}

/**
 * The reset credits in Codex's `account/rateLimits/read` answer. Null when
 * it carries no word of them (an older app-server); none is a count of 0.
 */
export function parseCodexResets(native: unknown): ReportedResets | null {
  const block = isRecord(native) ? native.rateLimitResetCredits : null;
  if (!isRecord(block)) return null;
  const total = count(block.availableCount);
  const credits = Array.isArray(block.credits)
    ? block.credits.filter(isRecord)
    : null;
  if (credits === null) {
    if (total === null) return null;
    return report(
      total > 0
        ? [{
          id: null,
          label: "Reset",
          description: null,
          count: total,
          expiresAt: null,
        }]
        : [],
    );
  }
  return report(credits.flatMap((credit): ResetOffer[] => {
    if (credit.status !== "available" && credit.status !== "redeeming") {
      return [];
    }
    return [{
      id: text(credit.id),
      label: text(credit.title) ?? "Reset",
      description: text(credit.description),
      count: 1,
      expiresAt: instant(credit.expiresAt),
      ...(credit.status === "redeeming" ? { pending: true as const } : {}),
    }];
  }));
}

/** An enum's name as words: `FAMILY_MANAGER_ONLY` is "family manager only". */
function words(name: string): string {
  return name.replace(/^BANKED_QUOTA_RESET_INELIGIBLE_REASON_/, "")
    .replaceAll("_", " ").toLowerCase();
}

/**
 * The banked resets in `agy usage --json`'s data. Null when it names none:
 * the CLI leaves the field out then, so "none" and "an older CLI" read the
 * same.
 */
export function parseAntigravityResets(data: unknown): ReportedResets | null {
  const block = isRecord(data) ? data.banked_resets : null;
  if (!Array.isArray(block)) return null;
  const offers = block.filter(isRecord).flatMap((each): ResetOffer[] => {
    const left = count(each.remaining_count) ?? count(each.claimable_count) ??
      1;
    if (left === 0) return [];
    const reason = text(each.ineligible_reason);
    return [{
      id: text(each.reset_id),
      label: text(each.display_label) ?? "Banked reset",
      description: null,
      count: left,
      expiresAt: instant(each.expire_time),
      ...(reason && !reason.endsWith("UNSPECIFIED")
        ? { blocked: words(reason) }
        : {}),
    }];
  });
  return report(offers, rawOf(block));
}

const LABEL_KEYS = ["kind", "type", "name", "label", "title", "display_name"];
const COUNT_KEYS = [
  "left",
  "remaining",
  "count",
  "resets_left",
  "reset_count",
  "available",
  "available_count",
];
const EXPIRY_KEYS = [
  "expires_at",
  "expire_time",
  "use_by",
  "deadline",
  "until",
  "expires",
];

function firstOf<T>(
  record: Record<string, unknown>,
  keys: string[],
  read: (value: unknown) => T | null,
): T | null {
  for (const key of keys) {
    const value = read(record[key]);
    if (value !== null) return value;
  }
  return null;
}

/** Every record inside a value's arrays, at any depth. */
function listed(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return null;
  let found: Record<string, unknown>[] | null = null;
  for (const inner of Object.values(value)) {
    const records = listed(inner);
    if (records) found = [...found ?? [], ...records];
  }
  return found;
}

/**
 * The limit resets in Claude's `/usage` answer: its `rate_limits` carries
 * them in a block of their own (`cedar_ember`), null on an account with
 * none. The block is undocumented and has not been seen filled in, so this
 * reads what it recognises (a kind, how many are left, a use-by date) from
 * each listed record, or from the block itself, and keeps the block. A
 * block helm cannot read at all still counts as one reset: better a badge
 * that says too little than none.
 */
export function parseClaudeResets(native: unknown): ReportedResets | null {
  const limits = isRecord(native) ? native.rate_limits : null;
  const block = isRecord(limits) ? limits.cedar_ember : null;
  if (block === null || block === undefined || block === false) return null;
  const records = listed(block) ?? (isRecord(block) ? [block] : []);
  const offers = records.flatMap((each): ResetOffer[] => {
    const left = firstOf(each, COUNT_KEYS, count) ?? 1;
    if (left === 0) return [];
    return [{
      id: text(each.id),
      label: firstOf(each, LABEL_KEYS, text) ?? "Limit reset",
      description: text(each.description),
      count: left,
      expiresAt: firstOf(each, EXPIRY_KEYS, instant),
    }];
  });
  const unread = records.length === 0 && listed(block) === null;
  return report(
    unread
      ? [{
        id: null,
        label: "Limit reset",
        description: null,
        count: 1,
        expiresAt: null,
      }]
      : offers,
    rawOf(block),
  );
}
