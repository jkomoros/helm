/**
 * Quiet mode's banner (docs/quiet.md) as an element of its own, so its
 * countdown can tick each second without the whole page rendering again.
 * The element is the `.update` box itself; it hides when quiet does not hold.
 */

import { LitElement, type TemplateResult } from "lit";
import type { QuietStatus } from "../host/types.ts";
import {
  NOT_QUIET,
  quietBanner,
  type QuietBannerActions,
  type QuietHeld,
  quietPhase,
} from "./quiet-view.ts";

export interface QuietBannerState {
  quiet: QuietStatus;
  held: QuietHeld;
  actions: QuietBannerActions;
}

export class QuietBanner extends LitElement {
  #state: QuietBannerState = {
    quiet: NOT_QUIET,
    held: { sessions: 0, builds: 0 },
    actions: { end: () => {}, extend: () => {}, disabled: true },
  };
  #timer: ReturnType<typeof setInterval> | undefined;

  /** Set anew on each render of the page. */
  set state(value: QuietBannerState) {
    this.#state = value;
    this.requestUpdate();
  }

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute("role", "status");
    // Cheap: only this element renders. It turns to "Demo over?" and
    // counts down on time.
    this.#timer = setInterval(() => {
      if (this.#state.quiet.demo) this.requestUpdate();
    }, 1000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.#timer);
  }

  protected override render(): TemplateResult | unknown {
    const { quiet, held, actions } = this.#state;
    const { demo, lowBattery } = quiet;
    const stage = demo ? quietPhase(demo, Date.now()).stage : null;
    this.hidden = !demo && lowBattery === null;
    this.className = `update quiet-banner${stage ? ` quiet-${stage}` : ""}${
      stage && stage !== "calm" ? " loud" : ""
    }`;
    return quietBanner(quiet, held, Date.now(), actions);
  }
}

customElements.define("helm-quiet-banner", QuietBanner);
