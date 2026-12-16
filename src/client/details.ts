/**
 * The details rail beside an open session: whether it is open, and how it
 * words what it shows.
 */

import { checksText } from "../host/checks.ts";
import type { PullSummary, SessionDetails } from "../host/types.ts";

const STORE = "helm.details";
/** Narrower than this, the rail covers the transcript instead of sitting beside it. */
export const RAIL_BESIDE_MIN_WIDTH = 1100;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

/**
 * Whether the rail is open. Kept for the browser, not the tab: it is how this
 * reader likes the page, not where they were. Until chosen, open where there
 * is room for it beside the transcript.
 */
export class DetailsPreference {
  #storage: Storage | null;
  open: boolean;

  constructor(storage: Storage | null, wide: boolean) {
    this.#storage = storage;
    let saved: string | null = null;
    try {
      saved = storage?.getItem(STORE) ?? null;
    } catch {
      // Unreadable: the default.
    }
    this.open = saved === null ? wide : saved === "open";
  }

  toggle(): void {
    this.open = !this.open;
    try {
      this.#storage?.setItem(STORE, this.open ? "open" : "closed");
    } catch {
      // Kept for this page only.
    }
  }
}

/** One mark on a pull request: its state, its checks, its review. */
export interface PullBadge {
  label: string;
  /** `good`, `bad`, `pending` or `quiet`, which the stylesheet colors. */
  tone: "good" | "bad" | "pending" | "quiet";
  title: string;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** What the rail says about a pull request, most important first. */
export function pullBadges(pull: PullSummary): PullBadge[] {
  const badges: PullBadge[] = [];
  switch (pull.state) {
    case "open":
      badges.push({ label: "open", tone: "good", title: "Open" });
      break;
    case "draft":
      badges.push({ label: "draft", tone: "quiet", title: "Draft" });
      break;
    case "merged":
      badges.push({ label: "merged", tone: "quiet", title: "Merged" });
      break;
    case "closed":
      badges.push({ label: "closed", tone: "quiet", title: "Closed unmerged" });
      break;
  }
  // Checks and review matter only while it can still change.
  if (pull.state === "open" || pull.state === "draft") {
    const counts = [
      pull.failed > 0 && `${pull.failed} failing`,
      pull.pending > 0 && `${pull.pending} pending`,
      pull.passed > 0 && `${pull.passed} passing`,
    ].filter(Boolean).join(", ");
    if (pull.checks === "failing") {
      badges.push({ label: checksText(pull), tone: "bad", title: counts });
    } else if (pull.checks === "pending") {
      badges.push({ label: checksText(pull), tone: "pending", title: counts });
    } else if (pull.checks === "passing") {
      badges.push({
        label: "checks pass",
        tone: "good",
        title: plural(pull.passed, "check") + " passing",
      });
    }
    if (pull.review === "approved") {
      badges.push({ label: "approved", tone: "good", title: "Approved" });
    } else if (pull.review === "changes-requested") {
      badges.push({
        label: "changes requested",
        tone: "bad",
        title: "A reviewer asked for changes",
      });
    } else if (pull.review === "review-required") {
      badges.push({
        label: "needs review",
        tone: "pending",
        title: "A review is required before it can merge",
      });
    }
    if (pull.conflicting) {
      badges.push({
        label: "conflicts",
        tone: "bad",
        title: "It cannot merge cleanly into its base",
      });
    }
  }
  return badges;
}

/** How long ago, in the fewest words: `just now`, `4 min ago`, `2 h ago`. */
export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86_400)} d ago`;
}

/** Open pull requests, and the rest, which the rail shows quieter. */
export function splitPulls(
  details: SessionDetails | undefined,
): { live: PullSummary[]; done: PullSummary[] } {
  const pulls = details?.pulls ?? [];
  return {
    live: pulls.filter((pull) =>
      pull.state === "open" || pull.state === "draft"
    ),
    done: pulls.filter((pull) =>
      pull.state === "merged" || pull.state === "closed"
    ),
  };
}
