/**
 * A change's lifecycle line on the overview: PR → CI → landed → deployed →
 * active, as the host worked them out (`src/host/lifecycle.ts`). Large under
 * the session's status line, small on each Work row.
 */

import { html, nothing, type TemplateResult } from "lit";
import { icon, type IconName } from "./icons.ts";
import type { LifecycleStage, MemberLanding } from "../host/types.ts";

const MARK: Record<LifecycleStage["state"], IconName> = {
  done: "check",
  pending: "circle",
  failed: "x",
};

const SAID: Record<LifecycleStage["state"], string> = {
  done: "done",
  pending: "not yet",
  failed: "failed",
};

/**
 * The strip, or nothing when there is no change to follow. Small shows a
 * detail only for a failed stage; the rest have theirs on hover.
 */
export function lifecycleStrip(
  landing: MemberLanding | undefined,
  small = false,
): TemplateResult | typeof nothing {
  const stages = landing?.lifecycle ?? [];
  if (stages.length === 0) return nothing;
  return html`
    <ol class="lifecycle ${small ? "small" : ""}" aria-label="Lifecycle">
      ${stages.map((stage) => {
        const shown = stage.detail && (!small || stage.state === "failed");
        const title = `${stage.name}: ${SAID[stage.state]}${
          stage.detail ? ` · ${stage.detail}` : ""
        }`;
        // Not landed yet reads as that, with what there is to land: "not
        // landed: 2 commits, uncommitted changes", never "landed
        // uncommitted".
        const unlanded = stage.name === "landed" && stage.state === "pending";
        const body = html`<span class="stage-mark">${
          icon(MARK[stage.state])
        }</span>
          <span class="stage-name">${
          unlanded
            ? `not landed${stage.detail && shown ? ":" : ""}`
            : stage.name
        }</span>${
          shown
            ? html`<span class="stage-detail">${stage.detail}</span>`
            : nothing
        }`;
        return html`<li class="stage ${stage.state}" title="${title}">${
          stage.url
            ? html`<a href="${stage.url}" target="_blank" rel="noopener">${body}</a>`
            : body
        }</li>`;
      })}
    </ol>
  `;
}
