/**
 * What the browser tab shows: the title says what the page is on and how
 * many acts wait on the human, and the icon gains an amber dot while any do,
 * so a tab in the background still says so.
 */

const TITLE_LENGTH = 40;

export type TabView =
  | { kind: "list" }
  | { kind: "new" }
  | { kind: "session"; title: string };

export function tabTitle(view: TabView, held: number): string {
  const prefix = held > 0 ? `(${held}) ` : "";
  if (view.kind === "list") return `${prefix}helm`;
  const name = view.kind === "new" ? "New session" : shorten(view.title);
  return `${prefix}${name} · helm`;
}

function shorten(title: string): string {
  const flat = title.replace(/\s+/g, " ").trim() || "Untitled";
  return flat.length > TITLE_LENGTH
    ? `${flat.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : flat;
}

/** The icon with an amber dot in its corner. */
export function heldIcon(svg: string): string {
  const dot = '<circle cx="26" cy="6" r="5.2" fill="#f5a623" ' +
    'stroke="#7a3215" stroke-width="1.2"/>';
  return svg.replace(/<\/svg>\s*$/, `${dot}</svg>`);
}

/** Keeps the page's title and icon in step with what it is given. */
export class Tab {
  #plain: string | null = null;
  #dotted: string | null = null;
  #fetching = false;
  #wantDot = false;

  show(view: TabView, held: number): void {
    const title = tabTitle(view, held);
    if (document.title !== title) document.title = title;
    this.#wantDot = held > 0;
    this.#icon();
  }

  #icon(): void {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    if (!this.#plain) {
      this.#plain = link.getAttribute("href");
      if (!this.#wantDot) return;
    }
    if (this.#wantDot && !this.#dotted) {
      if (!this.#fetching) void this.#loadDotted(this.#plain!);
      return;
    }
    const href = this.#wantDot ? this.#dotted! : this.#plain!;
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
  }

  async #loadDotted(href: string): Promise<void> {
    this.#fetching = true;
    try {
      const response = await fetch(href);
      if (!response.ok) return;
      this.#dotted = `data:image/svg+xml,${
        encodeURIComponent(heldIcon(await response.text()))
      }`;
      this.#icon();
    } catch {
      // The plain icon stays; the title still carries the count.
    } finally {
      this.#fetching = false;
    }
  }
}
