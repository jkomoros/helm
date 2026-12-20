/**
 * The words of the update and checkout banners: a few on the banner itself,
 * the rest for its info bubble.
 */

import type {
  CheckoutReport,
  CliAlert,
  ProviderId,
  SessionRecord,
} from "../host/types.ts";
import { PROVIDERS } from "../host/providers.ts";
import type { UpdateFailure, UpdateStatus } from "./update.ts";

export interface BannerText {
  /** What the banner says, in a few words. */
  label: string;
  /** Sentences for the info bubble. */
  about: string[];
  /** A list under them, headed by `listHeading`. */
  list: string[];
  listHeading: string;
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** Sessions mid-turn, by provider: "9 Antigravity, 2 Claude". */
export function midTurnText(midTurn?: Record<string, number>): string {
  return Object.entries(midTurn ?? {})
    .sort(([, a], [, b]) => b - a)
    .map(([provider, count]) =>
      `${count} ${PROVIDERS[provider as ProviderId]?.label ?? provider}`
    )
    .join(", ");
}

/** How many sessions in all a restart would cut off mid-turn. */
export function midTurnCount(midTurn?: Record<string, number>): number {
  return Object.values(midTurn ?? {}).reduce((sum, n) => sum + n, 0);
}

const quoted = (titles: string[]) => titles.map((t) => `“${t}”`).join(", ");

export function updateText(update: UpdateStatus): BannerText {
  const waiting = update.waitingFor;
  const busy = midTurnCount(update.midTurn);
  const cost = busy === 0
    ? "No session is mid-turn, so a restart costs nothing."
    : `${plural(busy, "session is", "sessions are")} mid-turn (${
      midTurnText(update.midTurn)
    }). A restart cuts each off, and resuming it re-reads its whole ` +
      "context, which spends quota. A session only waiting for your answer " +
      "is not counted: its request stays open across a restart.";
  const changes = { list: update.changes, listHeading: "What it adds" };
  if (update.restart) return restartText(update, busy, cost);
  if (update.dirty) {
    return {
      label: "Update blocked: checkout has changes",
      about: [
        "helm's checkout has changes outside a worktree, so the update waits " +
        "until they are moved.",
      ],
      list: update.problem ? update.problem.split("\n") : [],
      listHeading: "Changes",
    };
  }
  if (update.problem !== null) {
    return {
      label: `Update ${update.commit.slice(0, 7)} failed its checks`,
      about: ["helm stays on this version."],
      list: update.problem.split("\n"),
      listHeading: "What failed",
    };
  }
  if (!update.canRestart) {
    return {
      label: "Restart helm to update",
      about: [
        "Nothing would start helm again by itself, so restart it by hand.",
      ],
      ...changes,
    };
  }
  if (update.restarting) {
    return {
      label: "Restarting…",
      about: [
        "helm is restarting onto the update. This page reloads once it is " +
        "back, and sessions continue after it.",
      ],
      ...changes,
    };
  }
  if (update.checking && update.approved && update.now) {
    return {
      label: "Restarting after the check",
      about: [
        "More landed after the update was offered. helm checks it, then " +
        "restarts onto it at once.",
        "Not yet calls the restart off.",
      ],
      ...changes,
    };
  }
  if (update.checking) {
    return {
      label: "Checking newer code",
      about: [
        "More landed after the update was offered. helm checks it before " +
        "restarting onto it.",
        update.approved
          ? "Your answer stands for it once it passes."
          : "Update restarts helm onto it once it passes.",
      ],
      ...changes,
    };
  }
  if (!update.approved) {
    return {
      label: busy === 0
        ? "Update ready"
        : `Update ready · ${plural(busy, "session", "sessions")} mid-turn`,
      about: [
        busy > 0
          ? "Update when idle restarts helm as soon as no session is " +
            "mid-turn. Update now restarts it at once" +
            (waiting.length === 0 ? "." : ", once the orchestrator's " +
              `${
                waiting.length === 1 ? "sub-agent lands" : "sub-agents land"
              }: ${quoted(waiting)}.`)
          : waiting.length === 0
          ? "Update restarts helm now."
          : `Update restarts helm once the orchestrator's ${
            waiting.length === 1 ? "sub-agent lands" : "sub-agents land"
          }: ${quoted(waiting)}.`,
        cost,
        "Other sessions continue after it.",
      ],
      ...changes,
    };
  }
  if (update.whenIdle && !update.now && busy > 0) {
    const running = update.draining ?? [];
    const holding =
      "helm holds new work meanwhile: a message, a wake, a spare-quota run " +
      "or a new sub-agent that would start a turn waits until after the " +
      "restart. What you type still goes through.";
    if (update.stalled) {
      return {
        label: `Still not idle · ${plural(busy, "session", "sessions")} ` +
          "running",
        about: [
          "helm has held new work for a while, and these sessions are " +
          "still running. It does not restart without you.",
          holding,
          "Now restarts at once, cutting them off; they are resumed after " +
          "it. Not yet calls the update off and lets the held work go.",
        ],
        list: running,
        listHeading: "Still running",
      };
    }
    return {
      label: `Holding new work · ${busy} still running`,
      about: [
        "helm restarts as soon as no session is mid-turn.",
        holding,
        cost,
        "Now restarts it at once; Not yet calls it off and lets the held " +
        "work go.",
      ],
      ...(running.length > 0
        ? { list: running, listHeading: "Still running" }
        : changes),
    };
  }
  if (waiting.length > 0 && !update.now) {
    return {
      label: `Update after ${
        plural(waiting.length, "sub-agent", "sub-agents")
      }`,
      about: [
        `helm restarts once ${quoted(waiting)} ${
          waiting.length === 1 ? "lands" : "land"
        }. Other sessions continue after it.`,
        "Now restarts it at once, stopping the orchestrator's sub-agents; " +
        "the orchestrator is told and continues after it.",
      ],
      ...changes,
    };
  }
  return {
    label: "Restarting…",
    about: [
      waiting.length > 0
        ? `helm restarts at once, stopping ${quoted(waiting)}; the ` +
          "orchestrator is told and continues after it."
        : "helm restarts onto the update now.",
      "This page reloads once it is back.",
    ],
    ...changes,
  };
}

/**
 * A restart onto the code helm runs now: the user's Restart helm, or a
 * changed helm.config.json, which helm reads only as it starts.
 */
function restartText(
  update: UpdateStatus,
  busy: number,
  cost: string,
): BannerText {
  const none = { list: [], listHeading: "" };
  const config = update.restart === "config";
  const why = config
    ? "helm.config.json changed on disk. helm reads most of it only as it " +
      "starts, so the change applies once helm restarts."
    : "helm restarts its server on the code it runs now: nothing new is " +
      "deployed. The engine reads its config afresh as it starts.";
  if (update.configError) {
    return {
      label: "Config changed, but would not load",
      about: [
        "helm.config.json changed on disk, and helm could not start with it " +
        "as it is, so no restart is offered until it is fixed.",
        update.configError,
      ],
      ...none,
    };
  }
  if (!update.canRestart) {
    return {
      label: config
        ? "Config changed: restart helm by hand"
        : "Restart by hand",
      about: [why, "Nothing would start helm again by itself."],
      ...none,
    };
  }
  if (update.restarting) {
    return {
      label: "Restarting…",
      about: [
        "This page reloads once helm is back, and sessions continue after it.",
      ],
      ...none,
    };
  }
  if (!update.approved) {
    return {
      label: (config ? "Config changed: restart to apply" : "Restart helm?") +
        (busy > 0 ? ` · ${plural(busy, "session", "sessions")} mid-turn` : ""),
      about: [
        why,
        busy > 0
          ? "Restart when idle restarts helm as soon as no session is " +
            "mid-turn. Restart now restarts it at once."
          : "Restart restarts helm now.",
        cost,
        "Other sessions continue after it. Not now drops the offer.",
      ],
      ...none,
    };
  }
  if (update.whenIdle && busy > 0) {
    const running = update.draining ?? [];
    return {
      label: update.stalled
        ? `Still not idle · ${plural(busy, "session", "sessions")} running`
        : `Holding new work · ${busy} still running`,
      about: [
        "helm restarts as soon as no session is mid-turn.",
        "helm holds new work meanwhile: a message, a wake, a spare-quota run " +
        "or a new sub-agent that would start a turn waits until after the " +
        "restart. What you type still goes through.",
        cost,
        "Now restarts it at once; Not yet calls it off and lets the held " +
        "work go.",
      ],
      list: running,
      listHeading: running.length > 0 ? "Still running" : "",
    };
  }
  return {
    label: "Restarting…",
    about: ["This page reloads once helm is back."],
    ...none,
  };
}

export function checkoutText(
  checkout: CheckoutReport,
  updateWaits: boolean,
): BannerText {
  const titles = new Map(checkout.sessions.map((s) => [s.id, s.title]));
  const about = ["helm's checkout has changes outside a worktree."];
  if (checkout.branch !== checkout.home) {
    about.push(
      `It is on ${checkout.branch ?? "a detached HEAD"}, not ${checkout.home}.`,
    );
  }
  if (checkout.sessions.length > 0) {
    about.push(
      `From ${quoted(checkout.sessions.map((s) => s.title))}.`,
    );
  }
  if (updateWaits) about.push("An update waits until they are moved.");
  if (checkout.upstreamBehind) {
    about.push(
      `origin's ${checkout.home} has ${
        plural(checkout.upstreamBehind, "new commit", "new commits")
      }; helm fast-forwards onto them once the checkout is clean.`,
    );
  }
  about.push(
    `Move puts each session's changes in a new worktree of its own and ` +
      `the checkout back on ${checkout.home}. Nothing is discarded.`,
  );
  return {
    label: "Checkout has stray changes",
    about,
    list: checkout.files.map((file) =>
      `${file.status.trim() || file.status} ${file.path}${
        file.sessionId ? ` (${titles.get(file.sessionId) ?? ""})` : ""
      }`
    ),
    listHeading: plural(checkout.files.length, "file", "files"),
  };
}

/**
 * A provider's CLI too old for some session's turn (docs/cli-update.md):
 * which binary helm runs and its version, what the error said, and how it
 * is updated.
 */
export function cliText(alert: CliAlert): BannerText {
  const { agent } = alert;
  const failing = alert.running ?? alert.version;
  const label = `${agent}${failing ? ` ${failing}` : ""} is too old${
    alert.required ? `: needs ${alert.required}+` : ""
  } · ${plural(alert.sessions, "session", "sessions")} paused`;
  const about: string[] = [];
  if (alert.executable) {
    about.push(
      `helm runs ${alert.executable}${
        alert.resolved && alert.resolved !== alert.executable
          ? ` (${alert.resolved})`
          : ""
      }, which says it is ${alert.version ?? "of no version it will say"}.`,
    );
  }
  if (
    alert.running && alert.version && alert.running !== alert.version
  ) {
    about.push(
      `The failing process ran ${alert.running}: it was started before the ` +
        "binary changed. helm starts it afresh.",
    );
  }
  about.push(alert.text);
  about.push(
    alert.update
      ? `Update runs ${alert.update}, ${agent}'s own update command.`
      : `helm knows no update command for ${agent}: update it the way it ` +
        "was installed.",
  );
  about.push(
    `Once its version changes, helm starts its processes afresh and ` +
      "resumes the paused sessions. Nobody need say try again.",
  );
  if (alert.failed) about.push(alert.failed);
  return { label, about, list: [], listHeading: "" };
}

const FAILURES_SHOWN = 8;

/**
 * What failed, from what the checks printed: the tests `deno test` lists
 * under FAILURES, or else the type checker's and the linter's errors.
 */
export function failingTests(output: string): string[] {
  const all = output.split("\n");
  const start = all.findIndex((line) => /^\s*FAILURES\s*$/.test(line));
  if (start >= 0) {
    const names: string[] = [];
    for (const line of all.slice(start + 1)) {
      if (/^\s*FAILED\b/.test(line)) break;
      const at = line.indexOf(" => ");
      if (at > 0) names.push(line.slice(0, at).trim());
    }
    if (names.length > 0) return names.slice(0, FAILURES_SHOWN);
  }
  return all
    .map((line) => line.trim())
    .filter((line) =>
      /^error(\[[\w-]+\])?:/.test(line) || /\[ERROR\]:/.test(line)
    )
    .slice(0, FAILURES_SHOWN);
}

/**
 * Who is fixing a failed update: the session it was handed to, or the first
 * session that one started after the failure (an orchestrator hands it on).
 * Null when none was, or it has been archived.
 */
export function failureFixer(
  failure: UpdateFailure,
  sessions: Iterable<SessionRecord>,
): SessionRecord | null {
  const all = [...sessions];
  const handed = all.find((s) => s.id === failure.fixer);
  if (!handed || handed.archived) return null;
  const child = all
    .filter((s) =>
      s.parentId === handed.id && !s.archived &&
      Date.parse(s.createdAt) >= failure.at
    )
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];
  return child ?? handed;
}

/** The info bubble's words for a failed update. */
export function failureText(
  failure: UpdateFailure,
  offered: string | null,
): { about: string[]; tests: string[] } {
  const name = failure.commit.slice(0, 7);
  const about = [
    `${failure.title ? `“${failure.title}” (${name})` : name} failed the ` +
    "checks before a restart, so helm did not deploy it.",
  ];
  const running = failure.running ? ` ${failure.running.slice(0, 7)}` : "";
  about.push(
    offered
      ? `The running version is${running}; what passed (${
        offered.slice(0, 7)
      }) is still offered.`
      : `helm stays on the running version${running}.`,
  );
  return { about, tests: failingTests(failure.problem) };
}
