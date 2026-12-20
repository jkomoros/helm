/**
 * What the browser tab shows: the title says what the page is on and how
 * many acts wait on the human, and the icon gains an amber dot while any do,
 * so a tab in the background still says so. In the Mac app the Dock icon
 * carries the count too, in the same amber.
 */

import { showDockBadge } from "./app-window.ts";
import { inkOn } from "./touch-icon.ts";
import {
  badgeIdentity,
  type InstanceIdentity,
  tintedIcon,
} from "../shared/instance.ts";

const TITLE_LENGTH = 40;

export type TabView =
  | { kind: "list" }
  | { kind: "new" }
  | { kind: "session"; title: string };

export function tabTitle(
  view: TabView,
  held: number,
  instance: InstanceIdentity = {},
): string {
  // The mark leads, so a tab squeezed to its first letters still shows it.
  const mark = instance.mark ? `${instance.mark} ` : "";
  const prefix = `${mark}${held > 0 ? `(${held}) ` : ""}`;
  const helm = instance.name ?? "helm";
  if (view.kind === "list") {
    return instance.name ? `${prefix}${helm} · helm` : `${prefix}helm`;
  }
  const name = view.kind === "new" ? "New session" : shorten(view.title);
  return `${prefix}${name} · ${helm}`;
}

function shorten(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim() || "Untitled";
  return flat.length > TITLE_LENGTH
    ? `${flat.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : flat;
}

/** What the Dock icon's pill says: nothing at none, and short when many. */
export function dockLabel(held: number): string {
  if (held <= 0) return "";
  return held > 99 ? "99+" : String(held);
}

/** What the Dock icon carries of this helm (src/shared/instance.ts). */
export const dockIdentity = badgeIdentity;

/** The page's own amber for what waits on the human (`--waiting`). */
function waitingColor(): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue("--waiting").trim() || "#f0a63a";
}

/** The icon with an amber dot in its corner. */
export function heldIcon(svg: string): string {
  const dot = '<circle cx="26" cy="6" r="5.2" fill="#f5a623" ' +
    'stroke="#7a3215" stroke-width="1.2"/>';
  return svg.replace(/<\/svg>\s*$/, `${dot}</svg>`);
}

export { tintedIcon };

/**
 * The icon with this helm's mark on a disc of its colour in the lower left,
 * as on its Dock and Home Screen icons (touch-icon.ts).
 */
export function markedIcon(svg: string, mark: string, accent?: string): string {
  const back = accent ?? "#26262b";
  const text = mark.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const disc = `<circle cx="8.2" cy="23.8" r="7.6" fill="${back}" ` +
    'stroke="#fff" stroke-width="1.1"/>' +
    `<text x="8.2" y="24.3" font-size="9" font-weight="bold" ` +
    'font-family="system-ui, sans-serif" text-anchor="middle" ' +
    `dominant-baseline="central" fill="${inkOn(back)}">${text}</text>`;
  return svg.replace(/<\/svg>\s*$/, `${disc}</svg>`);
}

/** Keeps the page's title and icon in step with what it is given. */
export class Tab {
  #plain: string | null = null;
  #source: string | null = null;
  #fetching = false;
  #wantDot = false;
  #color: string | undefined;
  #mark: string | undefined;
  #dock: string | null = null;

  show(view: TabView, held: number, instance: InstanceIdentity = {}): void {
    const title = tabTitle(view, held, instance);
    if (document.title !== title) document.title = title;
    this.#wantDot = held > 0;
    this.#color = instance.color;
    this.#mark = badgeIdentity(instance).mark;
    this.#icon();
    // Sent again only when it changes; the colour follows light and dark.
    const label = dockLabel(held);
    const color = label ? waitingColor() : "";
    const identity = dockIdentity(instance);
    const key = JSON.stringify([label, color, identity]);
    if (key !== this.#dock) {
      this.#dock = key;
      showDockBadge(label, color, identity);
    }
  }

  #icon(): void {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    this.#plain ??= link.getAttribute("href");
    let href = this.#plain!;
    if (this.#wantDot || this.#color || this.#mark) {
      if (this.#source === null) {
        if (!this.#fetching) void this.#load(this.#plain!);
        return;
      }
      let svg = this.#source;
      if (this.#color) svg = tintedIcon(svg, this.#color);
      if (this.#mark) svg = markedIcon(svg, this.#mark, this.#color);
      if (this.#wantDot) svg = heldIcon(svg);
      href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    }
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
  }

  async #load(href: string): Promise<void> {
    this.#fetching = true;
    try {
      const response = await fetch(href);
      if (!response.ok) return;
      this.#source = await response.text();
      this.#icon();
    } catch {
      // The plain icon stays; the title still carries the count.
    } finally {
      this.#fetching = false;
    }
  }
}
