/**
 * The Artifacts section of a session's details rail: what its agent showed
 * the user to look at, the most lately shown first, each opened again with
 * one tap in the viewer it first opened in (`docs/artifacts.md`). The page's
 * alone: the host derives the list (`src/host/artifacts.ts`).
 */

import { html, nothing, type TemplateResult } from "lit";
import type { SessionArtifact, SessionArtifacts } from "../host/types.ts";
import { localFileHref } from "../host/html-files.ts";
import { localImageHref } from "../host/images.ts";
import { modelViewHref } from "../host/model-paths.ts";
import { pastPanelHref } from "../host/artifacts.ts";
import { icon, type IconName } from "./icons.ts";

/** Rows shown before "Show all". */
export const ARTIFACTS_SHOWN = 8;

/** What the side viewer is asked to show for an artifact. */
export interface ArtifactView {
  session: string;
  /** The file's path, or the panel's title: the viewer's heading. */
  path: string;
  href: string;
  /** Where the page comes from, if not a file: a closed panel. */
  title?: string;
  /** A page of helm's own kit that takes helm's colours. */
  themed?: boolean;
}

/**
 * Where an artifact opens: the side viewer, for a page, an image, a model
 * or a closed panel; undefined for an open panel, whose card is on the page.
 */
export function artifactView(
  sessionId: string,
  artifact: SessionArtifact,
): ArtifactView | undefined {
  const path = artifact.path;
  switch (artifact.kind) {
    case "page":
      return path
        ? { session: sessionId, path, href: localFileHref(sessionId, path) }
        : undefined;
    case "image":
      return path
        ? { session: sessionId, path, href: localImageHref(sessionId, path) }
        : undefined;
    case "model":
      return path
        ? {
          session: sessionId,
          path,
          href: modelViewHref(sessionId, path),
          themed: true,
        }
        : undefined;
    case "panel":
      return artifact.panelId && artifact.panelStatus === "closed"
        ? {
          session: sessionId,
          path: artifact.title,
          title: `${artifact.title} (closed, read-only)`,
          href: pastPanelHref(artifact.panelId),
          themed: true,
        }
        : undefined;
  }
}

const ICONS: Record<SessionArtifact["kind"], IconName> = {
  page: "page",
  image: "image",
  model: "cube",
  panel: "side-panel",
};

const KIND_LABEL: Record<SessionArtifact["kind"], string> = {
  page: "Page",
  image: "Image",
  model: "3D model",
  panel: "Panel",
};

export interface ArtifactsContext {
  /** Every row, not the newest few. */
  all: boolean;
  showAll(): void;
  open(artifact: SessionArtifact): void;
  /** Shows the message a mention came from. */
  goTo(seq: number): void;
  ago(at: string): string;
  /** The artifact the side viewer shows now, by key. */
  showing?: string;
}

/** The directory a path is in, shortened from the left for a narrow rail. */
function folder(path: string): string {
  const dir = path.slice(0, path.lastIndexOf("/")) || "/";
  return dir.length > 40 ? `…${dir.slice(-39)}` : dir;
}

function row(
  artifact: SessionArtifact,
  context: ArtifactsContext,
): TemplateResult {
  const last = artifact.mentions.at(-1);
  const times = artifact.mentions.length;
  const where = artifact.kind === "panel"
    ? `${artifact.home ? "Home · " : ""}${
      artifact.panelStatus === "open" ? "open" : "closed"
    }`
    : folder(artifact.path ?? "");
  return html`
    <li class="artifact ${context.showing === artifact.key ? "current" : ""}">
      <button
        class="plain artifact-open"
        title="${artifact.path ?? artifact.title}"
        aria-label="${KIND_LABEL[artifact.kind]} ${artifact.title}"
        @click="${() => context.open(artifact)}"
      >
        <span class="artifact-icon">${icon(ICONS[artifact.kind])}</span>
        <span class="artifact-name">${artifact.title}</span>
        <span class="artifact-where mono">${where}</span>
      </button>
      <div class="artifact-meta">
        <span title="${artifact.at}">${context.ago(artifact.at)}</span>
        ${last
          ? html`
            ·
            <button
              class="plain flush artifact-from"
              title="Show the message it came from"
              @click="${() => context.goTo(last.seq)}"
            >${last.excerpt ? `“${last.excerpt}”` : "its message"}</button>
            ${times > 1
              ? html`<span class="muted">· named ${times}${
                times >= 20 ? "+" : ""
              } times</span>`
              : nothing}
          `
          : nothing}
      </div>
    </li>
  `;
}

/** The section, or a line saying there is nothing yet. */
export function artifactsSection(
  list: SessionArtifacts | undefined,
  context: ArtifactsContext,
): TemplateResult {
  const artifacts = list?.artifacts ?? [];
  const shown = context.all ? artifacts : artifacts.slice(0, ARTIFACTS_SHOWN);
  return html`
    <section class="artifacts">
      <h3>
        Artifacts
        ${artifacts.length > 0
          ? html`<span class="count">${artifacts.length}</span>`
          : nothing}
      </h3>
      ${!list
        ? html`<p class="muted">Looking…</p>`
        : artifacts.length === 0
        ? html`<p class="muted">
          Nothing shown yet: pages, images and models its messages name, and
          its panels, list here.
        </p>`
        : html`
          <ul class="artifact-list">
            ${shown.map((artifact) => row(artifact, context))}
          </ul>
          ${shown.length < artifacts.length
            ? html`
              <button class="plain show-done" @click="${context.showAll}">
                Show all ${artifacts.length}
              </button>
            `
            : nothing}
        `}
    </section>
  `;
}

/** Flashes what a row took the user to, as a quote's place is flashed. */
export function flash(element: HTMLElement): void {
  element.classList.remove("quote-flash");
  // Read layout so the animation starts again on a second tap.
  void element.offsetWidth;
  element.classList.add("quote-flash");
}
