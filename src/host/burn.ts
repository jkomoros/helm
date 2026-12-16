/**
 * The burn watch's judgement, pure: given what each family of sessions did
 * in the last hour and how fast each account's usage climbed, which family
 * burns suspiciously fast, on which signal, and whether so fast that helm
 * throttles it by itself. The bus gathers the figures and acts on the
 * answer (`Bus.checkBurn`). See docs/bus-convergence.md, "Burn watch".
 */

/** The thresholds, from `bus` in the config. 0 turns a signal off. */
export interface BurnThresholds {
  /** Turns the bus started in one family in the last hour. */
  burnTurnsPerHour: number;
  /** Sessions agents started, helm-wide, in the last hour. */
  burnSpawnsPerHour: number;
  /** Sessions agents started that are working at once, helm-wide. */
  burnWorking: number;
  /** Points a 5-hour window of one account climbed in the last hour. */
  burnFiveHourPerHour: number;
  /** Points a weekly window of one account climbed in the last hour. */
  burnWeeklyPerHour: number;
  /** At this many times a threshold, helm throttles by itself. 0: never. */
  burnAutoFactor: number;
}

/** What one family did, as the watch reads it. */
export interface FamilyBurn {
  root: string;
  /** Turns the bus started in it in the last hour. */
  turns: number;
  /** Sessions an agent of it started in the last hour. */
  spawns: number;
  /** Sessions an agent of it started that are working now, by profile. */
  working: Map<string, number>;
}

/** How far one window of one account climbed in the last hour, in points. */
export interface UsageClimb {
  profile: string;
  window: string;
  climb: number;
}

export interface BurnFinding {
  root: string;
  signal: "turns" | "spawns" | "working" | "usage";
  /** For the user: what is burning, and how fast against what. */
  detail: string;
  rate: number;
  threshold: number;
  /** At `burnAutoFactor` times the threshold or more. */
  extreme: boolean;
}

/** The weekly windows; every other window is held to the 5-hour figure. */
function weekly(window: string): boolean {
  return window.includes("seven_day");
}

function windowName(window: string): string {
  return weekly(window) ? "weekly" : "5-hour";
}

/**
 * The worst finding per family, worst first. A helm-wide figure (spawns,
 * working, an account's usage) is laid on the family that does the most of
 * it: the one a throttle would slow most. An account's climb is laid only
 * on a family with sessions working on it; a climb from the user's own
 * sessions alone is theirs to see in the usage panel, and none of the
 * watch's business.
 */
export function assessBurn(
  families: FamilyBurn[],
  climbs: UsageClimb[],
  config: BurnThresholds,
): BurnFinding[] {
  const findings: BurnFinding[] = [];
  const found = (
    root: string,
    signal: BurnFinding["signal"],
    detail: string,
    rate: number,
    threshold: number,
  ) => {
    if (!(threshold > 0) || rate <= threshold) return;
    findings.push({
      root,
      signal,
      detail,
      rate,
      threshold,
      extreme: config.burnAutoFactor > 0 &&
        rate >= threshold * config.burnAutoFactor,
    });
  };
  const most = (score: (family: FamilyBurn) => number) => {
    let best: FamilyBurn | null = null;
    for (const family of families) {
      if (score(family) > 0 && (!best || score(family) > score(best))) {
        best = family;
      }
    }
    return best;
  };
  const sum = (counts: Map<string, number>) =>
    [...counts.values()].reduce((a, b) => a + b, 0);

  for (const family of families) {
    found(
      family.root,
      "turns",
      `${family.turns} turns started over the bus in the last hour ` +
        `(flagged past ${config.burnTurnsPerHour})`,
      family.turns,
      config.burnTurnsPerHour,
    );
  }
  const spawns = families.reduce((total, family) => total + family.spawns, 0);
  const spawner = most((family) => family.spawns);
  if (spawner) {
    found(
      spawner.root,
      "spawns",
      `agents started ${spawns} sessions in the last hour, ` +
        `${spawner.spawns} of them in this family ` +
        `(flagged past ${config.burnSpawnsPerHour})`,
      spawns,
      config.burnSpawnsPerHour,
    );
  }
  const working = families.reduce((n, family) => n + sum(family.working), 0);
  const busiest = most((family) => sum(family.working));
  if (busiest) {
    found(
      busiest.root,
      "working",
      `${working} sessions agents started are working at once, ` +
        `${sum(busiest.working)} of them in this family ` +
        `(flagged past ${config.burnWorking})`,
      working,
      config.burnWorking,
    );
  }
  for (const { profile, window, climb } of climbs) {
    const on = most((family) => family.working.get(profile) ?? 0);
    if (!on) continue;
    const threshold = weekly(window)
      ? config.burnWeeklyPerHour
      : config.burnFiveHourPerHour;
    found(
      on.root,
      "usage",
      `${profile}'s ${windowName(window)} usage climbed ${Math.round(climb)} ` +
        `points in the last hour (flagged past ${threshold})`,
      climb,
      threshold,
    );
  }

  // The worst per family: the furthest past its threshold.
  const worst = new Map<string, BurnFinding>();
  const ratio = (finding: BurnFinding) => finding.rate / finding.threshold;
  for (const finding of findings) {
    const had = worst.get(finding.root);
    if (!had || ratio(finding) > ratio(had)) worst.set(finding.root, finding);
  }
  return [...worst.values()].sort((a, b) => ratio(b) - ratio(a));
}

/**
 * How far a figure climbed over the last hour, from samples taken about
 * once a minute: now less the oldest sample within the hour. A fall (a
 * window that reset) counts as no climb. Too few minutes read low, never
 * high, so a restart can only miss a burn for a while.
 */
export function climbOver(
  samples: { at: number; value: number }[],
  now: number,
  value: number,
): number {
  const since = now - 3_600_000;
  const oldest = samples.find((sample) => sample.at >= since);
  if (!oldest) return 0;
  return Math.max(0, value - oldest.value);
}
