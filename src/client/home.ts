/**
 * A repository's home: the open panel a session marked as one, reached from
 * the repository's place in the sidebar and shown as a page of its own. The
 * panel is drawn as any open panel is (`panel-view.ts`); this adds only where
 * it is listed and what stands around it. See `docs/agent-panels.md`, step 8.
 */

import { html, nothing, type TemplateResult } from "lit";
import type { OpenPanel, PanelHome } from "../host/types.ts";
import { ago } from "./details.ts";

/** What the page needs of the session that owns a home. */
export interface HomeOwner {
  id: string;
  title: string;
  archived: boolean;
}

export interface Home<S extends HomeOwner = HomeOwner> {
  repo: string;
  panel: OpenPanel & { home: PanelHome };
  session: S;
}

function isHome(panel: OpenPanel): panel is OpenPanel & { home: PanelHome } {
  return panel.home !== undefined;
}

/** The repository's name: its directory's last part. */
export function repoName(repo: string): string {
  return repo.split("/").filter(Boolean).at(-1) ?? repo;
}

/**
 * The homes to list, by repository name: each open panel marked as one,
 * whose session the page knows and is not archived (an archived session's
 * home goes with it). The newest stands if two name one repository.
 */
export function homesOf<S extends HomeOwner>(
  panels: Iterable<OpenPanel>,
  session: (id: string) => S | undefined,
): Home<S>[] {
  const byRepo = new Map<string, Home<S>>();
  for (const panel of panels) {
    if (!isHome(panel)) continue;
    const owner = session(panel.sessionId);
    if (!owner || owner.archived) continue;
    const held = byRepo.get(panel.home.repo);
    if (held && held.panel.createdAt > panel.createdAt) continue;
    byRepo.set(panel.home.repo, {
      repo: panel.home.repo,
      panel,
      session: owner,
    });
  }
  return [...byRepo.values()].sort((a, b) =>
    repoName(a.repo).localeCompare(repoName(b.repo)) ||
    a.repo.localeCompare(b.repo)
  );
}

const PREFIX = "#/home/";

/** The address of a repository's home. */
export function homeHash(repo: string): string {
  return `${PREFIX}${encodeURIComponent(repo)}`;
}

/** The repository whose home an address names; null for any other. */
export function parseHome(hash: string): string | null {
  if (!hash.startsWith(PREFIX)) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length)) || null;
  } catch {
    return null;
  }
}

/** A home's row in the sidebar. */
export function homeRow(
  home: Home,
  current: boolean,
  now: number,
): TemplateResult {
  return html`
    <div class="rail-line">
      <a
        class="session-row home-row ${current ? "current" : ""}"
        aria-current="${current ? "page" : "false"}"
        href="${homeHash(home.repo)}"
        title="${`The home of ${home.repo}: a page kept by the session “${home.session.title}”, last updated ${
          ago(home.panel.updatedAt, now)
        }`}"
      >
        <span class="home-mark" aria-hidden="true">⌂</span>
        <span class="session-title">
          Home<span class="home-of"> · ${repoName(home.repo)}</span>
          <span class="session-meta">${home.panel.title}</span>
        </span>
        <span class="home-age">${ago(home.panel.updatedAt, now)}</span>
      </a>
    </div>
  `;
}

/**
 * The home as a page: helm's own head (whose it is, how fresh, the way to
 * the session that keeps it), then the panel's card.
 */
export function homePage(
  repo: string,
  home: Home | undefined,
  card: (panel: OpenPanel) => TemplateResult,
  owner: (id: string) => HomeOwner | undefined,
  now: number,
  /** Brings back the home closed last (`home-reopen`), and whether it is on its way. */
  reopen?: { busy: boolean; run(): void },
): TemplateResult {
  if (!home) {
    return html`
      <main class="pane home">
        <header class="pane-head">
          <a class="back" href="#">Sessions</a>
          <h1>${repoName(repo)}</h1>
        </header>
        <div class="home-none">
          <p class="muted">
            This repository has no home now: the session that kept it closed
            it, or was archived.
          </p>
          ${reopen
            ? html`
              <button
                class="plain home-reopen"
                title="Opens the home closed last as it was, and tells the session that kept it"
                ?disabled="${reopen.busy}"
                @click="${() => reopen.run()}"
              >Bring back the last home</button>
            `
            : nothing}
        </div>
      </main>
    `;
  }
  const replaced = home.panel.home.replaced;
  const before = replaced ? owner(replaced.sessionId) : undefined;
  return html`
    <main class="pane home">
      <header class="pane-head">
        <a class="back" href="#">Sessions</a>
        <h1 title="${repo}">Home · ${repoName(repo)}</h1>
        <span
          class="muted home-updated"
          title="${`Last written by its session at ${
            new Date(home.panel.updatedAt).toLocaleString()
          }. A page read from a file shows its file as it changes.`}"
        >updated ${ago(home.panel.updatedAt, now)}</span>
        <a
          class="home-lead"
          href="#/s/${home.session.id}"
          title="The session that keeps this page, and is sent what you send from it"
        >${home.session.title} ›</a>
      </header>
      <div class="home-body">
        ${replaced
          ? html`
            <p class="muted home-replaced">
              It took the place of “${replaced.title}”, the home kept by
              ${before
                ? html`<a href="#/s/${before.id}">${before.title}</a>`
                : "another session"}.
            </p>
          `
          : nothing}
        ${card(home.panel)}
      </div>
    </main>
  `;
}
