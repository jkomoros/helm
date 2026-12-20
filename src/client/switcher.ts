/**
 * The quick switcher: ⌘K (Ctrl-K off a Mac), or the search button, opens a
 * box over the page. Typing narrows a live list of sessions; once typing
 * pauses, archived sessions join it, below the live ones. ↑ ↓ move, ↵ opens,
 * Esc or a press outside closes. What it lists comes from `switch-rank.ts`.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import type { SessionRecord } from "../host/types.ts";
import {
  ARCHIVED_PAUSE_MS,
  moveSelection,
  rankSessions,
  type SwitchHit,
} from "./switch-rank.ts";

function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** Whether a session has a turn running that can be interrupted. */
function working(session: SessionRecord): boolean {
  return session.status === "working" || session.status === "waiting";
}

export class Switcher extends LitElement {
  #sessions: readonly SessionRecord[] = [];
  #open = false;
  #query = "";
  #selected = 0;
  /** Typing has paused: archived sessions are listed too. */
  #settled = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #opener: HTMLElement | null = null;
  /** Called with the chosen session's id. */
  onChoose: ((id: string) => void) | null = null;
  /** Called with a working session's id to interrupt it with a message. */
  onInterrupt: ((id: string) => void) | null = null;
  /** Opens the Running panel, offered above the sessions. */
  onRunning: (() => void) | null = null;
  /** A session's spark if it is spare-quota work (spare-mark.ts). */
  markOf: (id: string) => TemplateResult | typeof nothing = () => nothing;

  protected override createRenderRoot() {
    return this;
  }

  /** Every session on the page; the list follows as they change. */
  set sessions(sessions: readonly SessionRecord[]) {
    this.#sessions = sessions;
    if (this.#open) this.requestUpdate();
  }

  get isOpen(): boolean {
    return this.#open;
  }

  open(): void {
    if (this.#open) {
      this.#input()?.select();
      return;
    }
    this.#opener = document.activeElement as HTMLElement | null;
    this.#open = true;
    this.#query = "";
    this.#selected = 0;
    this.#unsettle();
    this.requestUpdate();
    this.updateComplete.then(() => this.#input()?.focus());
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    clearTimeout(this.#timer);
    this.requestUpdate();
    const opener = this.#opener;
    this.#opener = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }

  toggle(): void {
    if (this.#open) this.close();
    else this.open();
  }

  #input(): HTMLInputElement | null {
    return this.querySelector<HTMLInputElement>(".switcher input");
  }

  /** Typing again hides the archived until it pauses once more. */
  #unsettle(): void {
    this.#settled = false;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#settled = true;
      this.requestUpdate();
    }, ARCHIVED_PAUSE_MS);
  }

  #hits(): SwitchHit<SessionRecord>[] {
    return rankSessions(this.#sessions, this.#query, this.#settled);
  }

  #choose(id: string): void {
    // Not back to the opener: the session opened is where focus goes.
    this.#opener = null;
    this.close();
    this.onChoose?.(id);
  }

  #interrupt(id: string): void {
    this.#opener = null;
    this.close();
    this.onInterrupt?.(id);
  }

  /** Whether what is typed asks for the Running panel: "run", "stop", "cpu". */
  #wantsRunning(): boolean {
    const typed = this.#query.trim().toLowerCase();
    return this.onRunning !== null && typed.length >= 2 &&
      ["running", "stop", "cpu"].some((word) => word.startsWith(typed));
  }

  #key(event: KeyboardEvent, hits: SwitchHit<SessionRecord>[]): void {
    if (event.isComposing) return;
    // Asked for, the Running panel heads the list, and ↵ opens it.
    if (this.#wantsRunning() && event.key === "Enter" && this.#selected === 0) {
      event.preventDefault();
      event.stopPropagation();
      this.#opener = null;
      this.close();
      this.onRunning?.();
      return;
    }
    const offset = this.#wantsRunning() ? 1 : 0;
    const total = hits.length + offset;
    const by = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")
      ? 1
      : event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")
      ? -1
      : 0;
    if (by !== 0) {
      this.#selected = moveSelection(this.#selected, by, total);
      this.requestUpdate();
      this.updateComplete.then(() =>
        this.querySelector(".switcher li.selected")?.scrollIntoView({
          block: "nearest",
        })
      );
    } else if (event.key === "Enter") {
      const hit = hits[this.#selected - offset];
      // ⇧↵ on one at work: stop it and say something, without opening it.
      if (hit && event.shiftKey && working(hit.session)) {
        this.#interrupt(hit.session.id);
      } else if (hit) this.#choose(hit.session.id);
    } else if (event.key === "Escape") {
      this.close();
    } else if (event.key === "Tab") {
      // The box is the only place focus goes while it is open.
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  protected override render() {
    if (!this.#open) return nothing;
    const hits = this.#hits();
    const running = this.#wantsRunning();
    const offset = running ? 1 : 0;
    if (this.#selected >= hits.length + offset) {
      this.#selected = Math.max(0, hits.length + offset - 1);
    }
    const typed = this.#query.trim() !== "";
    return html`
      <div
        class="overlay switcher-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) this.close();
        }}"
      >
        <section class="switcher" role="dialog" aria-label="Find a session">
          <input
            type="search"
            placeholder="Find a session…"
            aria-label="Find a session"
            role="combobox"
            aria-expanded="true"
            aria-controls="switcher-list"
            aria-activedescendant="${running && this.#selected === 0
              ? "switch-running"
              : hits[this.#selected - offset]
              ? `switch-${hits[this.#selected - offset].session.id}`
              : ""}"
            autocomplete="off"
            spellcheck="false"
            .value="${this.#query}"
            @input="${(event: Event) => {
              this.#query = (event.target as HTMLInputElement).value;
              this.#selected = 0;
              this.#unsettle();
              this.requestUpdate();
            }}"
            @keydown="${(event: KeyboardEvent) => this.#key(event, hits)}"
          />
          <ul id="switcher-list" role="listbox">
            ${running
              ? html`
                <li
                  id="switch-running"
                  role="option"
                  aria-selected="${this.#selected === 0}"
                  class="${this.#selected === 0 ? "selected" : ""}"
                  @mousemove="${() => {
                    if (this.#selected === 0) return;
                    this.#selected = 0;
                    this.requestUpdate();
                  }}"
                  @click="${() => {
                    this.#opener = null;
                    this.close();
                    this.onRunning?.();
                  }}"
                >
                  <span class="switcher-title">Running</span>
                  <span class="switcher-meta">See and stop what is running</span>
                </li>
              `
              : nothing}
            ${hits.map((hit, place) => {
              const at = place + offset;
              const { session } = hit;
              const where = [
                baseName(session.repoRoot),
                ...(session.cwd !== session.repoRoot
                  ? [baseName(session.cwd)]
                  : []),
              ].filter(Boolean).join(" · ");
              const first = hit.archived && !hits[place - 1]?.archived;
              return html`
                ${first
                  ? html`<li class="switcher-divider" role="presentation">
                    Archived
                  </li>`
                  : nothing}
                <li
                  id="switch-${session.id}"
                  role="option"
                  aria-selected="${at === this.#selected}"
                  class="${at === this.#selected ? "selected" : ""} ${hit
                      .archived
                    ? "archived"
                    : ""}"
                  @mousemove="${() => {
                    if (this.#selected === at) return;
                    this.#selected = at;
                    this.requestUpdate();
                  }}"
                  @click="${() => this.#choose(session.id)}"
                >
                  <span class="switcher-title">${this.markOf(
                    session.id,
                  )}${session.title}</span>
                  <span class="switcher-meta">${where}${session.status ===
                      "working"
                    ? " · working"
                    : ""}</span>
                  ${working(session) && !hit.archived
                    ? html`
                      <button
                        type="button"
                        class="small switcher-interrupt"
                        title="Stop its turn now, then give it your message (⇧↵)"
                        @click="${(event: Event) => {
                          event.stopPropagation();
                          this.#interrupt(session.id);
                        }}"
                      >Interrupt…</button>
                    `
                    : nothing}
                </li>
              `;
            })}
            ${hits.length === 0 && !running
              ? html`<li class="switcher-empty" role="presentation">
                ${
                !this.#settled
                  ? "…"
                  : typed
                  ? "No session matches."
                  : "No sessions."
              }
              </li>`
              : nothing}
          </ul>
          <p class="switcher-hint">
            ↑ ↓ to move · ↵ to open · ⇧↵ to interrupt one at work · Esc to
            close
          </p>
        </section>
      </div>
    `;
  }
}

customElements.define("helm-switcher", Switcher);
