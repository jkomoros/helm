/**
 * helm's own small icons: one family of monochrome inline SVGs, drawn in
 * `currentColor` on a 16-unit grid with the 1.4 stroke of the sidebar
 * header's buttons, and sized to the text around them (1em, `.icon` in
 * styles.css).
 *
 * Why: the user found emoji used as UI chrome (🔔 by Send, 🔒, ⚠) trashy, and
 * asked for simple icons wherever a glyph acts as one: a colour emoji renders
 * in the platform's emoji font, in its own colours and weight, and even a
 * monochrome symbol (✕ ✓ ✦) is drawn by whichever font has it, at its own
 * size and baseline. `test/no_emoji_ui_test.ts` fails on emoji in
 * `src/client` and points here. Agents' own text (messages, markdown) is
 * theirs and is not touched; keycaps (⌘ ↵) and arrows in prose stay text.
 */

import { html, svg, type SVGTemplateResult, type TemplateResult } from "lit";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";

/**
 * Icons that also go into markdown helm renders to a string, out of Lit's
 * reach (`iconMarkup`), as their raw paths.
 */
const RAW = {
  // Out of the page: a box with an arrow leaving it, for a new tab.
  external:
    '<path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5"/><path d="M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>',
  // A window with a pane on its right, for helm's side panel.
  "side-panel":
    '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M9.5 3v10"/>',
  // A cube, for a 3D model.
  cube:
    '<path d="M8 1.8 13.5 4.8v6.4L8 14.2 2.5 11.2V4.8Z"/><path d="M2.5 4.8 8 7.8l5.5-3M8 7.8v6.4"/>',
};

const PATHS = {
  external: svg`${unsafeSVG(RAW.external)}`,
  "side-panel": svg`${unsafeSVG(RAW["side-panel"])}`,
  cube: svg`${unsafeSVG(RAW.cube)}`,
  // A picture: a frame with a hill and the sun, for an image.
  image: svg`
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M2.5 11.5l3.5-3.5 3 3 1.5-1.5 3 3" />
    <circle cx="10.5" cy="6" r="1" />
  `,
  // A page with its corner turned, for a web page.
  page: svg`
    <path
      d="M4 1.8h5.2L12.5 5v8.2a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1Z" />
    <path d="M9 1.8V5.3h3.5" />
  `,
  x: svg`
    <path d="M4 4l8 8M12 4l-8 8" />
  `,
  check: svg`
    <path d="M3 8.5l3.2 3.2L13 4.8" />
  `,
  // A stage or step not reached yet; `dot`, one under way.
  circle: svg`
    <circle cx="8" cy="8" r="4.5" />
  `,
  dot: svg`
    <circle cx="8" cy="8" r="4.5" fill="currentColor" />
  `,
  warning: svg`
    <path d="M8 2.2 14.2 13H1.8z" />
    <path d="M8 6.4v3" />
    <circle cx="8" cy="11.3" r=".6" fill="currentColor" stroke="none" />
  `,
  blocked: svg`
    <circle cx="8" cy="8" r="5.8" />
    <path d="M3.9 12.1l8.2-8.2" />
  `,
  pause: svg`
    <path d="M5.8 3.5v9M10.2 3.5v9" stroke-width="2" />
  `,
  // A chip with pins: a process at work on the CPU.
  cpu: svg`
    <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
    <path
      d="M6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14" />
  `,
  // A sun: helm keeps the Mac awake.
  sun: svg`
    <circle cx="8" cy="8" r="2.8" />
    <path
      d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
  `,
  // Spare quota, and the top-tier model: a four-pointed spark.
  spark: svg`
    <path fill="currentColor" stroke="none"
      d="M8 1.5c.5 3.6 2.9 6 6.5 6.5-3.6.5-6 2.9-6.5 6.5-.5-3.6-2.9-6-6.5-6.5 3.6-.5 6-2.9 6.5-6.5z" />
  `,
  pencil: svg`
    <path d="M10.5 2.8l2.7 2.7-7.7 7.7-3.3.6.6-3.3z" />
    <path d="M9 4.3l2.7 2.7" />
  `,
  bell: svg`
    <path d="M4 11V7a4 4 0 0 1 8 0v4l1.2 1.5H2.8z" />
    <path d="M6.6 14a1.5 1.5 0 0 0 2.8 0" />
  `,
  "bell-filled": svg`
    <path d="M4 11V7a4 4 0 0 1 8 0v4l1.2 1.5H2.8z" fill="currentColor" />
    <path d="M6.6 14a1.5 1.5 0 0 0 2.8 0" />
  `,
  lock: svg`
    <rect x="3.5" y="7" width="9" height="7" rx="1.4" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  `,
  clock: svg`
    <circle cx="8" cy="8" r="5.8" />
    <path d="M8 4.8V8l2.2 1.4" />
  `,
  person: svg`
    <circle cx="8" cy="5.2" r="2.7" />
    <path d="M2.8 14a5.2 5.2 0 0 1 10.4 0" />
  `,
  chat: svg`
    <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
  `,
  refresh: svg`
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M11.8 1.8v2.8H9" />
  `,
  // A pull request: two branches, one merging into the other.
  pull: svg`
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="12.5" r="1.5" />
    <path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.5" />
    <path d="M9 3l-1.5 1.5L9 6" />
  `,
  // Landed: down onto the line.
  landed: svg`
    <path d="M8 2.5v7M4.8 6.5 8 9.7l3.2-3.2M3 13h10" />
  `,
  // Deployed: up and out.
  deploy: svg`
    <path d="M8 10.5v-8M4.8 5.5 8 2.3l3.2 3.2M3 13h10" />
  `,
  terminal: svg`
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M4.8 6.3 6.8 8l-2 1.7M8.5 10h2.7" />
  `,
  // Work going on below: an arrow down and in.
  below: svg`
    <path d="M4 2.5v5.5a2 2 0 0 0 2 2h6.5M10 7.5l2.5 2.5-2.5 2.5" />
  `,
  more: svg`
    <circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
  `,
  // A fold: points right when shut; turned a quarter down when open.
  chevron: svg`
    <path d="M6 3.5 10.5 8 6 12.5" />
  `,
  up: svg`
    <path d="M8 13V3M4 7l4-4 4 4" />
  `,
  down: svg`
    <path d="M8 3v10M4 9l4 4 4-4" />
  `,
  back: svg`
    <path d="M13 8H3M7 4 3 8l4 4" />
  `,
  forward: svg`
    <path d="M3 8h10M9 4l4 4-4 4" />
  `,
  checkbox: svg`
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
  `,
  "checkbox-checked": svg`
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
    <path d="M5 8.2l2 2 4-4.2" />
  `,
  // The providers' marks: Claude's starburst, Codex's diamond, Gemini's disc
  // in two halves (the twins its name is for).
  claude: svg`
    <path d="M8 2v12M2.8 5l10.4 6M2.8 11l10.4-6" />
  `,
  codex: svg`
    <path fill="currentColor" stroke="none" d="M8 2.2 13.8 8 8 13.8 2.2 8z" />
  `,
  antigravity: svg`
    <circle cx="8" cy="8" r="5.5" />
    <path fill="currentColor" stroke="none" d="M8 2.5a5.5 5.5 0 0 0 0 11z" />
  `,
} satisfies Record<string, SVGTemplateResult>;

export type IconName = keyof typeof PATHS;

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(PATHS, name);
}

/**
 * An icon, decorative (aria-hidden): whatever names it for a screen reader
 * is the text, `title` or `aria-label` beside it.
 */
export function icon(name: IconName): TemplateResult {
  return html`
    <svg
      class="icon icon-${name}"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    >${PATHS[name]}</svg>
  `;
}

/** An icon of `RAW`, as markup, for HTML helm writes into a string itself. */
export function iconMarkup(name: keyof typeof RAW): string {
  return `<svg class="icon icon-${name}" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${
    RAW[name]
  }</svg>`;
}
