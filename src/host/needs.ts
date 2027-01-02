/**
 * Unified host-side Needs-you feed (`NeedItem[]`), scoped by workspace.
 *
 * Synthesizes every human-attention item (held acts, overage holds, bus vets /
 * proposals, marked pitches/plans, agent-declared waits/approvals/sends/models/
 * handoffs, questions, burn flags, and CI failures) in one place, applying
 * `quiet()` and `foldedAsks()` consistently so helm's own UI, external UIs,
 * `/api/v1/needs`, and future Weaver suggestion cards read the same model.
 */

import { asksOfYou, lifecycleNeedsYou, quiet } from "../shared/attention.ts";
import { foldedAsks } from "./folded-asks.ts";
import { isStandingAsk } from "./folds.ts";
import {
  BROWSER_ACT,
  type HeldAct,
  type NeedItem,
  type OpenPanel,
  PANEL_ACT,
  type SessionRecord,
  workspaceOf,
} from "./types.ts";

/** Details of one open bus vet / held proposal on a session. */
export interface OpenBusVet {
  messageId: string;
  from: string;
  fromTitle: string;
  text: string;
  ts: string;
  paused?: string;
  proposed?: string;
  proposal?: Record<string, unknown>;
}

/**
 * What a need that is a page-bodied question carries (an open panel the
 * session parked on, docs/agent-panels.md step 5), so another UI can list
 * it as helm's own card does: the panel's id and, while it is open, its
 * title, its page, when the session started waiting and what it said it
 * waits for. `page` is a path on helm, served only inside helm's own page
 * (`src/web/server.ts`), and only the human sends from it: another UI
 * shows these and sends the human to helm to answer.
 */
function panelQuestion(
  session: SessionRecord,
  panelId: string,
  openPanel?: (panelId: string) => OpenPanel | undefined,
): Record<string, unknown> {
  const panel = openPanel?.(panelId);
  if (!panel) return { panel: panelId };
  const summary = session.wait?.summary.trim();
  return {
    panel: panelId,
    panelTitle: panel.title,
    page: `/panel/${encodeURIComponent(panel.id)}?r=${panel.revision}`,
    since: session.wait?.parkedAt ?? panel.createdAt,
    ...(summary ? { summary } : {}),
  };
}

/** Builds the unified Needs-you list for `sessions` and their pending `held` acts. */
export function needsFor(
  sessions: readonly SessionRecord[],
  held: readonly HeldAct[],
  openVets?: (sessionId: string) => OpenBusVet[],
  openPanel?: (panelId: string) => OpenPanel | undefined,
): NeedItem[] {
  // What waits on the agent's answer to the user's newer message is not
  // theirs yet (`asksOfYou`).
  const live = sessions.filter((s) => !s.archived && s.role !== "claims")
    .map(asksOfYou);
  const byId = new Map(live.map((s) => [s.id, s]));
  const folds = foldedAsks(live);
  // Reverse map: descendant id -> ancestors whose ask folded into it.
  const foldedInto = new Map<string, { sessionId: string; title: string }[]>();
  for (const [ancestorId, targetId] of folds) {
    if (!byId.has(targetId)) continue;
    const ancestor = byId.get(ancestorId);
    if (!ancestor) continue;
    const list = foldedInto.get(targetId) ?? [];
    list.push({ sessionId: ancestor.id, title: ancestor.title });
    foldedInto.set(targetId, list);
  }

  const items: NeedItem[] = [];

  // 1. Pending held acts (permissions, AskUserQuestion, panels, browser grants).
  for (const act of held) {
    const session = byId.get(act.sessionId);
    if (!session || quiet(session)) continue;
    const isPanel = act.toolName === PANEL_ACT;
    const isBrowser = act.toolName === BROWSER_ACT;
    const isQuestion = act.toolName === "AskUserQuestion";
    items.push({
      id: `held:${act.id}`,
      workspace: workspaceOf(session),
      sessionId: session.id,
      sessionTitle: session.title,
      kind: "held",
      title: isPanel
        ? `Panel: ${String(act.input.title ?? "Input needed")}`
        : isBrowser
        ? "Allow browser access?"
        : isQuestion
        ? "Question from agent"
        : `Allow ${act.toolName}?`,
      ...(act.reason ? { detail: act.reason } : {}),
      createdAt: act.createdAt,
      actions: [
        { id: "allow", label: isQuestion ? "Answer" : "Allow", primary: true },
        { id: "deny", label: "Deny" },
      ],
      data: {
        heldActId: act.id,
        digest: act.digest,
        toolName: act.toolName,
        input: act.input,
        ...(act.agentId ? { agentId: act.agentId } : {}),
      },
    });
  }

  for (const session of live) {
    if (quiet(session)) continue;
    const ws = workspaceOf(session);

    // 2. Overage hold (usage credits).
    if (session.overage === "held") {
      items.push({
        id: `overage:${session.id}`,
        workspace: ws,
        sessionId: session.id,
        sessionTitle: session.title,
        kind: "overage",
        title: "Allow usage credits for this session?",
        detail: "Stopped because the provider reported spending usage credits.",
        createdAt: session.updatedAt,
        actions: [
          { id: "allow", label: "Allow credits", primary: true },
          { id: "deny", label: "Keep stopped" },
        ],
      });
    }

    // 3. Bus vets & held proposals.
    if ((session.busVets ?? 0) > 0) {
      const vets = openVets?.(session.id) ?? [];
      if (vets.length > 0) {
        for (const vet of vets) {
          const isProposal = Boolean(vet.proposed);
          const isPaused = Boolean(vet.paused);
          items.push({
            id: `bus-vet:${session.id}:${vet.messageId}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "bus-vet",
            title: isPaused
              ? `Start on paused account ${vet.paused}?`
              : isProposal
              ? `Start proposed session from ${vet.fromTitle}?`
              : `Pass message from ${vet.fromTitle}?`,
            detail: vet.text.slice(0, 300),
            createdAt: vet.ts,
            actions: [
              {
                id: "allow",
                label: isProposal || isPaused ? "Start it" : "Pass message",
                primary: true,
              },
              {
                id: "deny",
                label: isProposal || isPaused ? "Don't start" : "Decline",
              },
            ],
            data: {
              messageId: vet.messageId,
              from: vet.from,
              fromTitle: vet.fromTitle,
              ...(vet.paused ? { paused: vet.paused } : {}),
              ...(vet.proposed ? { proposed: vet.proposed } : {}),
              ...(vet.proposal ? { proposal: vet.proposal } : {}),
            },
          });
        }
      } else {
        items.push({
          id: `bus-vet:${session.id}`,
          workspace: ws,
          sessionId: session.id,
          sessionTitle: session.title,
          kind: "bus-vet",
          title: session.busVetProposed
            ? "Start proposed session?"
            : `${session.busVets} message(s) held for approval`,
          createdAt: session.updatedAt,
          actions: [
            { id: "allow", label: "Allow", primary: true },
            { id: "deny", label: "Decline" },
          ],
          data: { count: session.busVets },
        });
      }
    }

    // 4. Asks (pitches/plans, approvals, send drafts, handoffs, model switches,
    //    waiting_on_user actions, deadlines, or plain questions).
    const foldedTarget = folds.get(session.id);
    const isFolded = foldedTarget !== undefined && byId.has(foldedTarget);
    if (session.asks && !isFolded) {
      const awaits = session.awaits;
      if (awaits?.kind === "pitch" || awaits?.kind === "plan") {
        const also = foldedInto.get(session.id);
        items.push({
          id: `mark:${session.id}:${awaits.mark}`,
          workspace: ws,
          sessionId: session.id,
          sessionTitle: session.title,
          kind: awaits.kind,
          title: awaits.kind === "pitch"
            ? "Pitch to approve"
            : "Plan to approve",
          createdAt: session.updatedAt,
          actions: [
            { id: "approve", label: "Approve", primary: true },
            { id: "revise", label: "Push back" },
            { id: "dismiss", label: "Dismiss" },
          ],
          ...(also && also.length > 0 ? { alsoAskedBy: also } : {}),
          data: { mark: awaits.mark, label: awaits.kind },
        });
      } else if (awaits?.kind === "action") {
        if (awaits.send) {
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "send",
            title: `Send to ${awaits.send.to} via ${awaits.send.via}`,
            detail: awaits.send.message,
            createdAt: session.updatedAt,
            actions: [
              { id: "sent", label: "Sent", primary: true },
              { id: "reply", label: "Relay reply" },
            ],
            data: { send: awaits.send },
          });
        } else if (awaits.approve?.handoff) {
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "handoff",
            title: `Hand off to ${awaits.approve.handoff.toTitle}?`,
            ...(awaits.approve.detail ? { detail: awaits.approve.detail } : {}),
            createdAt: session.updatedAt,
            actions: [
              { id: "handoff", label: "Hand off", primary: true },
              { id: "keep", label: "Keep here" },
            ],
            data: { handoff: awaits.approve.handoff },
          });
        } else if (awaits.approve?.model) {
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "model",
            title: `Switch to ${awaits.approve.model.label}?`,
            ...(awaits.approve.detail ? { detail: awaits.approve.detail } : {}),
            createdAt: session.updatedAt,
            actions: [
              { id: "switch", label: "Switch", primary: true },
              { id: "keep", label: "Keep" },
            ],
            data: { model: awaits.approve.model },
          });
        } else if (awaits.approve?.config) {
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "config",
            title: "Apply a change to helm.config.json?",
            ...(awaits.approve.detail ? { detail: awaits.approve.detail } : {}),
            createdAt: session.updatedAt,
            actions: [
              { id: "apply", label: "Apply", primary: true },
              { id: "apply-now", label: "Apply and restart now" },
              { id: "decline", label: "Decline" },
            ],
            data: { config: awaits.approve.config },
          });
        } else if (session.approvals?.length && isStandingAsk(awaits.approve)) {
          // Its Approve cards, each an item of its own: below.
        } else if (awaits.approve) {
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "approval",
            title: awaits.approve.act,
            ...(awaits.approve.detail ? { detail: awaits.approve.detail } : {}),
            createdAt: session.updatedAt,
            actions: [
              {
                id: "approve",
                label: awaits.approve.step ? "Done" : "Approve",
                primary: true,
              },
              { id: "reply", label: "Reply" },
              { id: "done", label: "Dismiss" },
            ],
            data: { approve: awaits.approve },
          });
        } else if (awaits.browser) {
          // A step in helm's browser (`browser_hand_over`). Take over is
          // done in helm's own page, where the Browser view is: no command
          // carries it, so no token can (`buildResolveCommand`).
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "browser",
            title: awaits.action,
            createdAt: session.updatedAt,
            actions: [
              { id: "take-over", label: "Take over", primary: true },
              { id: "decline", label: "Not now" },
            ],
            data: { browser: awaits.browser },
          });
        } else {
          items.push({
            id: `action:${session.id}`,
            workspace: ws,
            sessionId: session.id,
            sessionTitle: session.title,
            kind: "action",
            title: awaits.action,
            createdAt: session.updatedAt,
            actions: [
              { id: "done", label: "Done", primary: true },
              { id: "reply", label: "Reply" },
            ],
            ...(awaits.dream
              ? { data: { dream: awaits.dream } }
              : awaits.panel
              ? { data: panelQuestion(session, awaits.panel, openPanel) }
              : {}),
          });
        }
      } else if (awaits?.kind === "deadline") {
        items.push({
          id: `action:${session.id}`,
          workspace: ws,
          sessionId: session.id,
          sessionTitle: session.title,
          kind: "deadline",
          title: `Wait timed out after ${awaits.days}d: ${awaits.summary}`,
          createdAt: session.updatedAt,
          actions: [
            { id: "reply", label: "Reply", primary: true },
            { id: "done", label: "Dismiss" },
          ],
          data: { summary: awaits.summary, days: awaits.days },
        });
      } else {
        items.push({
          id: `question:${session.id}`,
          workspace: ws,
          sessionId: session.id,
          sessionTitle: session.title,
          kind: "question",
          title: session.question ?? "Asks you something",
          createdAt: session.updatedAt,
          actions: [
            { id: "reply", label: "Reply", primary: true },
            { id: "done", label: "Mark done" },
          ],
        });
      }
    }

    // Each standing Approve card is an item, answered on its own.
    if (session.asks && !isFolded) {
      for (const card of session.approvals ?? []) {
        items.push({
          id: `approval:${session.id}:${card.seq}`,
          workspace: ws,
          sessionId: session.id,
          sessionTitle: session.title,
          kind: "approval",
          title: card.approve.act,
          // A decision's why, so the row reads without the session open.
          ...(card.approve.why ?? card.approve.detail
            ? { detail: card.approve.why ?? card.approve.detail }
            : {}),
          createdAt: session.updatedAt,
          actions: [
            // A decision among options: one action each, `decide:<n>`.
            ...(card.approve.options
              ? card.approve.options.map((option, index) => ({
                id: `decide:${index}`,
                label: option.label,
                ...(option.recommended ? { primary: true } : {}),
              }))
              : [{ id: "approve", label: "Approve", primary: true }]),
            { id: "reply", label: "Reply" },
            {
              id: "done",
              // Done is the session's: it takes all its cards down.
              label: session.approvals!.length > 1 ? "Dismiss all" : "Dismiss",
            },
          ],
          data: { approve: card.approve, seq: card.seq },
        });
      }
    }

    // 5. Burn watch flag / throttle.
    if (session.burn) {
      items.push({
        id: `burn:${session.id}`,
        workspace: ws,
        sessionId: session.id,
        sessionTitle: session.title,
        kind: "burn",
        title: session.burn.throttled
          ? "Family paused by burn watch"
          : "Family burning quota fast",
        detail: session.burn.detail,
        createdAt: session.updatedAt,
        actions: session.burn.throttled
          ? [{ id: "allow", label: "Let go", primary: true }]
          : [
            { id: "allow", label: "Let be", primary: true },
            { id: "throttle", label: "Throttle" },
          ],
        data: { throttled: session.burn.throttled, auto: session.burn.auto },
      });
    }

    // 6. Lifecycle CI failure.
    if (lifecycleNeedsYou(session.lifecycle) && session.lifecycle) {
      items.push({
        id: `ci-failed:${session.id}:${session.lifecycle.seq}`,
        workspace: ws,
        sessionId: session.id,
        sessionTitle: session.title,
        kind: "ci-failed",
        title: session.lifecycle.text,
        createdAt: session.updatedAt,
        actions: [
          { id: "done", label: "Done", primary: true },
          { id: "reply", label: "Reply" },
        ],
        data: { seq: session.lifecycle.seq, stage: session.lifecycle.stage },
      });
    }
  }

  return items.sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
  );
}
