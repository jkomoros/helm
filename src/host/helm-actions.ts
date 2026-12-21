/**
 * What a session may wait on the user to do in helm itself: let it use a
 * machine, start a session it proposed, change its mode or model, accept a
 * dream, accept an Update, answer a panel it left open. Each is read from
 * state only the user's own commands change, never an agent's tool, so a
 * wait on one is woken by the user doing it and by nothing else
 * (docs/self-park.md, `helm`). The one exception is `panel-sent`, whose
 * panel the agent may close itself: then nothing is left to answer, and its
 * wait fires saying so; and `browser-returned`, which also fires when the
 * session no longer holds helm's browser, since nothing is then to come back.
 *
 * A condition is checked against that state, not against an event: so one
 * already true when the agent parks is not parked on, and a restart (an
 * accepted Update is one) loses nothing. Where the action has no target to
 * reach ("change my mode", "let me use a machine"), the state at park time
 * is kept as `was`, and a change from it is the action.
 */

import { PROVIDERS } from "./providers.ts";
import type { ProviderId, StoredSession, WaitCondition } from "./types.ts";

export const HELM_ACTIONS = [
  "machine-granted",
  "session-started",
  "mode-changed",
  "model-changed",
  "dream-accepted",
  "update-accepted",
  "update-applied",
  "quiet-ended",
  "panel-sent",
  "browser-returned",
] as const;

export type HelmAction = typeof HELM_ACTIONS[number];

/**
 * helm's own pause for a CLI too old (docs/cli-update.md) waits on the
 * provider's binary on disk changing: `subject` is the provider, `was` the
 * version that failed, or the binary's identity when that is not known. It
 * is not in `HELM_ACTIONS`: no agent parks on it.
 */
export const CLI_UPDATED = "cli-updated";

export type HelmCondition = Extract<WaitCondition, { kind: "helm" }>;

/** What helm knows that the user's actions change. The host gives it. */
export interface HelmState {
  /** The machines the user lets a session use. */
  granted(sessionId: string): string[];
  /** The machines linked to helm. */
  linked(): string[];
  session(sessionId: string): StoredSession | undefined;
  /** Whether a session waits on the user's yes to start. */
  held(sessionId: string): boolean;
  /** A dream, as far as a wait on it needs. */
  dream(id: string):
    | { title: string; accepted: boolean; dropped: boolean }
    | null;
  /** The commit the running helm runs; null if it does not know. */
  live(): string | null;
  /** Whether `live` includes `commit`; null if that cannot be told. */
  includes(commit: string, live: string): Promise<boolean | null>;
  /** Whether quiet mode's demo holds now (docs/quiet.md). */
  quiet(): boolean;
  /** A panel opened with `open_panel`, open or closed. Left out, none. */
  panel?(id: string):
    | { sessionId: string; title: string; open: boolean }
    | undefined;
  /** A provider's binary, as last looked at; null if not looked at. */
  cli?(provider: string): { version: string | null; identity: string } | null;
  /**
   * helm's browser, as a session sees it: whether it holds it (a hold the
   * user's take-over set aside counts); the seq of its open hand-over
   * (`browser_hand_over`), if one is; whether the user has it in hand now;
   * and from which seq a take-over's end answers a park: that take-over's
   * start, else its newest hand-over's if nothing was said to it since.
   * Left out, helm has no browser.
   */
  browser?(sessionId: string): {
    holds: boolean;
    handOver: number | null;
    /** The user holds the browser now, with this session set aside. */
    taken: boolean;
    since: number;
  };
  /**
   * The first take-over of the browser that ended, after `sinceSeq`, with
   * this session set aside: why it ended, in words, and the scheme and host
   * the tab was left on. Null if none has.
   */
  browserReturned?(
    sessionId: string,
    sinceSeq: number,
  ): { why: string; origin: string | null } | null;
}

/**
 * Whether a condition waits on the user: all do but `quiet-ended`, which
 * the user's demo ends, by their End or by running out, and asks nothing;
 * `update-applied`, the same wait as `update-accepted` for an update the
 * user has already accepted, which waits on helm's restart, not on them;
 * and a `user` step gated `after` another condition, which is not theirs yet.
 */
export function waitsOnUser(condition: WaitCondition): boolean {
  return (condition.kind === "user" && !condition.after) ||
    (condition.kind === "helm" && condition.action !== "quiet-ended" &&
      condition.action !== "update-applied" &&
      // On the user's hand-back only after a hand-over asked them for it:
      // a take-over of their own needs no card.
      (condition.action !== "browser-returned" || !!condition.subject) &&
      // One banner asks for the update, not each session paused on it.
      condition.action !== CLI_UPDATED);
}

/** A condition, from the agent's arguments, or why it is refused. */
export function helmCondition(
  state: HelmState,
  caller: StoredSession,
  fields: Record<string, unknown>,
  where: string,
): HelmCondition | { refused: string } {
  const action = String(fields.action ?? "") as HelmAction;
  const given = (name: string) =>
    typeof fields[name] === "string" && (fields[name] as string).trim()
      ? (fields[name] as string).trim()
      : undefined;
  switch (action) {
    case "machine-granted": {
      const linked = state.linked();
      if (linked.length === 0) {
        return {
          refused: `${where}: no machine is linked to helm, so the user ` +
            "cannot let you use one. Ask them to link one (waiting_on_user).",
        };
      }
      const machine = given("machine");
      if (machine && !linked.includes(machine)) {
        return {
          refused: `${where}: machine must be one linked to helm: ` +
            `${linked.join(", ")}.`,
        };
      }
      return machine ? { kind: "helm", action, subject: machine } : {
        kind: "helm",
        action,
        was: state.granted(caller.id).join(","),
      };
    }
    case "session-started": {
      const id = given("sessionId");
      const target = id ? state.session(id) : undefined;
      if (!id || !target) {
        return {
          refused: `${where}: sessionId must be the session you proposed, ` +
            "held for the user's yes.",
        };
      }
      return { kind: "helm", action, subject: id };
    }
    case "mode-changed": {
      const mode = given("mode");
      return mode
        ? { kind: "helm", action, subject: mode }
        : { kind: "helm", action, was: caller.mode };
    }
    case "model-changed": {
      const model = given("model");
      return model
        ? { kind: "helm", action, subject: model }
        : { kind: "helm", action, was: caller.model ?? "" };
    }
    case "dream-accepted": {
      const id = given("id");
      if (!id || !state.dream(id)) {
        return {
          refused: `${where}: id must be a dream's, as propose_dream ` +
            "returned it.",
        };
      }
      return { kind: "helm", action, subject: id };
    }
    case "update-accepted":
    case "update-applied": {
      const live = state.live();
      if (!live) {
        return {
          refused: `${where}: this helm does not know which version it ` +
            "runs, so it cannot see an Update land.",
        };
      }
      const commit = given("commit");
      if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) {
        return {
          refused: `${where}: commit must be a commit's sha, 7 to 40 hex ` +
            "digits.",
        };
      }
      return commit
        ? { kind: "helm", action, subject: commit.toLowerCase() }
        : { kind: "helm", action, was: live };
    }
    case "quiet-ended":
      return { kind: "helm", action };
    case "panel-sent": {
      const id = given("panel");
      const panel = id ? state.panel?.(id) : undefined;
      if (!id || !panel?.open || panel.sessionId !== caller.id) {
        return {
          refused: `${where}: panel must be the id of a panel you have ` +
            "open, as open_panel returned it.",
        };
      }
      return { kind: "helm", action, subject: id };
    }
    case "browser-returned": {
      const browser = state.browser?.(caller.id);
      if (!browser?.holds) {
        return {
          refused: `${where}: you do not hold helm's browser, so nothing ` +
            "is to come back to you. Get it first (browser_navigate), and " +
            "hand it to the user with browser_hand_over.",
        };
      }
      // A take-over that ends after the hand-over counts, though it began
      // (or even ended) before the park; with none, one from now on.
      const { handOver, since } = browser;
      return {
        kind: "helm",
        action,
        was: String(since),
        ...(handOver !== null ? { subject: String(handOver) } : {}),
      };
    }
    default:
      return {
        refused: `${where}: action must be one of ${HELM_ACTIONS.join(", ")}.`,
      };
  }
}

/** What the user is to do, in the words of the Needs-you card. */
export function helmActionText(
  condition: HelmCondition,
  titleOf: (sessionId: string) => string,
  /** The title of a dream or a panel, by its id. */
  dreamTitle: (id: string) => string = (id) => id,
): string {
  const { subject } = condition;
  switch (condition.action) {
    case "machine-granted":
      return `allow it ${
        subject ?? "a machine"
      } (its ⋯ menu, Machines it may use)`;
    case "session-started":
      return `start ${titleOf(subject!)}, held for your yes`;
    case "mode-changed":
      return subject
        ? `set its permission mode to ${subject}`
        : "change its permission mode";
    case "model-changed":
      return subject ? `set its model to ${subject}` : "change its model";
    case "dream-accepted":
      return `accept or drop the dream “${dreamTitle(subject!)}”`;
    case "update-accepted":
      return subject
        ? `accept helm's Update, to run ${subject.slice(0, 7)}`
        : "accept helm's Update";
    case "update-applied":
      return subject
        ? `helm to run ${subject.slice(0, 7)}`
        : "helm to restart onto a new version";
    case "quiet-ended":
      return "end quiet mode, or let it run out";
    case "panel-sent":
      return `answer the panel “${dreamTitle(subject!)}”`;
    case "browser-returned":
      return subject
        ? "take helm's browser over for the step it handed you, and hand " +
          "it back"
        : "hand helm's browser back";
    case "cli-updated":
      return `${
        PROVIDERS[subject as ProviderId]?.agent ?? subject
      } to be updated`;
  }
}

/** Whether the user has done it: what shows it, or null. */
export async function helmHolds(
  state: HelmState,
  session: StoredSession,
  condition: HelmCondition,
): Promise<string | null> {
  const { subject, was } = condition;
  switch (condition.action) {
    case "machine-granted": {
      const granted = state.granted(session.id);
      if (subject) {
        return granted.includes(subject) ? `you allowed it ${subject}` : null;
      }
      const before = new Set((was ?? "").split(",").filter(Boolean));
      const added = granted.find((machine) => !before.has(machine));
      return added ? `you allowed it ${added}` : null;
    }
    case "session-started": {
      const target = state.session(subject!);
      if (!target) return "the session is gone";
      if (state.held(target.id)) return null;
      return target.archived
        ? `you declined ${target.title}`
        : `you started ${target.title}`;
    }
    case "mode-changed": {
      const mode = state.session(session.id)?.mode ?? session.mode;
      if (subject ? mode === subject : mode !== was) {
        return `its permission mode is ${mode}`;
      }
      return null;
    }
    case "model-changed": {
      const model = state.session(session.id)?.model ?? session.model ?? "";
      if (subject ? model === subject : model !== was) {
        return `its model is ${model || "the default"}`;
      }
      return null;
    }
    case "dream-accepted": {
      const dream = state.dream(subject!);
      if (!dream) return "the dream is gone";
      if (dream.dropped) return `you dropped “${dream.title}”`;
      return dream.accepted ? `you accepted “${dream.title}”` : null;
    }
    case "update-accepted":
    case "update-applied": {
      const live = state.live();
      if (!live) return null;
      if (!subject) {
        return live !== was ? `helm now runs ${live.slice(0, 7)}` : null;
      }
      return await state.includes(subject, live)
        ? `helm now runs ${live.slice(0, 7)}, which includes ${
          subject.slice(0, 7)
        }`
        : null;
    }
    case "quiet-ended":
      return state.quiet() ? null : "quiet mode is over";
    case "panel-sent":
      // The user's send from it is their message, which ends the wait
      // itself; what is seen here is a panel no longer there to answer.
      return state.panel?.(subject!)?.open
        ? null
        : "the panel was closed, with nothing sent from it";
    case "browser-returned": {
      const returned = state.browserReturned?.(session.id, Number(was ?? 0));
      if (returned) {
        return `${returned.why}; the tab is on ${
          returned.origin ?? "a page with no web address"
        }`;
      }
      const browser = state.browser?.(session.id);
      if (!browser) return null;
      if (!browser.holds) {
        return "you no longer hold helm's browser (released, taken back, " +
          "or helm restarted)";
      }
      // Nothing handed over and nothing in the user's hands: the browser is
      // yours now, so there is nothing to wait for.
      return !browser.handOver && !browser.taken
        ? "the user does not have the browser; it is yours"
        : null;
    }
    case "cli-updated": {
      // An identity is never a bare version, so either changing is seen.
      const now = state.cli?.(subject!);
      if (!now || now.identity === was || now.version === was) return null;
      // Waiting on a version, a binary that will not say its own is not
      // known to be another.
      if (!was?.includes("|") && now.version === null) return null;
      return `${PROVIDERS[subject as ProviderId]?.agent ?? subject} is now ${
        now.version ?? "updated"
      }`;
    }
  }
}
