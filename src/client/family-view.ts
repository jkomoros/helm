/**
 * The family strip at the top of a session's overview (docs/overview.md):
 * a breadcrumb of the sessions above it, then one line of the others its
 * parent started and the ones it started, each a link with its status dot.
 * At most two lines: each scrolls sideways rather than wrapping, so on a
 * phone it never pushes what needs the user below the fold.
 */

import { html, nothing, type TemplateResult } from "lit";
import { CHIPS_SHOWN, type Family, type FamilySession } from "./family.ts";
import { placeHash } from "./subagents.ts";

export interface FamilyStripContext<S extends FamilySession> {
  self: S;
  family: Family<S>;
  /** The dot's class, as the sidebar's row has it. */
  tone: (session: S) => string;
  /** It waits on the user: marked on its chip. */
  needsYou: (session: S) => boolean;
  open: Set<string>;
  toggle: (key: string) => void;
  /** The user follows a link to a relative: it opens on its overview. */
  go: (sessionId: string) => void;
}

/** Breadcrumbs past this many above are folded in the middle. */
const CRUMBS_SHOWN = 3;

export function familyStrip<S extends FamilySession>(
  context: FamilyStripContext<S>,
): TemplateResult {
  const { self, family } = context;
  const link = (session: S, kind: "crumb" | "chip") => {
    const needs = context.needsYou(session);
    return html`
      <a
        class="fam-${kind} ${session.archived ? "archived" : ""} ${needs
          ? "needs"
          : ""}"
        href="${placeHash(session.id)}"
        title="${session.title}${session.archived ? " (archived)" : ""}${needs
          ? " · needs you"
          : ""}"
        @click="${() => context.go(session.id)}"
      ><span class="dot ${context.tone(session)}"></span><span class="fam-name"
            >${session.title}</span></a>
    `;
  };
  // The breadcrumb: team › root › … › parent › this.
  const crumbsKey = `family:crumbs:${self.id}`;
  const above = family.ancestors;
  const folded = above.length > CRUMBS_SHOWN && !context.open.has(crumbsKey);
  const shown = folded
    ? [above[0], ...above.slice(-(CRUMBS_SHOWN - 1))]
    : above;
  const sep = html`<span class="fam-sep" aria-hidden="true">›</span>`;
  const crumbs = above.length > 0 || family.team
    ? html`
      <div class="fam-line fam-up">
        ${family.team
          ? html`
            <span class="fam-team" title="A team: its sessions run together"
            >team ${family.team.title}</span>${sep}
          `
          : nothing}
        ${shown.map((each, index) =>
          html`${link(each, "crumb")}${sep}${
            folded && index === 0
              ? html`
                <button class="plain small fam-more"
                  title="Show the ${above.length - shown.length} between"
                  @click="${() => context.toggle(crumbsKey)}">…</button>${sep}
              `
              : nothing
          }`
        )}
        <span class="fam-here" aria-current="page">${self.title}</span>
      </div>
    `
    : nothing;
  // Beside and below: chips, folded past a few, archived ones behind a count.
  const group = (
    label: string,
    hint: string,
    live: S[],
    archived: S[],
    key: string,
  ) => {
    if (live.length === 0 && archived.length === 0) return nothing;
    const all = context.open.has(`${key}:all`);
    const old = context.open.has(`${key}:archived`);
    const chips = all ? live : live.slice(0, CHIPS_SHOWN);
    return html`
      <span class="fam-group">
        <span class="fam-label" title="${hint}">${label}</span>
        ${chips.map((each) => link(each, "chip"))}
        ${live.length > chips.length
          ? html`
            <button class="plain small fam-more"
              @click="${() => context.toggle(`${key}:all`)}"
            >+${live.length - chips.length} more</button>
          `
          : nothing}
        ${old ? archived.map((each) => link(each, "chip")) : nothing}
        ${archived.length > 0
          ? html`
            <button class="plain small fam-more"
              @click="${() => context.toggle(`${key}:archived`)}"
            >${old ? "hide archived" : `${archived.length} archived`}</button>
          `
          : nothing}
      </span>
    `;
  };
  const besideHint = family.ancestors.length > 0
    ? "The other sessions its parent started"
    : "The other sessions of its team";
  const beside = group(
    family.ancestors.length > 0 ? "beside" : "teammates",
    besideHint,
    family.siblings,
    family.archivedSiblings,
    `family:siblings:${self.id}`,
  );
  const below = group(
    "started",
    "The sessions this one started",
    family.children,
    // Archived children alone do not make a strip; with live ones, they fold.
    family.children.length > 0 ? family.archivedChildren : [],
    `family:children:${self.id}`,
  );
  // A session of the user's own that another started: where it came from.
  const from = above.length === 0 && self.startedFrom
    ? html`
      <div class="fam-line fam-from">
        <span class="fam-label"
          title="It is not that session's child: it reports to nobody"
        >started from</span>
        <a class="fam-crumb" href="${placeHash(self.startedFrom.sessionId)}"
          @click="${() => context.go(self.startedFrom!.sessionId)}"
        ><span class="fam-name">${self.startedFrom.title}</span></a>
      </div>
    `
    : nothing;
  return html`
    <nav class="ov-family" aria-label="This session's family">
      ${from}${crumbs}
      ${beside === nothing && below === nothing ? nothing : html`
        <div class="fam-line fam-kin">${beside}${below}</div>
      `}
    </nav>
  `;
}
