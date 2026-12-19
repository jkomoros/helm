/**
 * The quick router: ⌘J (Ctrl-J off a Mac), ⌘N in the Mac app, or the arrow
 * in the sidebar header opens a box over the page. Type or paste what
 * happened (words, a link, a screenshot). As the words are typed, the
 * sessions they match on the page are listed under "Ask the router": ↑ ↓
 * pick one and ↵ sends it there at once, with no model call. Plain ↵ asks
 * helm's router (route.ts,
 * the same one as the new-session form's "Find its session") says which
 * session should hear it, or proposes a new one. ↵ again sends it there as
 * the user's message, or starts the new session; ↑ ↓ pick another answer.
 * Nothing is sent until the user presses. Esc or a press outside closes,
 * and what was typed and attached stays for next time.
 */

import { html, LitElement, nothing } from "lit";
import type { SessionRecord } from "../host/types.ts";
import { moveSelection } from "./switch-rank.ts";
import { awaitingMatches, awaitingRows } from "./awaiting.ts";
import {
  LOCAL_PAUSE_MS,
  localMatches,
  type RouteChoice,
  routeChoices,
  type Routed,
} from "./quick-route-model.ts";

/**
 * A row of the list: one of the router's answers, "ask the router", or the
 * reply to a message the user sent for a session, to the person the words
 * name (awaiting.ts).
 */
type Row =
  | RouteChoice
  | { kind: "ask" }
  | { kind: "reply"; sessionId: string; seq: number };

export { isRouteKey, type Routed } from "./quick-route-model.ts";
import type { Attachments } from "./attachments.ts";
import {
  attachButton,
  attachedList,
  type AttachTarget,
  dropped,
  dropTarget,
  pasted,
} from "./attach-view.ts";

/** The last part of a path. */
function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? "";
}

/** The text box's draft key, so a reload keeps what was typed. */
const TEXT_KEY = "helm.quick-route";

/** What the page does for the box: it holds the sessions and the server. */
export interface QuickRouteHost {
  /** Asks the router; null if it failed (the page has said why). */
  route(text: string, fileNames: string[]): Promise<Routed | null>;
  /** Sends the text and files to a session as the user's message. */
  send(sessionId: string, text: string): Promise<boolean>;
  /**
   * Sends the text as the reply to a message the user sent for a session,
   * and takes it off "Waiting on others".
   */
  passReply(sessionId: string, seq: number, text: string): Promise<boolean>;
  /**
   * Moves the text and files to the new-session form: started at once
   * (`go`), or left there to change.
   */
  startNew(
    text: string,
    proposed: Routed["proposed"],
    related: string[],
    go: boolean,
  ): Promise<void>;
  fail(why: string): void;
}

export class QuickRoute extends LitElement {
  #sessions: ReadonlyMap<string, SessionRecord> = new Map();
  #open = false;
  #text = "";
  /** The words the local matches follow, a pause behind the typing. */
  #query = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  #routed: Routed | null = null;
  #selected = 0;
  #busy = false;
  #opener: HTMLElement | null = null;
  host: QuickRouteHost | null = null;
  /** The files attached here; the page owns them, to move them on. */
  files: Attachments | null = null;

  constructor() {
    super();
    try {
      this.#text = sessionStorage.getItem(TEXT_KEY) ?? "";
      this.#query = this.#text;
    } catch {
      // Without storage, the words last as long as the page.
    }
  }

  protected override createRenderRoot() {
    return this;
  }

  set sessions(sessions: ReadonlyMap<string, SessionRecord>) {
    this.#sessions = sessions;
    if (this.#open) this.requestUpdate();
  }

  get isOpen(): boolean {
    return this.#open;
  }

  open(): void {
    if (this.#open) {
      this.#box()?.focus();
      return;
    }
    this.#opener = document.activeElement as HTMLElement | null;
    this.#open = true;
    this.requestUpdate();
    this.updateComplete.then(() => {
      const box = this.#box();
      box?.focus();
      box?.select();
    });
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    clearTimeout(this.#timer);
    this.#query = this.#text;
    this.requestUpdate();
    const opener = this.#opener;
    this.#opener = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }

  toggle(): void {
    if (this.#open) this.close();
    else this.open();
  }

  #box(): HTMLTextAreaElement | null {
    return this.querySelector<HTMLTextAreaElement>(".quick-route textarea");
  }

  #setText(text: string): void {
    this.#text = text;
    if (!text) this.#query = "";
    try {
      if (text) sessionStorage.setItem(TEXT_KEY, text);
      else sessionStorage.removeItem(TEXT_KEY);
    } catch {
      // As above.
    }
  }

  /** Sent or moved on: the box starts empty next time. */
  #done(): void {
    this.#setText("");
    this.#routed = null;
    this.#opener = null;
    this.close();
  }

  #target(): AttachTarget | null {
    const host = this.host;
    return this.files && host
      ? { into: this.files, fail: (why) => host.fail(why) }
      : null;
  }

  async #ask(): Promise<void> {
    const host = this.host;
    if (!host || this.#busy) return;
    await this.files?.ready();
    const text = this.#text.trim();
    const names = this.files?.files.map((file) => file.name) ?? [];
    if (!text && names.length === 0) return;
    this.#busy = true;
    this.#routed = null;
    this.requestUpdate();
    const routed = await host.route(text, names);
    this.#busy = false;
    this.#routed = routed && {
      ...routed,
      picks: routed.picks.filter((pick) => this.#sessions.has(pick.sessionId)),
    };
    this.#selected = 0;
    this.requestUpdate();
  }

  /** The rows ↑ ↓ move through: the router's answer, or the local matches. */
  #rows(): Row[] {
    if (this.#routed) return routeChoices(this.#routed);
    // A reply from someone a session waits on goes to it first: typing
    // "alice" finds the message sent to Alice.
    const replies = awaitingMatches(
      this.#query,
      awaitingRows(this.#sessions.values()),
    ).map((row): Row => ({
      kind: "reply",
      sessionId: row.session.id,
      seq: row.seq,
    }));
    const matches = localMatches(this.#query, this.#sessions.values());
    if (matches.length === 0 && replies.length === 0) return [];
    return [
      ...replies,
      { kind: "ask" },
      ...matches.map((session): Row => ({
        kind: "send",
        sessionId: session.id,
        reason: "",
      })),
    ];
  }

  async #run(choice: Row): Promise<void> {
    const host = this.host;
    if (!host || this.#busy) return;
    if (choice.kind === "ask") return void this.#ask();
    const text = this.#text.trim();
    if (choice.kind === "reply") {
      this.#busy = true;
      this.requestUpdate();
      const sent = await host.passReply(choice.sessionId, choice.seq, text);
      this.#busy = false;
      if (sent) this.#done();
      else this.requestUpdate();
      return;
    }
    if (choice.kind === "send") {
      this.#busy = true;
      this.requestUpdate();
      const sent = await host.send(choice.sessionId, text);
      this.#busy = false;
      if (sent) this.#done();
      else this.requestUpdate();
      return;
    }
    const routed = this.#routed;
    if (!routed) return;
    const related = choice.kind === "new"
      ? routed.picks.map((pick) => pick.sessionId)
      : [];
    const proposed = choice.kind === "new" ? null : routed.proposed;
    this.#done();
    await host.startNew(text, proposed, related, choice.kind === "start");
  }

  #key(event: KeyboardEvent, choices: Row[]): void {
    if (event.isComposing || event.keyCode === 229) return;
    const answered = choices.length > 0;
    if (
      answered && (event.key === "ArrowDown" || event.key === "ArrowUp") &&
      !event.shiftKey
    ) {
      this.#selected = moveSelection(
        this.#selected,
        event.key === "ArrowDown" ? 1 : -1,
        choices.length,
      );
      this.requestUpdate();
    } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      if (answered) void this.#run(choices[this.#selected]);
      else void this.#ask();
    } else if (event.key === "Escape") {
      this.close();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  #choiceView(choice: Row, at: number) {
    const selected = at === this.#selected;
    const select = () => {
      if (this.#selected === at) return;
      this.#selected = at;
      this.requestUpdate();
    };
    const row = (body: unknown, action: string) =>
      html`
        <li
          role="option"
          aria-selected="${selected}"
          class="${selected ? "selected" : ""}"
          @mousemove="${select}"
          @click="${() => void this.#run(choice)}"
        >
          <span class="quick-route-what">${body}</span>
          <span class="quick-route-do">${action}${selected
            ? html`
              <kbd class="key">↵</kbd>
            `
            : nothing}</span>
        </li>
      `;
    const proposed = this.#routed?.proposed;
    const local = this.#routed === null;
    switch (choice.kind) {
      case "ask":
        return row(
          html`Ask the router which session should hear it`,
          "Ask",
        );
      case "reply": {
        const session = this.#sessions.get(choice.sessionId);
        const sent = session?.awaitingReplies?.find((each) =>
          each.seq === choice.seq
        );
        if (!session || !sent) return nothing;
        return row(
          html`
            ${sent.to}'s reply to <strong>${session.title}</strong>
            <span class="quick-route-reason">— it waits on the message you
              sent ${sent.to} on ${sent.via}</span>
          `,
          "Pass on",
        );
      }
      case "send": {
        const session = this.#sessions.get(choice.sessionId);
        if (!session) return nothing;
        const where = local ? baseName(session.repoRoot) : "";
        return row(
          html`
            ${at === 0 ? "Send to" : local ? "" : "Or"} <strong>${session
              .title}</strong>
            <span class="muted">(${session.archived
              ? "archived"
              : session.status}${where ? ` · ${where}` : ""})</span>
            ${choice.reason
              ? html`<span class="quick-route-reason">— ${choice.reason}</span>`
              : nothing}
          `,
          "Send",
        );
      }
      case "new":
        return row(
          "A new session instead, told of these",
          "New session",
        );
      case "start":
        return row(
          html`
            No session owns this. Start ${proposed?.title
              ? html`<strong>${proposed.title}</strong>`
              : "a new one"}${proposed?.cwd
              ? html`
                in <code>${proposed.cwd}</code>
              `
              : nothing}
            ${proposed?.reason
              ? html`<span class="quick-route-reason">— ${proposed.reason}</span>`
              : nothing}
          `,
          "Start new",
        );
      case "edit":
        return row("Put it in the new-session form to change first", "Edit");
    }
  }

  protected override render() {
    if (!this.#open) return nothing;
    const target = this.#target();
    const routed = this.#routed;
    const choices = this.#rows();
    if (this.#selected >= choices.length) this.#selected = 0;
    const hint = this.#busy
      ? "Finding its session…"
      : routed
      ? "↑ ↓ to choose · ↵ to do it · Esc to close"
      : choices.length > 0
      ? "↑ ↓ to choose · ↵ to do it · ⇧↵ for a new line · Esc to close"
      : "↵ to find its session · ⇧↵ for a new line · Esc to close";
    return html`
      <div
        class="overlay quick-route-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) this.close();
        }}"
      >
        <section
          class="quick-route"
          role="dialog"
          aria-label="Route something that happened"
          @dragover="${dropTarget}"
          @drop="${(event: DragEvent) => target && dropped(event, target)}"
        >
          <div class="quick-route-box">
            <textarea
              rows="3"
              placeholder="Something happened? Paste or type it: a message, a link, a screenshot…"
              aria-label="What happened"
              .value="${this.#text}"
              @input="${(event: Event) => {
                this.#setText((event.target as HTMLTextAreaElement).value);
                // Changed words need asking again: ↵ finds afresh.
                this.#routed = null;
                this.#selected = 0;
                clearTimeout(this.#timer);
                this.#timer = setTimeout(() => {
                  this.#query = this.#text;
                  this.requestUpdate();
                }, LOCAL_PAUSE_MS);
                this.requestUpdate();
              }}"
              @paste="${(event: ClipboardEvent) =>
                target && pasted(event, target)}"
              @keydown="${(event: KeyboardEvent) => this.#key(event, choices)}"
            ></textarea>
            ${target ? attachButton(target) : nothing}
          </div>
          ${this.files ? attachedList(this.files) : nothing}
          ${choices.length > 0
            ? html`
              <ul class="quick-route-choices" role="listbox">
                ${choices.map((choice, at) => this.#choiceView(choice, at))}
              </ul>
              ${routed?.via === "words"
                ? html`<p class="quick-route-note">Matched by words only${
                  routed.why ? `: ${routed.why}` : ""
                }</p>`
                : nothing}
            `
            : nothing}
          <p class="quick-route-hint" role="status">${hint}</p>
        </section>
      </div>
    `;
  }
}

customElements.define("helm-quick-route", QuickRoute);
