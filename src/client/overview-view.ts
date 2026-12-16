/**
 * The overview of a session: the view the page opens a session in. From the
 * top: a status line, the pitch, the work below it (sub-agents and landing),
 * what needs the user, and the newest reply while one streams. The composer
 * and the header stay the page's own; the chat is a toggle away.
 * `docs/overview.md` has the design. This only draws: the page sends.
 */

import { html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type {
  FamilyLanding,
  HeldAct,
  OverviewMark,
  OverviewMember,
  SessionOverview,
  SessionRecord,
} from "../host/types.ts";
import { pullBadges } from "./details.ts";
import { renderMarkdown } from "./markdown.ts";
import { busGist } from "./model.ts";
import {
  landingLabel,
  landingSummary,
  lastSaid,
  newestReply,
  redline,
  statusLine,
  tail,
  turnsAgo,
} from "./overview-model.ts";
import { placeHash } from "./subagents.ts";

/** Labels the page draws as its own; any other is shown as written. */
export const MARK_CHOICES = ["pitch", "plan"] as const;

export interface OverviewContext {
  session: SessionRecord;
  overview: SessionOverview | null;
  sessions: Map<string, SessionRecord>;
  held: (sessionId: string) => HeldAct[];
  heldCard: (act: HeldAct) => TemplateResult;
  landing: FamilyLanding | null;
  landingPending: boolean;
  /** What the open transcript holds of the newest reply. */
  reply: ReturnType<typeof newestReply>;
  /** What the open transcript holds of the user's newest message. */
  said: ReturnType<typeof lastSaid>;
  /** Parts the user opened, by key. */
  open: Set<string>;
  toggle: (key: string) => void;
  mark: (seq: number, label: string) => void;
  approve: (mark: OverviewMark) => void;
  pushBack: (mark: OverviewMark) => void;
  refreshLanding: () => void;
  refill: (sessionId: string) => void;
  busy: (key: string) => boolean;
}

/**
 * A small menu to mark a message with a label: one the page knows, or one
 * typed. Used here and on the transcript's messages.
 */
export function markMenu(
  choose: (label: string) => void,
  labels: readonly string[] = MARK_CHOICES,
): TemplateResult {
  return html`
    <select
      class="mark-menu"
      title="Mark this message"
      aria-label="Mark this message as"
      @click="${(event: Event) => event.stopPropagation()}"
      @change="${(event: Event) => {
        const select = event.currentTarget as HTMLSelectElement;
        let label = select.value;
        select.value = "";
        if (label === "other") label = prompt("Mark it as:")?.trim() ?? "";
        if (label) choose(label);
      }}"
    >
      <option value="" selected>Mark as…</option>
      ${labels.map((label) => html`<option value="${label}">${label}</option>`)}
      <option value="other">other…</option>
    </select>
  `;
}

function markdown(text: string): TemplateResult {
  return html`<div class="md">${unsafeHTML(renderMarkdown(text))}</div>`;
}

/** One mark: the pitch, the plan, or the user's own label. */
function markCard(
  mark: OverviewMark,
  context: OverviewContext,
): TemplateResult {
  const changesKey = `changes:${mark.seq}`;
  const showing = context.open.has(changesKey);
  const pitch = mark.label === "pitch";
  const decision = mark.decision;
  return html`
    <article class="ov-card mark ${mark.label} by-${mark.origin} said-by-${mark
      .author ?? "none"}">
      <header>
        <span class="mark-label">${mark.label}</span>
        <span class="muted">v${mark.version} · ${turnsAgo(mark.turnsAgo)} ·
          ${mark.author === "user" ? "your words" : "the agent's words"},
          marked by ${mark.origin === "human" ? "you" : "the agent"}</span>
        ${mark.previous
          ? html`
            <button
              class="plain"
              aria-expanded="${showing}"
              @click="${() => context.toggle(changesKey)}"
            >what changed since v${mark.previous.version} ${showing
              ? "▾"
              : "▸"}</button>
          `
          : nothing}
      </header>
      ${showing && mark.previous
        ? html`
          <div class="redline">
            ${redline(mark.previous.text, mark.text).map((part) =>
              html`<div class="${part.kind}">${markdown(part.text)}</div>`
            )}
          </div>
        `
        : markdown(mark.text)}
      ${pitch
        ? html`
          <footer>
            ${decision
              ? html`<span class="decision ${decision.verdict}">${
                decision
                    .verdict === "approve"
                  ? "You approved this version"
                  : "You pushed back"
              }${
                decision.note ? html`: <q>${decision.note}</q>` : nothing
              }</span>`
              : nothing}
            ${decision?.verdict === "approve" ? nothing : html`
              <button
                class="primary"
                ?disabled="${context.busy(`decide:${mark.seq}`)}"
                @click="${() => context.approve(mark)}"
              >Approve</button>
            `}
            <button @click="${() => context.pushBack(mark)}">Push back…</button>
          </footer>
        `
        : nothing}
    </article>
  `;
}

/** The pitch slot: the marked pitch, else the newest reply, not marked. */
function pitchSlot(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult {
  const [first, ...others] = [
    ...overview.marks.filter((mark) => mark.label === "pitch"),
    ...overview.marks.filter((mark) => mark.label !== "pitch"),
  ];
  const latest = overview.latest;
  // With no pitch, this card is the one place the newest reply shows: what
  // is streaming now, or newer than the last finished turn's, wins.
  const reply = context.reply;
  const live = reply && (reply.streaming || reply.seq > (latest?.seq ?? 0))
    ? reply
    : null;
  if (!first || first.label !== "pitch") {
    return html`
      ${live
        ? html`
          <article class="ov-card latest ${live.streaming ? "streaming" : ""}">
            <header>
              <span class="mark-label unmarked">${live.streaming
                ? "replying"
                : "latest reply"}</span>
            </header>
            ${markdown(live.text)}
          </article>
        `
        : latest
        ? html`
          <article class="ov-card latest">
            <header>
              <span class="mark-label unmarked">latest reply</span>
              <span class="muted">${turnsAgo(latest.turnsAgo)}</span>
              ${markMenu((label) => context.mark(latest.seq, label))}
            </header>
            ${markdown(latest.text)}
          </article>
        `
        : nothing}
      ${first ? markCard(first, context) : nothing}
      ${others.map((mark) => markCard(mark, context))}
    `;
  }
  return html`
    ${markCard(first, context)} ${others.map((mark) => markCard(mark, context))}
  `;
}

function memberRow(
  member: OverviewMember,
  context: OverviewContext,
): TemplateResult {
  const landing = context.landing?.members.find((each) =>
    each.sessionId === member.sessionId
  );
  const failed = member.status === "error";
  const key = `report:${member.sessionId}`;
  const open = failed || context.open.has(key);
  const record = context.sessions.get(member.sessionId);
  const native = record?.subagents.filter((agent) => !agent.cleared) ?? [];
  const running = native.filter((agent) => agent.state === "running").length;
  const label = landingLabel(landing);
  return html`
    <li class="member ${member.status} ${member.archived ? "archived" : ""}"
      style="--depth: ${member.depth - 1}">
      <div class="member-line">
        <span class="dot ${member.status}"></span>
        <a href="${placeHash(member.sessionId)}">${member.title}</a>
        <span class="muted">${member.activity ??
          (member.status === "working"
            ? "working"
            : member.archived
            ? "archived"
            : member.status === "idle"
            ? "done"
            : member.status)}</span>
        ${native.length > 0
          ? html`<span class="muted">· ${native.length} sub-agent${
            native
                .length === 1
              ? ""
              : "s"
          }${running ? `, ${running} running` : ""}</span>`
          : nothing}
        ${label
          ? html`<span class="badge landing ${landing!.state}">${label}</span>`
          : nothing}
        ${(landing?.pulls ?? []).slice(0, 2).map((pull) =>
          html`
            <a class="badge pull ${pull.state}" href="${pull.url}"
              target="_blank" rel="noopener"
              title="${pull.title}">#${pull
                .number} ${pullBadges(pull)[0]?.label ?? pull.state}</a>
          `
        )}
      </div>
      ${failed && member.statusDetail
        ? html`<div class="member-error">${member.statusDetail}</div>`
        : nothing}
      ${member.report
        ? open
          ? html`
            <div class="member-report">
              ${markdown(member.report.text)}
              ${failed ? nothing : html`
                <button class="plain" @click="${() => context.toggle(key)}">
                  Less
                </button>
              `}
            </div>
          `
          : html`
            <button class="plain member-gist" @click="${() =>
              context.toggle(key)}">${busGist(member.report.text)}</button>
          `
        : nothing}
    </li>
  `;
}

/** The session's own sub-agents, the provider's, beside the bus children. */
function nativeRows(session: SessionRecord): TemplateResult | typeof nothing {
  const agents = session.subagents.filter((agent) => !agent.cleared);
  if (agents.length === 0) return nothing;
  return html`${
    agents.map((agent) =>
      html`
        <li class="member native ${agent.state}" style="--depth: 0">
          <div class="member-line">
            <span class="dot ${agent.state === "running"
              ? "working"
              : agent.state === "failed"
              ? "error"
              : "idle"}"></span>
            <a href="${placeHash(session.id, agent.id)}">${agent.description ||
              "sub-agent"}</a>
            <span class="muted">${agent.state} · inside this session</span>
          </div>
        </li>
      `
    )
  }`;
}

function workSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const { session } = context;
  const own = context.landing?.members.find((each) =>
    each.sessionId === session.id
  );
  const ownLabel = landingLabel(own);
  const native = session.subagents.filter((agent) => !agent.cleared);
  if (overview.members.length === 0 && native.length === 0 && !ownLabel) {
    return nothing;
  }
  const summary = landingSummary(context.landing);
  return html`
    <section class="ov-work">
      <header>
        <h2>Work</h2>
        <span class="muted">${overview.members.length > 0
          ? `${overview.members.length} session${
            overview.members.length === 1 ? "" : "s"
          } below`
          : ""}${summary ? ` · ${summary}` : ""}</span>
        <button
          class="plain"
          title="Look up commits and pull requests again"
          ?disabled="${context.landingPending}"
          @click="${context.refreshLanding}"
        >${context.landingPending ? "Checking…" : "Refresh"}</button>
      </header>
      ${ownLabel
        ? html`<p class="muted">This session's own work: ${ownLabel}${
          own!
              .branch
            ? ` on ${own!.branch}`
            : ""
        }.</p>`
        : nothing}
      <ul class="members">
        ${overview.members.map((member) => memberRow(member, context))}
        ${nativeRows(session)}
      </ul>
    </section>
  `;
}

/** What waits on the user here and below; each item links to its session. */
function needsSection(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const { session } = context;
  const family = [
    session.id,
    ...overview.members.filter((member) => !member.archived).map((member) =>
      member.sessionId
    ),
  ];
  const title = (id: string) => context.sessions.get(id)?.title ?? id;
  const where = (id: string) =>
    id === session.id
      ? nothing
      : html`<a class="home" href="${placeHash(id)}">in ${title(id)} ↗</a>`;
  const held = family.flatMap((id) =>
    context.held(id).map((act) => ({ id, act }))
  );
  const asks = family.slice(1).filter((id) => context.sessions.get(id)?.asks);
  const items = [
    ...held.map(({ id, act }) =>
      html`<div class="need held-need">${where(id)}${
        context.heldCard(act)
      }</div>`
    ),
    ...asks.map((id) =>
      html`<div class="need">${title(id)} ended its turn on a question. ${
        where(
          id,
        )
      }</div>`
    ),
    ...overview.needs.map((need) => {
      switch (need.kind) {
        case "parked":
          return html`
            <div class="need">
              The sub-agents have used their turns and are paused until you
              let them go on. ${where(need.sessionId)}
              <button
                ?disabled="${context.busy(`refill:${need.sessionId}`)}"
                @click="${() => context.refill(need.sessionId)}"
              >Let them go on</button>
            </div>
          `;
        case "failed":
          return html`
            <div class="need failed">
              ${need.title} stopped with an error${need.detail
                ? html`: <span class="muted">${need.detail}</span>`
                : nothing}. ${where(need.sessionId)}
            </div>
          `;
        case "decide":
          return html`
            <div class="need">
              ${need.title}'s ${need.label} v${need.version} waits for your
              decision. ${where(need.sessionId)}
            </div>
          `;
      }
    }),
  ];
  if (items.length === 0) return nothing;
  return html`
    <section class="ov-needs">
      <h2>Needs you</h2>
      ${items}
    </section>
  `;
}

/**
 * The newest reply below a marked pitch, while a turn streams it or when it
 * is newer than the pitch. With no pitch the pitch slot shows the newest
 * reply itself, so this shows nothing: never the same text twice.
 */
function replyStrip(
  overview: SessionOverview,
  context: OverviewContext,
): TemplateResult | typeof nothing {
  const reply = context.reply;
  if (!reply) return nothing;
  // What the pitch slot shows: the marked pitch, else the newest reply.
  // Without a pitch, the pitch slot shows the newest reply itself.
  const pitch = overview.marks.find((mark) => mark.label === "pitch");
  if (!pitch) return nothing;
  const shown = pitch.source?.to ?? 0;
  if (!reply.streaming && reply.seq <= shown) return nothing;
  return html`
    <section class="ov-reply ${reply.streaming ? "streaming" : ""}">
      <span class="mark-label">${reply.streaming
        ? "replying"
        : "latest reply"}</span>
      <div class="ov-reply-text">${markdown(tail(reply.text, 6))}</div>
    </section>
  `;
}

/** The user's own newest message, drawn as theirs, clamped until opened. */
function saidBlock(
  said: NonNullable<OverviewContext["said"]>,
  waiting: boolean,
  context: OverviewContext,
): TemplateResult {
  const key = `said:${said.seq}`;
  const open = context.open.has(key);
  const long = said.text.split("\n").length > 3 || said.text.length > 280;
  return html`
    <div class="ov-said">
      <span class="mark-label">${waiting
        ? "you said · waiting for a reply"
        : "you said"}</span>
      <div class="bubble ${long && !open ? "clamped" : ""}">${said.text}</div>
      ${long
        ? html`<button class="plain" @click="${() => context.toggle(key)}">
          ${open ? "Less" : "More"}
        </button>`
        : nothing}
    </div>
  `;
}

/**
 * Where the user's newest message goes, while it is still open: just before
 * the reply streaming to it, else last. Once the agent has answered it and
 * its turn is over, the message is not shown: the reply is what matters.
 */
function saidPlace(
  context: OverviewContext,
  strip: boolean,
  pitched: boolean,
): { at: "before-pitch" | "before-strip" | "last"; waiting: boolean } | null {
  const said = context.said;
  if (!said) return null;
  const reply = context.reply;
  const after = !!reply && (reply.streaming || reply.seq > said.seq);
  const busy = context.session.status === "working" ||
    context.session.status === "waiting";
  if (after && !busy) return null;
  // Without a pitch, the reply to it is in the pitch slot: it goes there.
  const at = !after
    ? "last"
    : strip
    ? "before-strip"
    : !pitched
    ? "before-pitch"
    : "last";
  return { at, waiting: !after && busy };
}

export function overviewView(context: OverviewContext): TemplateResult {
  const { overview } = context;
  if (!overview) {
    // Until helm sends it, what waits on the user is still shown.
    const held = context.held(context.session.id);
    return html`
      <section class="overview">
        <p class="muted">Loading…</p>
        ${held.map((act) => context.heldCard(act))}
      </section>
    `;
  }
  const line = statusLine(overview);
  const strip = replyStrip(overview, context);
  const said = context.said;
  const place = saidPlace(
    context,
    strip !== nothing,
    overview.marks.some((mark) => mark.label === "pitch"),
  );
  return html`
    <section class="overview">
      <div class="ov-status" role="status">
        <span class="dot ${overview.status.status}"></span>
        ${line.map((part, index) =>
          html`${index > 0 ? html`<span class="sep">·</span>` : nothing}<span
          >${part}</span>`
        )}
      </div>
      ${place?.at === "before-pitch"
        ? saidBlock(said!, false, context)
        : nothing}
      <div class="ov-pitch">${pitchSlot(overview, context)}</div>
      ${workSection(overview, context)} ${needsSection(overview, context)}
      ${place?.at === "before-strip"
        ? saidBlock(said!, false, context)
        : nothing}
      ${strip}
      ${place?.at === "last"
        ? saidBlock(said!, place.waiting, context)
        : nothing}
    </section>
  `;
}
