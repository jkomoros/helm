/**
 * The Status light key, from the sidebar's ⋯ menu: each look of the user's
 * status light (the indicator, docs/indicator.md), played as the light plays
 * it, with what it means and what makes helm show it, and the looks it shows
 * now marked.
 *
 * Why: a light at the edge of vision is only worth having if it can be read,
 * and its language is not learned in a day. The key is the indicator
 * program's own (`src/shared/indicator-key.ts`): helm knows no device, so the
 * page only plays back the frames the program sampled from its own rendering.
 */

import { html, LitElement, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import {
  frameColours,
  type IndicatorKey,
  type IndicatorKeyEntry,
} from "../shared/indicator-key.ts";

/** The key, or why there is none; null while it is asked for. */
export type IndicatorKeyState = { key: IndicatorKey } | { error: string };

export interface IndicatorKeyActions {
  refresh(): void;
  close(): void;
}

/** What a strip plays: a loop of frames. */
export interface StripPlay {
  frames: string[];
  lights: number;
  frameMs: number;
}

const strips = new Set<LightStrip>();
let raf = 0;
const reduced = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** One animation loop for every strip on the page, run while one is. */
function loop(now: number): void {
  for (const strip of strips) strip.paint(now);
  raf = strips.size > 0 ? requestAnimationFrame(loop) : 0;
}

/** The frame a still strip shows: its brightest, the most telling. */
export function stillFrame(frames: string[]): number {
  let best = 0;
  let most = -1;
  frames.forEach((frame, i) => {
    let sum = 0;
    for (let k = 0; k < frame.length; k += 2) {
      sum += parseInt(frame.slice(k, k + 2), 16);
    }
    if (sum > most) [most, best] = [sum, i];
  });
  return best;
}

/**
 * A row of lights playing a loop of frames. It paints its own lights on
 * the shared animation loop, so the page does not render per frame.
 */
export class LightStrip extends LitElement {
  #play: StripPlay = { frames: [], lights: 0, frameMs: 40 };
  #shown = -1;
  #start = 0;

  set play(value: StripPlay) {
    if (value === this.#play) return;
    this.#play = value;
    this.#shown = -1;
    this.requestUpdate();
  }

  protected override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute("aria-hidden", "true");
    this.#start = performance.now();
    strips.add(this);
    if (!raf) raf = requestAnimationFrame(loop);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    strips.delete(this);
  }

  protected override render(): TemplateResult {
    this.#shown = -1;
    return html`${
      Array.from({ length: this.#play.lights }, () => html`<i></i>`)
    }`;
  }

  /** Shows the frame due at `now`, if it is not showing already. */
  paint(now: number): void {
    const { frames, lights, frameMs } = this.#play;
    if (frames.length === 0) return;
    const index = reduced()
      ? stillFrame(frames)
      : Math.floor((now - this.#start) / frameMs) % frames.length;
    if (index === this.#shown) return;
    const leds = this.querySelectorAll("i");
    if (leds.length !== lights) return;
    this.#shown = index;
    frameColours(frames[index], lights).forEach((colour, i) => {
      const style = (leds[i] as HTMLElement).style;
      const level = Math.max(
        ...[1, 3, 5].map((k) => parseInt(colour.slice(k, k + 2), 16)),
      ) / 255;
      if (level < 0.02) {
        style.background = "";
        style.boxShadow = "";
        return;
      }
      style.background = colour;
      // A glow as wide as the light is bright, as an LED reads in a room.
      const alpha = Math.round((0.25 + 0.5 * level) * 255).toString(16)
        .padStart(2, "0");
      style.boxShadow = `0 0 ${3 + 9 * level}px ${
        1 + 3 * level
      }px ${colour}${alpha}`;
    });
  }
}

customElements.define("helm-light-strip", LightStrip);

/** The plays of a key's entries, kept so a render does not restart them. */
const plays = new WeakMap<IndicatorKeyEntry, StripPlay>();
function playOf(key: IndicatorKey, entry: IndicatorKeyEntry): StripPlay {
  let play = plays.get(entry);
  if (!play) {
    play = { frames: entry.frames, lights: key.lights, frameMs: key.frameMs };
    plays.set(entry, play);
  }
  return play;
}

function row(
  key: IndicatorKey,
  entry: IndicatorKeyEntry,
  now: boolean,
): TemplateResult {
  return html`
    <li class="lkey-row${now ? " now" : ""}">
      <helm-light-strip class="lkey-strip" .play="${playOf(
        key,
        entry,
      )}"></helm-light-strip>
      <div class="lkey-words">
        <div class="lkey-title">
          ${entry.title}${now
            ? html`
              <span class="lkey-now">Now</span>
            `
            : nothing}
        </div>
        <div class="lkey-look">${entry.look}</div>
        <div class="lkey-trigger">When ${entry.trigger}</div>
      </div>
    </li>
  `;
}

/** The labels under the lights, once, so each row need not carry them. */
function lightMap(key: IndicatorKey): TemplateResult | typeof nothing {
  if (!key.labels?.some(Boolean)) return nothing;
  return html`
    <div class="lkey-map" aria-hidden="true">
      <div class="lkey-strip lkey-map-strip">
        ${key.labels.map((label) =>
          html`
            <i class="${label ? "named" : ""}"></i>
          `
        )}
      </div>
      <div class="lkey-labels" style="--lights: ${key.lights}">
        ${key.labels.map((label) =>
          html`
            <span>${label}</span>
          `
        )}
      </div>
    </div>
  `;
}

function body(key: IndicatorKey): TemplateResult {
  const active = new Set(key.active);
  const shown = key.entries.filter((e) => active.has(e.id));
  // What the light shows now first, then the rest in the program's order.
  const ambient = key.entries.filter((e) => e.kind === "ambient");
  const held = [
    ...ambient.filter((e) => active.has(e.id)),
    ...ambient.filter((e) => !active.has(e.id)),
  ];
  const moments = key.entries.filter((e) => e.kind === "event");
  return html`
    ${key.intro
      ? html`
        <p>${key.intro}</p>
      `
      : nothing} ${lightMap(key)}
    <p class="lkey-showing">
      ${shown.length > 0
        ? html`
          Showing now: <strong>${shown.map((e) => e.title).join(" · ")}</strong>
        `
        : "Nothing in the key matches what helm shows now."}
    </p>
    <div class="lkey-body">
      ${held.length > 0
        ? html`
          <h3>Held while it is so</h3>
          <ol class="lkey-list">${held.map((e) =>
            row(key, e, active.has(e.id))
          )}</ol>
        `
        : nothing} ${moments.length > 0
        ? html`
          <h3>Moments, played once as they happen</h3>
          <ol class="lkey-list">${moments.map((e) => row(key, e, false))}</ol>
        `
        : nothing}
    </div>
  `;
}

/** The panel, over the page. */
export function indicatorKeyPanel(
  state: IndicatorKeyState | null,
  actions: IndicatorKeyActions,
): TemplateResult {
  const device = state && "key" in state ? state.key.device : null;
  return html`
    <div class="overlay feedback-overlay" @click="${(event: Event) => {
      if (event.target === event.currentTarget) actions.close();
    }}">
      <section class="feedback running-panel lkey-panel" role="dialog"
        aria-label="Status light key">
        <header class="running-head">
          <h1>Status light key${device
            ? html`
              <span class="lkey-device">${device}</span>
            `
            : nothing}</h1>
          <span>
            <button type="button" class="plain" ?disabled="${state === null}"
              @click="${actions.refresh}">Refresh</button>
            <button type="button" class="plain" aria-label="Close"
              @click="${actions.close}">${icon("x")}</button>
          </span>
        </header>
        ${state === null
          ? html`
            <p class="muted">Asking the light for its key…</p>
          `
          : "error" in state
          ? html`
            <p class="feedback-error">${state.error}</p>
          `
          : body(state.key)}
      </section>
    </div>
  `;
}
