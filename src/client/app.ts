/**
 * The page: a sidebar of sessions and the open session beside it. All state
 * arrives over the WebSocket; this element holds the page's copy of it.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type {
  HeldAct,
  HostDescription,
  ModelDescription,
  ProfileLimit,
  Receipt,
  SessionRecord,
} from "../host/types.ts";
import type { ServerMessage } from "../web/protocol.ts";
import { Connection, type NewCommand } from "./connection.ts";
import { renderMarkdown } from "./markdown.ts";
import { MAIN_SCOPE, Transcript } from "./model.ts";
import type { TranscriptView } from "./transcript-view.ts";
import "./transcript-view.ts";

const STATUS_LABEL: Record<SessionRecord["status"], string> = {
  working: "Working",
  waiting: "Waiting on you",
  idle: "Idle",
  error: "Error",
};

const WINDOW_LABEL: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "Weekly",
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
};

const DRAFTS_STORE = "helm.drafts";

/** The last two segments of a path, which is what tells two apart. */
function shortPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path;
}

function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function resetLabel(resetsAt: number | null): string {
  if (!resetsAt) return "";
  const date = new Date(resetsAt * 1000);
  const hours = (date.getTime() - Date.now()) / 3_600_000;
  if (hours <= 0) return "";
  return hours < 20
    ? `resets ${
      date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    }`
    : `resets ${
      date.toLocaleDateString([], { weekday: "short", hour: "numeric" })
    }`;
}

const coarsePointer = matchMedia("(pointer: coarse)").matches;

export class HelmApp extends LitElement {
  #connection: Connection;
  #connected = false;
  #loaded = false;
  #user = "";
  #description: HostDescription | null = null;
  #sessions = new Map<string, SessionRecord>();
  #held = new Map<string, HeldAct[]>();
  #limits: ProfileLimit[] = [];
  #currentId: string | null = null;
  #transcript: Transcript | null = null;
  #loadingOlder = false;
  #subagent: { id: string; title: string } | null = null;
  #showNew = false;
  /** The profile chosen in the new-session form, whose models it offers. */
  #newProfile: string | null = null;
  #showArchived = false;
  #renaming = false;
  #focusComposer = false;
  #busy = new Set<string>();
  #showFeedback = false;
  /** Kept when the panel closes, so a stray Escape loses nothing. */
  #feedbackText = "";
  /** The orchestrator session, just after feedback was sent to it. */
  #sentTo: string | null = null;
  #sentTimer: ReturnType<typeof setTimeout> | undefined;
  #error: string | null = null;
  #errorTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super();
    this.#connection = new Connection(
      (message) => this.#onMessage(message),
      (connected) => {
        this.#connected = connected;
        this.requestUpdate();
      },
    );
    addEventListener("hashchange", () => this.#route());
    this.addEventListener("need-older", () => this.#loadOlder());
    this.addEventListener("open-subagent", (event) => {
      this.#subagent = (event as CustomEvent).detail;
      this.requestUpdate();
    });
    addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (this.#showFeedback) this.#showFeedback = false;
      else if (this.#subagent) this.#subagent = null;
      else if (this.#showNew && this.#sessions.size > 0) this.#showNew = false;
      else return;
      this.requestUpdate();
    });
  }

  protected override createRenderRoot() {
    return this;
  }

  // State from the server

  #onMessage(message: ServerMessage): void {
    switch (message.type) {
      case "hello": {
        // A server on different code than this page: load the new page.
        const mine = document.querySelector<HTMLMetaElement>(
          'meta[name="helm-version"]',
        )?.content;
        if (mine && mine !== message.version.replace(/[^\w.:+-]/g, "")) {
          this.#saveDrafts();
          location.reload();
          return;
        }
        const first = !this.#loaded;
        this.#loaded = true;
        this.#user = message.user;
        this.#description = message.description;
        this.#sessions = new Map(message.sessions.map((s) => [s.id, s]));
        this.#held = new Map();
        for (const act of message.held) {
          this.#held.set(act.sessionId, [
            ...(this.#held.get(act.sessionId) ?? []),
            act,
          ]);
        }
        this.#limits = message.limits;
        this.#route(true);
        if (first) this.#restoreDrafts();
        break;
      }
      case "session":
        this.#sessions.set(message.session.id, message.session);
        break;
      case "held":
        this.#held.set(message.sessionId, message.held);
        break;
      case "limits":
        this.#limits = message.limits;
        break;
      case "models":
        if (this.#description) {
          this.#description.models[message.profile] = message.models;
        }
        break;
      case "event":
        if (message.event.sessionId !== this.#currentId) return;
        if (!this.#transcript?.add([message.event], true)) this.#follow();
        this.#views().forEach((view) => view.refresh());
        return;
      case "events": {
        if (message.sessionId !== this.#currentId) return;
        if (message.reset || !this.#transcript) {
          this.#transcript = new Transcript();
          this.#transcript.hasMoreBefore = message.hasMoreBefore ?? false;
          this.#transcript.add(message.events);
          this.updateComplete.then(() => {
            this.#views().forEach((view, index) =>
              view.show(
                this.#transcript,
                index === 0 ? MAIN_SCOPE : this.#subagent?.id ?? MAIN_SCOPE,
              )
            );
          });
        } else {
          this.#transcript.add(message.events);
          this.#views().forEach((view) => view.refresh());
        }
        break;
      }
      case "older": {
        this.#loadingOlder = false;
        if (message.sessionId !== this.#currentId || !this.#transcript) return;
        this.#transcript.hasMoreBefore = message.hasMoreBefore;
        this.#transcript.add(message.events);
        this.#views()[0]?.olderArrived();
        return;
      }
      case "receipt":
        return;
      case "error":
        this.#fail(message.message);
        return;
    }
    this.#title();
    this.requestUpdate();
  }

  #views(): TranscriptView[] {
    return [...this.querySelectorAll<TranscriptView>("helm-transcript")];
  }

  #title(): void {
    let held = 0;
    for (const acts of this.#held.values()) held += acts.length;
    document.title = held > 0 ? `(${held}) helm` : "helm";
  }

  /** Asks the server for the open session from where this page stands. */
  #follow(): void {
    if (!this.#currentId) return;
    this.#connection.send({
      type: "open",
      sessionId: this.#currentId,
      afterSeq: this.#transcript ? this.#transcript.lastSeq : undefined,
    });
  }

  #route(reconnected = false): void {
    const match = location.hash.match(/^#\/s\/([\w-]+)$/);
    const id = match && this.#sessions.has(match[1]) ? match[1] : null;
    if (id !== this.#currentId) {
      this.#currentId = id;
      this.#transcript = null;
      this.#subagent = null;
      this.#renaming = false;
      if (id) {
        this.#showNew = false;
        this.#focusComposer = true;
        this.#follow();
      } else {
        this.#connection.send({ type: "close" });
      }
    } else if (reconnected) {
      this.#follow();
    }
    if (!id && this.#loaded && this.#sessions.size === 0) this.#showNew = true;
    this.requestUpdate();
  }

  #loadOlder(): void {
    const transcript = this.#transcript;
    if (!transcript || !this.#currentId || this.#loadingOlder) return;
    if (!transcript.hasMoreBefore || transcript.firstSeq === 0) return;
    this.#loadingOlder = true;
    this.#connection.send({
      type: "older",
      sessionId: this.#currentId,
      beforeSeq: transcript.firstSeq,
    });
  }

  // Commands

  #fail(message: string): void {
    this.#error = message;
    clearTimeout(this.#errorTimer);
    this.#errorTimer = setTimeout(() => {
      this.#error = null;
      this.requestUpdate();
    }, 8000);
    this.requestUpdate();
  }

  async #command(
    command: NewCommand,
    busyKey?: string,
    quietCode?: string,
  ): Promise<Receipt> {
    if (busyKey) {
      this.#busy.add(busyKey);
      this.requestUpdate();
    }
    const receipt = await this.#connection.command(command);
    if (busyKey) this.#busy.delete(busyKey);
    if (receipt.status !== "succeeded" && receipt.error?.code !== quietCode) {
      this.#fail(receipt.error?.message ?? "helm could not do that.");
    }
    this.requestUpdate();
    return receipt;
  }

  async #start(event: Event): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const command: NewCommand = {
      kind: "start",
      cwd: String(data.get("cwd") ?? ""),
      prompt: String(data.get("prompt") ?? ""),
      profile: String(data.get("profile") ?? "") || undefined,
      mode: String(data.get("mode") ?? "") || undefined,
      model: String(data.get("model") ?? "") || undefined,
      sandbox: data.get("sandbox") === "on",
    };
    let receipt = await this.#command(command, "start", "untrusted-directory");
    if (receipt.error?.code === "untrusted-directory") {
      // The question Claude Code asks in a terminal before it first works
      // in a directory.
      const trusted = confirm(
        `${receipt.error.message}\n\nClaude Code will load that ` +
          "directory's own instructions, settings, hooks and MCP servers. " +
          "They can run commands on this Mac without asking. Start only " +
          "in a directory you trust.",
      );
      if (!trusted) return;
      receipt = await this.#command(
        { ...command, trustDirectory: true },
        "start",
      );
    }
    // A session that failed to start still exists, with the error in it.
    if (receipt.sessionId && this.#sessions.has(receipt.sessionId)) {
      form.reset();
      this.#newProfile = null;
      this.#showNew = false;
      location.hash = `#/s/${receipt.sessionId}`;
    }
  }

  async #send(): Promise<void> {
    const box = this.querySelector<HTMLTextAreaElement>(".composer textarea");
    const text = box?.value ?? "";
    if (!box || !text.trim() || !this.#currentId) return;
    box.value = "";
    this.#autosize(box);
    this.#views()[0]?.scrollToEnd();
    const receipt = await this.#command({
      kind: "prompt",
      sessionId: this.#currentId,
      text,
    });
    // Nothing typed is lost to a failed send.
    if (receipt.status !== "succeeded" && !box.value) {
      box.value = text;
      this.#autosize(box);
    }
  }

  /**
   * helm reloads its pages whenever it deploys, which is no moment the person
   * typing chose. What they had typed goes across.
   */
  #saveDrafts(): void {
    const value = (selector: string) =>
      this.querySelector<HTMLTextAreaElement | HTMLInputElement>(selector)
        ?.value ?? "";
    try {
      sessionStorage.setItem(
        DRAFTS_STORE,
        JSON.stringify({
          message: value(".composer textarea"),
          showNew: this.#showNew,
          cwd: value(".new-session [name=cwd]"),
          prompt: value(".new-session [name=prompt]"),
          showFeedback: this.#showFeedback,
          feedback: this.#feedbackText,
        }),
      );
    } catch {
      // Storage is unavailable; the reload matters more.
    }
  }

  #restoreDrafts(): void {
    let drafts: Record<string, unknown>;
    try {
      const saved = sessionStorage.getItem(DRAFTS_STORE);
      if (!saved) return;
      sessionStorage.removeItem(DRAFTS_STORE);
      drafts = JSON.parse(saved);
    } catch {
      return;
    }
    if (drafts.showNew === true && !this.#currentId) this.#showNew = true;
    this.#showFeedback = drafts.showFeedback === true;
    this.#feedbackText = String(drafts.feedback ?? "");
    this.requestUpdate();
    this.updateComplete.then(() => {
      const fill = (selector: string, text: unknown) => {
        const box = this.querySelector<HTMLTextAreaElement>(selector);
        if (!box || typeof text !== "string" || !text) return;
        box.value = text;
        if (box.matches(".composer textarea")) this.#autosize(box);
      };
      fill(".composer textarea", drafts.message);
      fill(".new-session [name=cwd]", drafts.cwd);
      fill(".new-session [name=prompt]", drafts.prompt);
    });
  }

  // Feedback

  #openFeedback(): void {
    this.#showFeedback = true;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLTextAreaElement>(".feedback textarea")?.focus()
    );
  }

  /** What the page is showing, for whoever reads the feedback. */
  #pageDescription(): string {
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    const showing = session
      ? `session ${session.id}`
      : this.#showNew
      ? "the new session form"
      : "the session list";
    return `${showing}, ${innerWidth}×${innerHeight}${
      coarsePointer ? " touch" : ""
    }`;
  }

  async #sendFeedback(): Promise<void> {
    const text = this.#feedbackText;
    if (!text.trim() || this.#busy.has("feedback")) return;
    const receipt = await this.#command({
      kind: "feedback",
      text,
      page: this.#pageDescription(),
    }, "feedback");
    // On a failure the panel stays open with the text in it.
    if (receipt.status !== "succeeded") return;
    this.#feedbackText = "";
    this.#showFeedback = false;
    this.#sentTo = receipt.sessionId;
    clearTimeout(this.#sentTimer);
    this.#sentTimer = setTimeout(() => {
      this.#sentTo = null;
      this.requestUpdate();
    }, 6000);
    this.requestUpdate();
  }

  #feedbackPanel(): TemplateResult {
    const close = () => {
      this.#showFeedback = false;
      this.requestUpdate();
    };
    const busy = this.#busy.has("feedback");
    return html`
      <div class="overlay feedback-overlay" @click="${(event: Event) => {
        if (event.target === event.currentTarget) close();
      }}">
        <form
          class="feedback"
          role="dialog"
          aria-label="Feedback on helm"
          @submit="${(event: Event) => {
            event.preventDefault();
            this.#sendFeedback();
          }}"
        >
          <h1>Feedback on helm</h1>
          <p>
            Goes to the orchestrator, a session that changes helm and
            redeploys it.
          </p>
          <textarea
            rows="4"
            placeholder="What should be different?"
            ?disabled="${busy}"
            .value="${this.#feedbackText}"
            @input="${(event: Event) => {
              this.#feedbackText =
                (event.currentTarget as HTMLTextAreaElement).value;
            }}"
            @keydown="${(event: KeyboardEvent) => {
              if (
                event.key === "Enter" && !event.shiftKey &&
                !event.isComposing && !coarsePointer
              ) {
                event.preventDefault();
                this.#sendFeedback();
              }
            }}"
          ></textarea>
          <div class="feedback-actions">
            <button type="button" @click="${close}">Cancel</button>
            <button class="primary" ?disabled="${busy}">
              ${busy ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  #autosize(box: HTMLTextAreaElement): void {
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 240)}px`;
  }

  #composerKey(event: KeyboardEvent): void {
    // On a phone Return is a new line and the button sends; with a keyboard
    // Return sends and Shift-Return is a new line. Cmd- or Ctrl-Return
    // always sends.
    if (event.key !== "Enter" || event.isComposing) return;
    if (
      event.metaKey || event.ctrlKey || (!event.shiftKey && !coarsePointer)
    ) {
      event.preventDefault();
      this.#send();
    }
  }

  #answer(act: HeldAct, decision: "allow" | "deny", card: Element): void {
    const note = card.querySelector<HTMLInputElement>(".held-note")?.value;
    let answers: Record<string, string> | undefined;
    if (act.toolName === "AskUserQuestion" && decision === "allow") {
      answers = {};
      for (const group of card.querySelectorAll<HTMLElement>(".question")) {
        const other = group.querySelector<HTMLInputElement>(".other")?.value
          .trim();
        const picked = [
          ...group.querySelectorAll<HTMLInputElement>("input:checked"),
        ].map((input) => input.value);
        const answer = other ? [...picked, other] : picked;
        if (answer.length === 0) {
          this.#fail("Answer each question, or deny to skip them.");
          return;
        }
        answers[group.dataset.question ?? ""] = answer.join(", ");
      }
    }
    this.#command({
      kind: "answer-held-act",
      sessionId: act.sessionId,
      heldActId: act.id,
      // The digest of the act as this page displayed it.
      digest: act.digest,
      decision,
      note: note?.trim() || undefined,
      answers,
    }, act.id);
  }

  // Rendering

  #sidebar(): TemplateResult {
    const groups = new Map<string, SessionRecord[]>();
    const archived: SessionRecord[] = [];
    const orchestrators: SessionRecord[] = [];
    const sessions = [...this.#sessions.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
    for (const session of sessions) {
      if (session.archived) archived.push(session);
      else if (session.role === "orchestrator") orchestrators.push(session);
      else {
        groups.set(session.repoRoot, [
          ...(groups.get(session.repoRoot) ?? []),
          session,
        ]);
      }
    }
    const row = (session: SessionRecord) => {
      const held = this.#held.get(session.id)?.length ?? session.heldCount;
      const where = session.cwd === session.repoRoot
        ? ""
        : baseName(session.cwd);
      return html`
        <a
          class="session-row ${session.id === this.#currentId ? "current" : ""}"
          href="#/s/${session.id}"
        >
          <span
            class="dot ${session.status}"
            title="${STATUS_LABEL[session.status]}"
          ></span>
          <span class="session-title">
            ${session.title}
            <span class="session-meta">
              ${STATUS_LABEL[session.status]}${where ? ` · ${where}` : ""}
            </span>
          </span>
          ${held > 0
            ? html`<span class="held-count" title="Held acts">${held}</span>`
            : nothing}
          <span class="badge">${session.provider}</span>
        </a>
      `;
    };
    return html`
      <nav class="sidebar">
        <header>
          <span class="brand">helm</span>
          <span
            class="link ${this.#connected ? "up" : "down"}"
            title="${this.#connected ? "Connected" : "Reconnecting"}"
          >${this.#connected ? "" : "reconnecting…"}</span>
          <button
            title="Say what should change about helm"
            @click="${this.#openFeedback}"
          >Feedback</button>
          <button
            class="primary"
            @click="${() => {
              this.#showNew = true;
              location.hash = "";
              this.requestUpdate();
            }}"
          >New session</button>
        </header>
        <div class="groups">
          ${orchestrators.length > 0
            ? html`<section class="pinned">${orchestrators.map(row)}</section>`
            : nothing}
          ${[...groups].map(([root, list]) =>
            html`
              <section>
                <h2 title="${root}">${baseName(root)}</h2>
                ${list.map(row)}
              </section>
            `
          )}
          ${archived.length > 0
            ? html`
              <section>
                <button
                  class="plain"
                  @click="${() => {
                    this.#showArchived = !this.#showArchived;
                    this.requestUpdate();
                  }}"
                >
                  ${this.#showArchived ? "Hide" : "Show"} archived
                  (${archived.length})
                </button>
                ${this.#showArchived ? archived.map(row) : nothing}
              </section>
            `
            : nothing}
        </div>
        <footer>${this.#limitsView()}</footer>
      </nav>
    `;
  }

  #limitsView(): TemplateResult | typeof nothing {
    if (this.#limits.length === 0) return nothing;
    const profiles = new Map<string, ProfileLimit[]>();
    for (const limit of this.#limits) {
      if (!(limit.window in WINDOW_LABEL)) continue;
      profiles.set(limit.profile, [
        ...(profiles.get(limit.profile) ?? []),
        limit,
      ]);
    }
    return html`
      ${[...profiles].map(([profile, limits]) =>
        html`
          <div class="limits">
            <div class="limits-profile">${profile}</div>
            ${limits.map((limit) => {
              const percent = limit.utilization === null
                ? null
                : Math.round(limit.utilization * 100);
              return html`
                <div
                  class="limit ${limit.status === "allowed" ? "" : "hot"}"
                  title="As of ${new Date(limit.updatedAt).toLocaleString()}"
                >
                  <span>${WINDOW_LABEL[limit.window]}</span>
                  <span class="meter"><span
                    style="width:${percent ?? 0}%"
                  ></span></span>
                  <span>${percent === null
                    ? limit.status
                    : `${percent}%`}</span>
                  <span class="reset">${resetLabel(limit.resetsAt)}</span>
                </div>
              `;
            })}
          </div>
        `
      )}
    `;
  }

  /**
   * The model a new session starts on, named outright so what is shown is
   * what runs. Until the profile's models are known, the provider chooses.
   */
  #newModelSelect(profile: string): TemplateResult {
    const models = this.#description?.models[profile] ?? [];
    const chosen = models.find((model) => model.default) ??
      models.find((model) => !model.secondary);
    const option = (model: ModelDescription) =>
      html`
        <option
          value="${model.id}"
          ?selected="${model === chosen}"
          title="${model.description}"
        >${model.label}${model.default ? " (default)" : ""}</option>
      `;
    const secondary = models.filter((model) => model.secondary);
    // Keyed, so another profile's list starts from its own default.
    return keyed(
      `${profile} ${models.map((model) => model.id).join(" ")}`,
      html`
        <select name="model">
          ${models.length === 0
            ? html`<option value="">Claude Code's default</option>`
            : nothing}
          ${models.filter((model) => !model.secondary).map(option)}
          ${secondary.length > 0
            ? html`<optgroup label="More models">${
              secondary.map(option)
            }</optgroup>`
            : nothing}
        </select>
      `,
    ) as TemplateResult;
  }

  #newSession(): TemplateResult {
    const description = this.#description;
    if (!description) return html`<main class="pane"></main>`;
    const profile = this.#newProfile ?? description.defaultProfile;
    return html`
      <main class="pane">
        <form class="new-session" @submit="${this.#start}">
          <div class="pane-head">
            <button
              type="button"
              class="plain back"
              @click="${() => {
                this.#showNew = false;
                this.requestUpdate();
              }}"
            >Sessions</button>
            <h1>New session</h1>
          </div>
          <label>
            Directory
            <input
              name="cwd"
              required
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="~/Code/project"
              list="recent-directories"
              .value="${description.recentDirectories[0] ?? ""}"
            >
            <datalist id="recent-directories">
              ${description.recentDirectories.map((dir) =>
                html`<option value="${dir}"></option>`
              )}
            </datalist>
          </label>
          <div class="row">
            <label>
              Profile
              <select
                name="profile"
                @change="${(event: Event) => {
                  this.#newProfile =
                    (event.currentTarget as HTMLSelectElement).value;
                  this.requestUpdate();
                }}"
              >
                ${description.profiles.map((each) =>
                  html`
                    <option
                      value="${each}"
                      ?selected="${each === profile}"
                    >${each}</option>
                  `
                )}
              </select>
            </label>
            <label>
              Model
              ${this.#newModelSelect(profile)}
            </label>
            <label>
              Permissions
              <select name="mode">
                ${description.modes.map((mode) =>
                  html`
                    <option
                      value="${mode.id}"
                      ?selected="${mode.id === description.defaultMode}"
                      title="${mode.description}"
                    >${mode.label}</option>
                  `
                )}
              </select>
            </label>
          </div>
          <label class="check">
            <input
              type="checkbox"
              name="sandbox"
              ?checked="${description.defaultSandbox}"
            >
            Sandbox commands (Claude Code's own sandbox)
          </label>
          <label>
            First prompt
            <textarea
              name="prompt"
              required
              rows="5"
              @keydown="${(event: KeyboardEvent) => {
                // Cmd- or Ctrl-Return starts the session.
                if (
                  event.key === "Enter" && !event.isComposing &&
                  (event.metaKey || event.ctrlKey)
                ) {
                  event.preventDefault();
                  (event.currentTarget as HTMLTextAreaElement).form
                    ?.requestSubmit();
                }
              }}"
            ></textarea>
          </label>
          <button class="primary" ?disabled="${this.#busy.has("start")}">
            ${this.#busy.has("start") ? "Starting…" : "Start"}
          </button>
        </form>
      </main>
    `;
  }

  #heldCard(act: HeldAct): TemplateResult {
    const busy = this.#busy.has(act.id);
    const answer = (decision: "allow" | "deny") => (event: Event) =>
      this.#answer(
        act,
        decision,
        (event.currentTarget as Element).closest(".held")!,
      );
    const questions = act.toolName === "AskUserQuestion" &&
        Array.isArray(act.input.questions)
      ? act.input.questions as {
        question: string;
        header?: string;
        multiSelect?: boolean;
        options?: { label: string; description?: string }[];
      }[]
      : null;
    const plan = act.toolName === "ExitPlanMode" &&
        typeof act.input.plan === "string"
      ? act.input.plan
      : null;
    return html`
      <div class="held">
        <div class="held-head">
          <strong>${questions
            ? "Claude is asking"
            : plan
            ? "Plan ready for approval"
            : `Permission needed: ${act.toolName}`}</strong>
          ${act.agentId ? html`<span class="badge">sub-agent</span>` : nothing}
        </div>
        ${questions
          ? questions.map((question, index) =>
            html`
              <fieldset class="question" data-question="${question.question}">
                <legend>${question.question}</legend>
                ${(question.options ?? []).map((option) =>
                  html`
                    <label class="check">
                      <input
                        type="${question.multiSelect ? "checkbox" : "radio"}"
                        name="q${act.id}-${index}"
                        value="${option.label}"
                      >
                      <span>${option.label}
                        <small>${option.description ?? ""}</small></span>
                    </label>
                  `
                )}
                <input class="other" placeholder="Something else…">
              </fieldset>
            `
          )
          : plan
          ? html`<div class="md held-plan">${
            unsafeHTML(renderMarkdown(plan))
          }</div>`
          : html`
            ${act.reason
              ? html`<div class="held-reason">${act.reason}</div>`
              : nothing}
            ${this.#heldInput(act)}
          `}
        <div class="held-actions">
          <input
            class="held-note"
            placeholder="Note to the agent (optional)"
            autocomplete="off"
          >
          <button ?disabled="${busy}" @click="${answer("deny")}">Deny</button>
          <button class="primary" ?disabled="${busy}" @click="${answer(
            "allow",
          )}">
            ${questions ? "Answer" : plan ? "Approve plan" : "Allow once"}
          </button>
        </div>
      </div>
    `;
  }

  /**
   * Everything an answer releases, in full: a human who allows an act has
   * to have been shown all of it, not a first line or the agent's own
   * description of it.
   */
  #heldInput(act: HeldAct): TemplateResult {
    const { command, ...rest } = act.input;
    const shell = act.toolName === "Bash" && typeof command === "string";
    const lines = shell ? command.split("\n").length : 0;
    return html`
      ${shell
        ? html`
          <div class="held-label">
            Command${lines > 1 ? ` (${lines} lines)` : ""}
          </div>
          <pre class="held-input">${command}</pre>
        `
        : nothing}
      ${!shell || Object.keys(rest).length > 0
        ? html`
          <div class="held-label">${shell ? "Other input" : "Input"}</div>
          <pre class="held-input">${JSON.stringify(
            shell ? rest : act.input,
            null,
            2,
          )}</pre>
        `
        : nothing}
    `;
  }

  #startRename(): void {
    this.#renaming = true;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLInputElement>(".rename")?.select()
    );
  }

  #modelSelect(session: SessionRecord): TemplateResult {
    const models = this.#description?.models[session.profile] ?? [];
    // The provider reports a full model id; a choice made here may be the
    // shorter name it lists that model under.
    const current = models.find((model) => model.id === session.model) ??
      models.find((model) => model.resolved === session.model);
    const option = (model: ModelDescription) =>
      html`
        <option
          value="${model.id}"
          .selected="${model === current}"
          title="${model.description}"
        >${model.label}</option>
      `;
    const secondary = models.filter((model) => model.secondary);
    return html`
      <select
        title="Model"
        aria-label="Model"
        ?disabled="${models.length === 0}"
        @change="${async (event: Event) => {
          const select = event.currentTarget as HTMLSelectElement;
          const receipt = await this.#command({
            kind: "set-model",
            sessionId: session.id,
            model: select.value,
          });
          // A refused change must not leave the refused model showing.
          if (receipt.status !== "succeeded" && select.isConnected) {
            select.value = current?.id ?? "";
          }
        }}"
      >
        ${current ? nothing : html`
          <option value="" .selected="${true}" disabled>
            ${session.model ?? "Model"}
          </option>
        `}
        ${models.filter((model) => !model.secondary).map(option)}
        ${secondary.length > 0
          ? html`<optgroup label="More models">${
            secondary.map(option)
          }</optgroup>`
          : nothing}
      </select>
    `;
  }

  #sessionView(session: SessionRecord): TemplateResult {
    const description = this.#description;
    const held = this.#held.get(session.id) ?? [];
    const active = session.status === "working" || session.status === "waiting";
    const command = (command: NewCommand) => () => this.#command(command);
    const rename = (event: Event) => {
      // Taking the field off the page blurs it too, after Escape gave up.
      if (!this.#renaming) return;
      const input = event.currentTarget as HTMLInputElement;
      this.#renaming = false;
      const title = input.value.trim();
      if (title && title !== session.title) {
        this.#command({ kind: "rename", sessionId: session.id, title });
      }
      this.requestUpdate();
    };
    return html`
      <main class="pane session">
        <div class="pane-head">
          <a class="plain back" href="#">Sessions</a>
          ${this.#renaming
            ? html`
              <input
                class="rename"
                aria-label="Session name"
                maxlength="200"
                .value="${session.title}"
                @blur="${rename}"
                @keydown="${(event: KeyboardEvent) => {
                  if (event.key === "Enter") {
                    (event.currentTarget as HTMLElement).blur();
                  }
                  if (event.key === "Escape") {
                    this.#renaming = false;
                    this.requestUpdate();
                  }
                }}"
              >
            `
            : html`
              <h1
                title="Rename"
                @click="${this.#startRename}"
              >${session.title}</h1>
              <button class="plain" @click="${this.#startRename}">
                Rename
              </button>
            `}
          <div class="session-facts">
            <span class="dot ${session.status}"></span>
            <span>${STATUS_LABEL[session.status]}</span>
            <span class="path" title="${session.cwd}">${shortPath(
              session.cwd,
            )}</span>
            <span title="Profile">${session.profile}</span>
            <span>${session.sandbox ? "sandboxed" : "no sandbox"}</span>
            ${this.#modelSelect(session)}
            <select
              title="Permission mode"
              @change="${(event: Event) =>
                this.#command({
                  kind: "set-mode",
                  sessionId: session.id,
                  mode: (event.currentTarget as HTMLSelectElement).value,
                })}"
            >
              ${(description?.modes ?? []).map((mode) =>
                html`
                  <option
                    value="${mode.id}"
                    .selected="${mode.id === session.mode}"
                    title="${mode.description}"
                  >${mode.label}</option>
                `
              )}
              ${description?.modes.some((mode) => mode.id === session.mode)
                ? nothing
                : html`<option selected disabled>${session.mode}</option>`}
            </select>
            <button
              class="plain"
              @click="${command({
                kind: "archive",
                sessionId: session.id,
                archived: !session.archived,
              })}"
            >${session.archived ? "Unarchive" : "Archive"}</button>
            ${session.role === "orchestrator" ? nothing : html`
              <button
                class="plain"
                title="Say what should change about helm"
                @click="${this.#openFeedback}"
              >Feedback</button>
            `}
          </div>
        </div>
        ${session.statusDetail
          ? html`
            <div class="banner ${session.status === "error" ? "error" : ""}">
              ${session.statusDetail}
            </div>
          `
          : nothing}
        <helm-transcript
          class="transcript"
          .working="${session.status === "working"}"
        ></helm-transcript>
        ${held.map((act) => this.#heldCard(act))}
        <div class="composer">
          <textarea
            rows="1"
            placeholder="${active
              ? "Message Claude while it works…"
              : "Message Claude…"}"
            @input="${(event: Event) =>
              this.#autosize(event.currentTarget as HTMLTextAreaElement)}"
            @keydown="${this.#composerKey}"
          ></textarea>
          ${active
            ? html`
              <button
                class="stop"
                title="Interrupt the turn"
                @click="${command({
                  kind: "interrupt",
                  sessionId: session.id,
                })}"
              >Stop</button>
            `
            : nothing}
          <button class="primary" @click="${this.#send}">Send</button>
        </div>
        ${this.#subagent ? this.#subagentView(this.#subagent) : nothing}
      </main>
    `;
  }

  #subagentView(subagent: { id: string; title: string }): TemplateResult {
    const close = () => {
      this.#subagent = null;
      this.requestUpdate();
    };
    return html`
      <div class="overlay" @click="${(event: Event) => {
        if (event.target === event.currentTarget) close();
      }}">
        <div class="overlay-panel">
          <div class="pane-head">
            <h1>${subagent.title || "Sub-agent"}</h1>
            <button class="plain" @click="${close}">Close</button>
          </div>
          <div class="banner">
            View only. A sub-agent answers to the session that started it, so
            there is nothing to send it from here.
          </div>
          <helm-transcript class="transcript"></helm-transcript>
        </div>
      </div>
    `;
  }

  protected override updated(): void {
    // Opening a session puts the cursor in its composer, except on a phone,
    // where focus would raise the keyboard over the transcript.
    if (this.#focusComposer) {
      const box = this.querySelector<HTMLTextAreaElement>(".composer textarea");
      if (box) {
        this.#focusComposer = false;
        if (!coarsePointer) box.focus();
      }
    }
    // The transcript elements are told what to show rather than bound, so
    // that streaming does not re-render the whole page.
    const [main, nested] = this.#views();
    if (main && main.transcript !== this.#transcript) {
      main.show(this.#transcript, MAIN_SCOPE);
    }
    if (
      nested && this.#subagent &&
      (nested.transcript !== this.#transcript ||
        nested.scope !== this.#subagent.id)
    ) {
      nested.show(this.#transcript, this.#subagent.id);
    }
  }

  protected override render() {
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    const showing = session ? "session" : this.#showNew ? "new" : "list";
    return html`
      <div class="app showing-${showing}">
        ${this.#sidebar()}
        ${session
          ? this.#sessionView(session)
          : this.#showNew
          ? this.#newSession()
          : html`
            <main class="pane empty">
              ${this.#connection.locked
                ? html`
                  <p>
                    This page does not hold helm's local key. On the Mac
                    that runs helm, open it with
                    <code>deno task open</code>.
                  </p>
                `
                : this.#loaded
                ? "Pick a session, or start a new one."
                : "Connecting…"}
            </main>
          `}
        ${this.#showFeedback ? this.#feedbackPanel() : nothing}
        ${this.#sentTo && !this.#error
          ? html`
            <div class="toast sent" role="status">
              Sent to the orchestrator.
              <a href="#/s/${this.#sentTo}">Open</a>
            </div>
          `
          : nothing}
        ${this.#error
          ? html`<div class="toast" role="alert">${this.#error}</div>`
          : nothing}
      </div>
    `;
  }
}

customElements.define("helm-app", HelmApp);
