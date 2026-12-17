/**
 * Claude's weekly limit on one model, apart from its weekly limit on all of
 * them. A rate-limit event reports it under `usageScopes`, by an opaque id:
 * as `claimed` when the session's own model counts against it, else among
 * `others`. The id names no model; sessions that claim it run the top-tier
 * model (Fable), so the page names it so. Pure, so it is tested apart.
 */

import type { ProfileLimit } from "./types.ts";

/** The window helm records the scoped weekly limit as. */
export const SCOPE_WINDOW = "seven_day_scope";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The scoped weekly limit in Claude's `rate_limit_info`, in the shape a
 * window is written in. Null when it reports none, or more than one scope
 * among `others` (which would be which is not known).
 */
export function claudeScopeLimit(
  info: unknown,
): Pick<ProfileLimit, "status" | "utilization" | "resetsAt"> | null {
  if (!isRecord(info) || !isRecord(info.usageScopes)) return null;
  const scopes = info.usageScopes;
  let scope: unknown = scopes.claimed;
  if (!isRecord(scope)) {
    const others = isRecord(scopes.others) ? Object.values(scopes.others) : [];
    if (others.length !== 1) return null;
    scope = others[0];
  }
  if (!isRecord(scope) || typeof scope.utilization !== "number") return null;
  return {
    status: scope.at_limit === true ? "rejected" : "allowed",
    utilization: scope.utilization,
    resetsAt: typeof scope.resets_at === "number" ? scope.resets_at : null,
  };
}
