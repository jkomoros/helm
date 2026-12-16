/**
 * Whether a provider's rate-limit report says a session is spending usage
 * credits: the pay-as-you-go billing past a subscription's own limits
 * (Claude's "extra usage", Codex's credits). helm stops a session the moment
 * it sees one, unless the human allowed it; see `overage` on a session.
 *
 * Only what the provider itself reports is read. Pure, so it is tested apart
 * from the host.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ALLOWED = new Set(["allowed", "allowed_warning"]);

/**
 * Claude's `rate_limit_event.rate_limit_info` (`SDKRateLimitInfo`): it says
 * it is using overage (`isUsingOverage`, `overageInUse`), or reports the
 * `overage` window itself as letting requests through, or a window of the
 * plan's own refusing while overage would let the next request through.
 */
export function claudeSpendsCredits(info: unknown): boolean {
  if (!isRecord(info)) return false;
  if (info.isUsingOverage === true || info.overageInUse === true) return true;
  if (info.rateLimitType === "overage" && ALLOWED.has(String(info.status))) {
    return true;
  }
  return info.status === "rejected" &&
    ALLOWED.has(String(info.overageStatus));
}

/**
 * A Codex `account/rateLimits/updated` snapshot (`RateLimitSnapshot`). Codex
 * has no "using credits" flag: it spends credits once a window of the plan
 * is used up and the account has credits to spend. That is what is read
 * here: a window at 100%, or the plan's limit reported reached, with
 * credits to draw on.
 */
export function codexSpendsCredits(snapshot: unknown): boolean {
  if (!isRecord(snapshot) || !isRecord(snapshot.credits)) return false;
  const { credits } = snapshot;
  if (credits.hasCredits !== true && credits.unlimited !== true) return false;
  const exhausted = ["primary", "secondary"].some((key) => {
    const window = snapshot[key];
    return isRecord(window) && typeof window.usedPercent === "number" &&
      window.usedPercent >= 100;
  });
  return exhausted || snapshot.rateLimitReachedType === "rate_limit_reached";
}
