/**
 * What `helm_status` tells an agent: the picture of helm's own updates that
 * the page's banner shows the user (which commit runs, what is on offer or
 * being checked, whether the user accepted it and how, the drain, quiet).
 *
 * An orchestrator had no way to see it, so it guessed whether helm had
 * restarted and parked on a timer. This is built from the same status the
 * banner is, and quotes the banner's own words (`updateText`), so the two
 * never disagree.
 */

import { updateText } from "../shared/banner-text.ts";
import type { UpdateStatus } from "../shared/update.ts";
import type { CheckoutReport, KeepAwakeStatus, QuietStatus } from "./types.ts";
import { type UpstreamStatus, upstreamText } from "../upstream.ts";

export interface HelmStatusInput {
  /** The commit whose code is live now; null if helm does not know. */
  running: string | null;
  /** The commit helm's checkout is at; null if it cannot tell. */
  head: string | null;
  /** The deployer's status, as the pages get it. */
  update: UpdateStatus | null;
  /**
   * The check of a commit under way, and since when (ms), whether or not
   * the banner shows it; left out or null, none.
   */
  check?: { commit: string; since: number } | null;
  quiet: QuietStatus;
  /** Keep awake, on a helm that can hold the Mac awake. */
  keepAwake?: KeepAwakeStatus;
  /** What is out of place in the checkout, or null. */
  checkout: CheckoutReport | null;
  /** What the last look at origin's main found; left out, nothing. */
  upstream?: UpstreamStatus | null;
  now: number;
}

const short = (commit: string) => commit.slice(0, 7);

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 120) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function clock(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16) + " UTC";
}

/** Plain lines, for an agent. */
export function helmStatusText(input: HelmStatusInput): string {
  const { running, head, update, quiet, checkout, now } = input;
  const out: string[] = [];
  out.push(`helm runs ${running ? short(running) : "an unknown commit"}.`);
  if (head) {
    out.push(
      head === running
        ? "Its checkout's main is at the same commit."
        : `Its checkout's main is at ${short(head)}.`,
    );
  }
  if (input.upstream) out.push(...upstreamText(input.upstream, now));
  out.push(
    "Changes to the page alone are served at once, without a restart, and " +
      "are never offered as an update.",
  );

  if (quiet.demo) {
    out.push(
      `Quiet mode is on (a demo until ${clock(quiet.demo.until)}): helm ` +
        "checks and restarts nothing until it ends.",
    );
  } else if (quiet.lowBattery !== null) {
    out.push(
      `The battery is low (${quiet.lowBattery}%): helm checks and restarts ` +
        "nothing until it charges.",
    );
  } else {
    out.push("Quiet mode is off.");
  }

  if (input.keepAwake) {
    out.push(
      input.keepAwake.on
        ? `Keep awake is on. ${input.keepAwake.line}`
        : "Keep awake is off (the user's switch): the Mac may sleep.",
    );
  }

  if (input.keepAwake?.locked === true) {
    out.push(
      "The Mac's screen is locked: GUI apps, screen capture and computer " +
        "use won't work until the user unlocks it.",
    );
  } else if (input.keepAwake?.locked === false) {
    out.push("The Mac's screen is unlocked.");
  }

  if (checkout) {
    out.push(
      `helm's checkout has ${checkout.files.length} changed file(s) outside ` +
        "a worktree; the page offers “Move to a worktree”.",
    );
  }

  // The banner shows a check only once something is on offer; an agent is
  // told of one whatever the banner shows, so that a check that never ends
  // is seen as that, not as nothing to do.
  const check = input.check ?? null;
  const checkLine = check &&
    `${short(check.commit)} is being checked, for ${
        ago(now - check.since)
      }. helm stops a check that runs past an hour and refuses its commit; ` +
      "the next commit that lands is checked as usual.";

  if (!update) {
    if (checkLine) {
      out.push(checkLine, "Nothing is on offer until a check passes.");
    } else if (
      head && running && head !== running && !quiet.demo &&
      quiet.lowBattery === null
    ) {
      out.push(
        `No update is on offer, and ${short(head)} is not being checked: ` +
          "helm checks a commit within seconds of the checkout moving to " +
          "it. If this lasts, the user's Restart helm (in the ⋯ menu) " +
          "starts helm again, and it checks the checkout's commit then.",
      );
    } else {
      out.push("No update is on offer or being checked.");
    }
    return out.join("\n");
  }

  const banner = updateText(update);
  out.push("", `Update: ${short(update.commit)}`);
  if (update.dirty) {
    out.push("State: not tried, the checkout has changes outside a worktree.");
  } else if (update.problem !== null) {
    out.push(
      `State: failed its checks (${
        update.problem.split("\n").find((line) => line.trim())?.trim() ??
          "no output"
      }). helm stays on the running version.`,
    );
  } else if (update.checking) {
    out.push("State: being checked.");
    if (update.passed) {
      out.push(`${short(update.passed)} passed before it and is on offer.`);
    }
  } else {
    out.push("State: passed its checks, on offer.");
  }
  if (checkLine && check!.commit !== update.commit) out.push(checkLine);
  if (update.failure && update.failure.commit !== update.commit) {
    out.push(
      `${short(update.failure.commit)} failed its checks after it.`,
    );
  }
  if (update.changes.length > 0) {
    out.push(`It adds: ${update.changes.join("; ")}`);
  }

  if (update.restarting) {
    out.push("helm is restarting onto it now.");
  } else if (update.approved) {
    const how = update.now
      ? "now"
      : update.whenIdle
      ? "when idle (once no session is mid-turn)"
      : "once the orchestrator's sub-agents land";
    out.push(`The user accepted it: ${how}.`);
  } else if (update.problem === null && !update.dirty) {
    out.push("The user has not accepted it.");
  }
  if (!update.canRestart) {
    out.push("Nothing would start helm again, so a human restarts it by hand.");
  }
  if (update.waitingFor.length > 0 && !update.now) {
    out.push(
      `It waits for the orchestrator's sub-agents: ${
        update.waitingFor.join(", ")
      }.`,
    );
  }
  if (update.draining) {
    const ids = update.drainingIds ?? [];
    const since = update.drainingSince;
    out.push(
      `Draining${
        since !== undefined ? ` for ${ago(now - since)}` : ""
      }: new work (bus messages, wakes, new sub-agents, spare-quota runs) ` +
        "is held until the restart; what the user types still goes through." +
        (update.stalled
          ? " It has gone on long enough that the page asks the user."
          : ""),
      `Still running (${update.draining.length}):`,
      ...update.draining.map((title, i) =>
        `- ${title}${ids[i] ? ` (${ids[i]})` : ""}`
      ),
    );
  }

  out.push(
    "",
    `The banner says: ${banner.label}`,
    ...banner.about.map((line) => `  ${line}`),
  );
  if (!update.restarting && update.problem === null && !update.dirty) {
    out.push(
      "",
      "To wake once helm runs it: park_until with " +
        `{"kind": "helm", "action": "${
          update.approved ? "update-applied" : "update-accepted"
        }", "commit": "${short(update.commit)}"}${
          update.approved ? "" : " (a wait on the user to accept it)"
        }.`,
    );
  }
  return out.join("\n");
}
