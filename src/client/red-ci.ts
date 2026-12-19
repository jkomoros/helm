/**
 * The words of the red CI watch's cards (docs/red-ci.md), pure so the tests
 * read them without a page.
 */

import type { RedCiCard, RedCiStatus } from "../host/types.ts";

/** "14:02" today, else "Dec 15 14:02". */
export function sinceLabel(since: string, now = new Date()): string {
  const at = new Date(since);
  const time = at.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return at.toDateString() === now.toDateString()
    ? time
    : `${
      at.toLocaleDateString([], { month: "short", day: "numeric" })
    } ${time}`;
}

/** "owner/name main is red · lint, e2e · since abc1234, 14:02". */
export function redCardText(card: RedCiCard, now = new Date()): string {
  const workflows = card.workflows.map((w) => w.name).join(", ");
  const since = `since ${card.sha.slice(0, 7)}, ${sinceLabel(card.since, now)}`;
  switch (card.state) {
    case "red":
      return `${card.repo} main is red · ${workflows} · ${since} · no one ` +
        "on it yet";
    case "owned":
      return `${card.repo} main is red · ${ownerText(card)}`;
    case "fixing":
      return `${card.repo} main red · fixing in`;
    case "claimed":
      return `${card.repo} main red · claimed: ${card.claim ?? ""}`;
  }
}

/**
 * "Fix lint is on it (PR #12)", "bob is on it (PR #12)": who helm found on
 * the break, by session title or GitHub login.
 */
export function ownerText(card: RedCiCard): string {
  const owner = card.owner ?? {};
  const who = owner.session?.title ?? owner.login ?? "someone";
  if (owner.landed) {
    return `${who}'s fix landed${
      owner.pr ? ` (PR #${owner.pr.number})` : ""
    }, CI pending`;
  }
  const what = owner.pr
    ? ` (PR #${owner.pr.number})`
    : owner.claim
    ? " (claimed)"
    : "";
  return `${who} is on it${what}`;
}

/** The cards that wait on the user: only those offered, not yet answered. */
export function redWaiting(status: RedCiStatus): RedCiCard[] {
  return status.cards.filter((card) => card.state === "red");
}

/** Repositories newly waiting on the user, for a chime. */
export function newlyRed(before: RedCiStatus, after: RedCiStatus): string[] {
  const known = new Set(
    redWaiting(before).map((card) => `${card.repo}@${card.sha}`),
  );
  return redWaiting(after).filter((card) =>
    !known.has(`${card.repo}@${card.sha}`)
  ).map((card) => card.repo);
}

/** The repository turned off whose primary checkout a session works in. */
export function offFor(
  status: RedCiStatus,
  repoRoot: string,
): string | null {
  return status.off.find((entry) => entry.root === repoRoot)?.repo ?? null;
}
