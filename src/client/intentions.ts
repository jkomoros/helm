/**
 * The intentions experiment: helm read as intentions (what the user wants
 * achieved) rather than sessions. One switch in the sidebar's ⋯ menu, kept
 * per browser. Off, nothing here is used and helm is as it was. See
 * docs/intentions.md.
 *
 * An intention is a family's root session: its goal is the intention's
 * words, its family the work on it. Everything here is a view over what the
 * host already sends, except the visit time ("since you last looked").
 */

import { html, nothing, type TemplateResult } from "lit";
import type { SessionOverview, SessionRecord } from "../host/types.ts";

const KEY = "helm.intentions";

/** Whether this browser has the experiment on. */
export function intentionsOn(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

export function setIntentions(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
  } catch {
    // Storage refused: the switch lasts as long as the page.
  }
}

/**
 * What the steward of an intention is told, as its system prompt: the
 * workflow the user otherwise types into every first prompt.
 */
export const STEWARD_BRIEF =
  `You are the steward of one of the user's intentions: an outcome they want, ` +
  `stated in the first message. The user does not want to direct you step by ` +
  `step; they will visit the overview now and then.

1. First, restate the intention with set_goal: what must be true when it is ` +
  `done, including a concrete done-when check.
2. Research with sub-agents, have adversarial sub-agents critique the design, ` +
  `then pitch it briefly (mark it "pitch"): the problem, the approach, why it ` +
  `will not be regretted. Then stop and wait for the user's decision.
3. Once approved, carry it through to the end (landed, checked) without ` +
  `checking in. Ask only what you cannot decide yourself, and batch questions ` +
  `into one message rather than asking one at a time. Note judgement calls ` +
  `with note_assumption.
4. When blocked on something that will happen later (CI, a merge, another ` +
  `session, a time), park with park_until rather than polling.
5. End each turn with a short report the user can read cold: what happened, ` +
  `what is next, what you need from them.`;

/** The first prompt from the form's two boxes. */
export function intentionPrompt(want: string, how: string): string {
  const what = want.trim();
  const context = how.trim();
  return context ? `${what}\n\nHow (context from me):\n${context}` : what;
}

/** One thing that happened in an intention since the user last looked. */
export interface SinceItem {
  at: string;
  text: string;
  /** The session it happened in, when not the one open. */
  sessionId?: string;
}

/**
 * What changed in the family since `from`, oldest first: new marks, a new
 * goal, assumptions noted, sub-sessions started and finished. Built from the
 * overview the host already sends; nothing is looked up.
 */
export function sinceItems(
  overview: SessionOverview,
  from: string | null,
): SinceItem[] {
  if (!from) return [];
  const after = (at: string | undefined) => !!at && at > from;
  const items: SinceItem[] = [];
  if (overview.goal && after(overview.goal.at)) {
    items.push({
      at: overview.goal.at,
      text: overview.goal.origin === "human"
        ? "You changed the goal"
        : overview.goal.previous
        ? "The goal was restated"
        : "The goal was set",
    });
  }
  for (const mark of overview.marks) {
    if (after(mark.at)) {
      items.push({
        at: mark.at,
        text: `New ${mark.label}${mark.version > 1 ? ` v${mark.version}` : ""}`,
      });
    }
    if (mark.decision && after(mark.decision.at)) {
      items.push({
        at: mark.decision.at,
        text: `You ${
          mark.decision.verdict === "approve" ? "approved" : "pushed back on"
        } the ${mark.label}`,
      });
    }
  }
  for (const assumption of overview.assumptions) {
    if (after(assumption.at) && assumption.state === "open") {
      items.push({
        at: assumption.at,
        text: `Assumed: ${assumption.text}`,
      });
    }
  }
  for (const member of overview.members) {
    if (after(member.startedAt)) {
      items.push({
        at: member.startedAt!,
        text: `Started ${member.title}`,
        sessionId: member.sessionId,
      });
    }
    if (member.report && after(member.report.at)) {
      items.push({
        at: member.report.at,
        text: `${
          member.report.outcome === "failed" ? "Failed" : "Reported"
        }: ${member.title}`,
        sessionId: member.sessionId,
      });
    }
  }
  return items.sort((a, b) => a.at.localeCompare(b.at));
}

/** At most this many lines show before "and N more". */
const SINCE_SHOWN = 8;

/** The "Since you last looked" block, or nothing when nothing happened. */
export function sinceView(
  items: SinceItem[],
  from: string | null,
  open: boolean,
  toggle: () => void,
): TemplateResult | typeof nothing {
  if (!from || items.length === 0) return nothing;
  const shown = open ? items : items.slice(-SINCE_SHOWN);
  const hidden = items.length - shown.length;
  return html`
    <section class="ov-since">
      <h3>Since you last looked <span class="muted">· ${ago(from)}</span></h3>
      <ul>
        ${hidden > 0
          ? html`
            <li>
              <button class="plain" @click="${toggle}">
                          ${hidden} earlier…
                        </button>
            </li>
          `
          : nothing}
        ${shown.map((item) =>
          html`<li>
            ${
            item.sessionId
              ? html`<a href="#/s/${item.sessionId}">${item.text}</a>`
              : item.text
          }
            <span class="muted">${ago(item.at)}</span>
          </li>`
        )}
      </ul>
    </section>
  `;
}

function ago(at: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** Where an intention stands, for the sidebar's sections. */
export type IntentionBucket = "moving" | "open" | "stalled" | "done";

export const BUCKET_LABEL: Record<IntentionBucket, string> = {
  moving: "Moving",
  open: "Open",
  stalled: "Stalled",
  done: "Done",
};

/** No movement in this long reads as stalled. */
export const STALLED_MS = 3 * 24 * 60 * 60_000;

/**
 * Which section a root session's intention goes in. Waiting on the user is
 * not here: those are already pulled up into Needs you.
 *
 * - done: landed (or further), or it asked to be archived;
 * - moving: it or something below it works, or it waits on something
 *   other than the user (CI, a merge, a time);
 * - stalled: none of that, and nothing has moved in `STALLED_MS`;
 * - open: the rest.
 */
export function intentionBucket(
  session: SessionRecord,
  workingBelow: boolean,
  now = Date.now(),
): IntentionBucket {
  if (session.phase?.reached || session.archiveRequest) return "done";
  if (
    session.status === "working" || workingBelow ||
    (session.wait && !session.wait.user)
  ) return "moving";
  if (now - Date.parse(session.updatedAt) > STALLED_MS) return "stalled";
  return "open";
}

/** Whether any session below `id` is working, through `childrenOf`. */
export function workingBelow(
  id: string,
  childrenOf: (id: string) => SessionRecord[],
  depth = 0,
): boolean {
  if (depth > 8) return false;
  return childrenOf(id).some((child) =>
    child.status === "working" ||
    workingBelow(child.id, childrenOf, depth + 1)
  );
}
