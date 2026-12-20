/**
 * A context menu, in place of the browser's own: opened at the pointer or
 * under a button, kept on screen, with submenus. It is driven by the mouse,
 * by touch and by the keyboard (arrows, Home, End, Enter, Escape), and
 * closes on a choice, Escape, a press outside, scrolling or a resize. What
 * it lists comes from `menu.ts`.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import { keycap } from "./keycaps.ts";
import {
  type MenuItem,
  placeMenu,
  placeSubmenu,
  placeUnder,
  type Point,
} from "./menu.ts";

interface Level {
  items: MenuItem[];
  label: string;
  /** Which item has the focus, or -1. */
  active: number;
  /** Set once the level has been measured and put in its place. */
  at: Point | null;
}

const choosable = (item: MenuItem | undefined) =>
  !!item && (item.kind === "submenu" ||
    (item.kind === "action" && !item.disabled));

export class ContextMenu extends LitElement {
  #levels: Level[] = [];
  #origin: Point | DOMRect = { x: 0, y: 0 };
  #opener: HTMLElement | null = null;
  /** What the menu is for, so a second ask for the same one is let be. */
  key: string | null = null;
  /**
   * The menu a press on its own button last closed, and when: that press's
   * click must not open it again. Only such a press sets it, so a menu
   * closed some other way (a press elsewhere, a scroll, Escape, a choice)
   * never swallows the next click on its button.
   */
  closed: { key: string; at: number } | null = null;
  /** Called when the menu closes, however it does. */
  onClose: (() => void) | null = null;

  protected override createRenderRoot() {
    return this;
  }

  /** Whether a press closed the menu for `key` just now, as a click began. */
  justClosed(key: string): boolean {
    return this.closed?.key === key && Date.now() - this.closed.at < 400;
  }

  get isOpen(): boolean {
    return this.#levels.length > 0;
  }

  /**
   * Opens the menu at a point, or under an element's box. `opener` has the
   * focus back when it closes.
   */
  open(
    items: MenuItem[],
    at: Point | DOMRect,
    options: {
      key: string;
      label: string;
      opener?: HTMLElement | null;
      /** A submenu, by its label, to open at once with the focus in it. */
      submenu?: string;
    },
  ): void {
    if (this.isOpen && this.key === options.key) return;
    if (this.isOpen) this.close(false);
    this.key = options.key;
    this.#origin = at;
    this.#opener = options.opener ??
      (document.activeElement as HTMLElement | null);
    // From the keyboard, the first item has the focus; from a pointer too,
    // so that the arrows work at once.
    this.#levels = [{
      items,
      label: options.label,
      active: items.findIndex(choosable),
      at: null,
    }];
    document.addEventListener("pointerdown", this.#outside, true);
    addEventListener("scroll", this.#scrolled, true);
    addEventListener("resize", this.#dismiss);
    addEventListener("blur", this.#dismiss);
    const sub = options.submenu === undefined
      ? -1
      : items.findIndex((item) =>
        item.kind === "submenu" && item.label === options.submenu
      );
    if (sub >= 0) this.#openSubmenu(0, sub, true);
    this.requestUpdate();
  }

  close(refocus = true): void {
    if (!this.isOpen) return;
    this.#levels = [];
    this.key = null;
    document.removeEventListener("pointerdown", this.#outside, true);
    removeEventListener("scroll", this.#scrolled, true);
    removeEventListener("resize", this.#dismiss);
    removeEventListener("blur", this.#dismiss);
    if (refocus && this.#opener?.isConnected) {
      this.#opener.focus({ preventScroll: true });
    }
    this.#opener = null;
    this.requestUpdate();
    this.onClose?.();
  }

  #dismiss = () => this.close(false);

  #outside = (event: Event) => {
    const target = event.target as Node;
    if (this.contains(target)) return;
    // A press on the menu's own button closes it, and that click is the
    // same gesture; a press anywhere else is not, so the button's next
    // click, however soon, opens the menu again.
    this.closed = this.key && this.#opener?.contains(target)
      ? { key: this.key, at: Date.now() }
      : null;
    this.close(false);
  };

  /**
   * A scroll closes the menu only when it moves what the menu was opened
   * from: the page, or a list holding the opener. Some other pane scrolling
   * on its own, such as a transcript keeping to its end as steps stream in,
   * leaves it be; it used to close the menu the moment it opened, so in a
   * busy session a click on ⋯ seemed lost.
   */
  #scrolled = (event: Event) => {
    const target = event.target;
    if (target instanceof Node && this.contains(target)) return;
    const opener = this.#opener;
    if (
      opener?.isConnected && target instanceof Node &&
      target !== document && !target.contains(opener)
    ) return;
    this.close(false);
  };

  #choose(depth: number, index: number): void {
    const item = this.#levels[depth]?.items[index];
    if (!item) return;
    if (item.kind === "submenu") {
      this.#openSubmenu(depth, index, true);
    } else if (item.kind === "action" && !item.disabled) {
      // Closed first, so what the item does next (a field to type in, a new
      // tab) is not undone by the focus going back.
      this.close();
      item.run();
    }
  }

  #openSubmenu(depth: number, index: number, focusFirst: boolean): void {
    const item = this.#levels[depth].items[index];
    if (item.kind !== "submenu") return;
    this.#levels[depth].active = index;
    const open = this.#levels[depth + 1];
    if (open?.items === item.items) {
      if (focusFirst) this.#focus(depth + 1);
      return;
    }
    const checked = item.items.findIndex((each) =>
      each.kind === "action" && each.checked && !each.disabled
    );
    this.#levels = [
      ...this.#levels.slice(0, depth + 1),
      {
        items: item.items,
        label: item.label,
        active: focusFirst
          ? (checked >= 0 ? checked : item.items.findIndex(choosable))
          : -1,
        at: null,
      },
    ];
    this.requestUpdate();
  }

  /** Moves the focus within a level by `step`, wrapping, skipping the rest. */
  #step(depth: number, step: number, from?: number): void {
    const level = this.#levels[depth];
    const count = level.items.length;
    let index = from ?? level.active;
    for (let tries = 0; tries < count; tries++) {
      index = ((index + step) % count + count) % count;
      if (choosable(level.items[index])) {
        level.active = index;
        // Moving off a submenu's item closes what it opened.
        this.#levels = this.#levels.slice(0, depth + 1);
        this.requestUpdate();
        return;
      }
    }
  }

  #keydown(event: KeyboardEvent, depth: number): void {
    const level = this.#levels[depth];
    const item = level.items[level.active];
    let handled = true;
    switch (event.key) {
      case "ArrowDown":
        this.#step(depth, 1);
        break;
      case "ArrowUp":
        this.#step(depth, -1);
        break;
      case "Home":
        this.#step(depth, 1, -1);
        break;
      case "End":
        this.#step(depth, -1, level.items.length);
        break;
      case "ArrowRight":
        if (item?.kind === "submenu") {
          this.#openSubmenu(depth, level.active, true);
        }
        break;
      case "ArrowLeft":
        if (depth > 0) this.#back(depth);
        break;
      case "Escape":
        if (depth > 0) this.#back(depth);
        else this.close();
        break;
      case "Enter":
      case " ":
        this.#choose(depth, level.active);
        break;
      case "Tab":
        this.close();
        handled = false;
        break;
      default:
        handled = false;
    }
    if (handled) {
      event.preventDefault();
      // The page's own Escape closes panels; this one was for the menu.
      event.stopPropagation();
    }
  }

  /** Closes a submenu, with the focus back on the item that opened it. */
  #back(depth: number): void {
    this.#levels = this.#levels.slice(0, depth);
    this.requestUpdate();
    this.updateComplete.then(() => this.#focus(depth - 1));
  }

  #focus(depth: number): void {
    const level = this.#levels[depth];
    if (!level) return;
    if (level.active < 0) level.active = level.items.findIndex(choosable);
    this.querySelector<HTMLElement>(
      `[data-depth="${depth}"] [data-index="${level.active}"]`,
    )?.focus({ preventScroll: true });
  }

  #item(item: MenuItem, depth: number, index: number): TemplateResult {
    const level = this.#levels[depth];
    if (item.kind === "separator") {
      return html`<div class="menu-separator" role="separator"></div>`;
    }
    if (item.kind === "heading") {
      return html`<div class="menu-heading" role="presentation">${item.label}</div>`;
    }
    const submenu = item.kind === "submenu";
    const expanded = submenu && this.#levels[depth + 1]?.items === item.items;
    const radio = item.kind === "action" && item.checked !== undefined;
    return html`
      <button
        type="button"
        class="menu-item ${level.active === index ? "active" : ""} ${item.muted
          ? "muted"
          : ""}"
        role="${radio ? "menuitemradio" : "menuitem"}"
        tabindex="-1"
        data-index="${index}"
        title="${item.kind === "action" ? item.title ?? "" : ""}"
        aria-checked="${radio ? String(item.checked) : nothing}"
        aria-haspopup="${submenu ? "menu" : nothing}"
        aria-expanded="${submenu ? String(expanded) : nothing}"
        aria-disabled="${item.kind === "action" && item.disabled
          ? "true"
          : nothing}"
        @click="${() => this.#choose(depth, index)}"
        @pointerenter="${(event: PointerEvent) => {
          if (event.pointerType !== "mouse") return;
          if (!choosable(item)) return;
          level.active = index;
          if (submenu) this.#openSubmenu(depth, index, false);
          else this.#levels = this.#levels.slice(0, depth + 1);
          this.requestUpdate();
        }}"
      >
        <span class="menu-check" aria-hidden="true">${radio && item.checked
          ? icon("check")
          : ""}</span>
        <span class="menu-label ${item.kind === "action"
          ? item.tone ?? ""
          : ""}">${item.label}</span>
        ${item.shortcut
          ? keycap(item.shortcut, { class: "menu-key" })
          : nothing}
        ${submenu
          ? html`<span class="menu-arrow" aria-hidden="true">›</span>`
          : nothing}
      </button>
    `;
  }

  protected override render() {
    return html`${
      this.#levels.map((level, depth) =>
        html`
          <div
            class="context-menu"
            role="menu"
            aria-label="${level.label}"
            data-depth="${depth}"
            style="left:${level.at?.x ?? 0}px;top:${level.at?.y ??
              0}px;${level.at ? "" : "visibility:hidden"}"
            @keydown="${(event: KeyboardEvent) => this.#keydown(event, depth)}"
            @contextmenu="${(event: Event) => event.preventDefault()}"
            @keyup="${(event: KeyboardEvent) => {
              // A space chose on its way down; its way up is not another click.
              if (event.key === " ") event.preventDefault();
            }}"
          >
            ${level.items.map((item, index) => this.#item(item, depth, index))}
          </div>
        `
      )
    }`;
  }

  protected override updated(): void {
    const window = { width: innerWidth, height: innerHeight };
    let placed = false;
    this.#levels.forEach((level, depth) => {
      const panel = this.querySelector<HTMLElement>(`[data-depth="${depth}"]`);
      if (!panel || level.at) return;
      const size = { width: panel.offsetWidth, height: panel.offsetHeight };
      if (depth === 0) {
        const origin = this.#origin;
        level.at = origin instanceof DOMRect
          ? placeUnder(origin, size, window)
          : placeMenu(origin, size, window);
      } else {
        const parent = this.#levels[depth - 1];
        const item = this.querySelector<HTMLElement>(
          `[data-depth="${depth - 1}"] [data-index="${parent.active}"]`,
        );
        const box = item?.getBoundingClientRect() ??
          new DOMRect(0, 0, 0, 0);
        level.at = placeSubmenu(box, size, window);
      }
      panel.style.left = `${level.at.x}px`;
      panel.style.top = `${level.at.y}px`;
      panel.style.visibility = "";
      placed = true;
    });
    // The focus follows the active item of the deepest level that has one.
    const deepest = this.#levels.findLastIndex((level) => level.active >= 0);
    if (deepest >= 0) this.#focus(deepest);
    if (placed) this.requestUpdate();
  }
}

customElements.define("helm-context-menu", ContextMenu);

/**
 * A press held on a row, for touch screens, which have no right click. It
 * opens the menu after `ms`, unless the finger moves first, and the click
 * that ends such a press is swallowed so the row does not also open.
 */
export class LongPress {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #start: Point | null = null;
  #fired = false;
  #onPress: (at: Point, target: HTMLElement) => void;
  #ms: number;

  constructor(onPress: (at: Point, target: HTMLElement) => void, ms = 500) {
    this.#onPress = onPress;
    this.#ms = ms;
  }

  down = (event: PointerEvent): void => {
    this.#fired = false;
    this.#start = null;
    this.#cancel();
    if (event.pointerType === "mouse") return;
    const target = event.currentTarget as HTMLElement;
    const at = { x: event.clientX, y: event.clientY };
    this.#start = at;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#fired = true;
      this.#onPress(at, target);
    }, this.#ms);
  };

  move = (event: PointerEvent): void => {
    if (!this.#start || this.#timer === undefined) return;
    const dx = event.clientX - this.#start.x;
    const dy = event.clientY - this.#start.y;
    if (dx * dx + dy * dy > 100) this.#cancel();
  };

  up = (): void => this.#cancel();

  /**
   * The browser opened a context menu itself (Android does on a long
   * press): this press has done its work, and its click is not a tap.
   */
  claim(): void {
    if (this.#start) this.#fired = true;
    this.#cancel();
  }

  /** Swallows the click that ends a long press. True when it did. */
  swallow(event: Event): boolean {
    if (!this.#fired) return false;
    this.#fired = false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  #cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
