/**
 * The Artifacts section of a session's details rail: what its agent showed
 * the user to look at, the most lately shown first, each opened again with
 * one tap in the viewer it first opened in (`docs/artifacts.md`). The page's
 * alone: the host derives the list (`src/host/artifacts.ts`).
 */

import { html, nothing, type TemplateResult } from "lit";
import type {
  ArtifactVersion,
  SessionArtifact,
  SessionArtifacts,
} from "../host/types.ts";
import { localFileHref } from "../host/html-files.ts";
import { localImageHref } from "../host/images.ts";
import { modelViewHref } from "../host/model-paths.ts";
import { pastPanelHref, versionPath } from "../host/artifacts.ts";
import { icon, type IconName } from "./icons.ts";

/** Rows shown before "Show all". */
export const ARTIFACTS_SHOWN = 8;

/** A version the side viewer can switch to. */
export interface ViewerVersion {
  /** The kept version's id; null for the file or panel as it is now. */
  id: number | null;
  label: string;
  href: string;
}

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
  /** What it can switch to, newest first; left out, nothing to switch to. */
  versions?: ViewerVersion[];
  /** The one shown, of `versions`. */
  version?: number | null;
}

/** Where a file of a kind is viewed, as it is now or kept. */
function fileHref(
  kind: SessionArtifact["kind"],
  sessionId: string,
  path: string,
): string {
  return kind === "page"
    ? localFileHref(sessionId, path)
    : kind === "image"
    ? localImageHref(sessionId, path)
    : modelViewHref(sessionId, path);
}

/** A version's line in the viewer's picker. */
export function versionLabel(
  artifact: SessionArtifact,
  version: ArtifactVersion,
  ago: (at: string) => string,
): string {
  const parts = [`v${version.version}`, ago(version.at)];
  if (version.path && artifact.path && version.path !== artifact.path) {
    parts.push(version.path.split("/").at(-1)!);
  }
  if (version.note) parts.push(version.note);
  else if (version.excerpt) parts.push(`“${version.excerpt}”`);
  else if (version.origin === "seen") parts.push("changed on disk");
  return parts.join(" · ");
}

/**
 * Where an artifact opens: the side viewer, for a page, an image, a model
 * or a closed panel; undefined for an open panel with nothing kept, whose
 * card is on the page. `version` opens a kept one; left out, it opens as it
 * is now (an open panel: its newest kept version).
 */
export function artifactView(
  sessionId: string,
  artifact: SessionArtifact,
  ago: (at: string) => string = (at) => at,
  version?: number | null,
): ArtifactView | undefined {
  const kept = [...(artifact.versions ?? [])].reverse().flatMap(
    (each): ViewerVersion[] => {
      const href = artifact.kind === "panel"
        ? artifact.panelId ? pastPanelHref(artifact.panelId, each.id) : ""
        : each.path
        ? fileHref(artifact.kind, sessionId, versionPath(each.path, each.id))
        : "";
      return href
        ? [{ id: each.id, label: versionLabel(artifact, each, ago), href }]
        : [];
    },
  );
  let now: ViewerVersion | undefined;
  if (artifact.kind !== "panel" && artifact.path) {
    now = {
      id: null,
      label: "Now, on disk",
      href: fileHref(artifact.kind, sessionId, artifact.path),
    };
  } else if (artifact.panelId && artifact.panelStatus === "closed") {
    now = {
      id: null,
      label: "As it closed",
      href: pastPanelHref(artifact.panelId),
    };
  }
  const versions = now ? [now, ...kept] : kept;
  if (versions.length === 0) return undefined;
  const shown = versions.find((each) => each.id === (version ?? null)) ??
    versions[0];
  const panel = artifact.kind === "panel";
  return {
    session: sessionId,
    path: panel ? artifact.title : artifact.path!,
    href: shown.href,
    ...(panel
      ? {
        title: `${artifact.title} (${
          artifact.panelStatus === "open" ? "earlier versions" : "closed"
        }, read-only)`,
      }
      : {}),
    ...(panel || artifact.kind === "model" ? { themed: true } : {}),
    ...(versions.length > 1 ? { versions } : {}),
    version: shown.id,
  };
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
  /** Opens it in the viewer at its newest version, with the picker. */
  versions(artifact: SessionArtifact): void;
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
  const versions = artifact.versions?.length ?? 0;
  // What the agent said of its newest version, where it said something.
  const note = artifact.versions?.at(-1)?.note;
  const where = artifact.kind === "panel"
    ? `${artifact.home ? "Home · " : ""}${
      artifact.panelStatus === "open" ? "open" : "closed"
    }`
    : folder(artifact.path ?? "");
  return html`
    <li class="artifact ${context.showing === artifact.key ? "current" : ""}">
      <button
        class="plain artifact-open"
        title="${artifact.path ??
          artifact.title}${artifact.versions?.at(-1)?.note
          ? `\n${artifact.versions.at(-1)!.note}`
          : ""}"
        aria-label="${KIND_LABEL[artifact.kind]} ${artifact.title}"
        @click="${() => context.open(artifact)}"
      >
        <span class="artifact-icon">${icon(ICONS[artifact.kind])}</span>
        <span class="artifact-name">${artifact.title}</span>
        ${note
          ? html`<span class="artifact-where">${note}</span>`
          : html`<span class="artifact-where mono">${where}</span>`}
      </button>
      <div class="artifact-meta">
        <span title="${artifact.at}">${context.ago(artifact.at)}</span>
        ${versions > 1
          ? html`
            <span>·</span>
            <button
              class="plain flush artifact-versions"
              title="See its versions, and switch between them"
              @click="${() => context.versions(artifact)}"
            >${versions} versions</button>
          `
          : times > 1
          ? html`<span>· named ${times}${times >= 20 ? "+" : ""} times</span>`
          : nothing}
        ${last
          ? html`
            <span>·</span>
            <button
              class="plain flush artifact-from"
              title="Show the message it came from: ${last.excerpt}"
              @click="${() => context.goTo(last.seq)}"
            >${last.excerpt ? `“${last.excerpt}”` : "its message"}</button>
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
