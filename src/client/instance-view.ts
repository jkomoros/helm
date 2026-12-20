/**
 * This helm's name, mark and colour on the page (`src/shared/instance.ts`):
 * what the sidebar's header shows for them, and the sheet that sets them.
 */

import { html, nothing, type TemplateResult } from "lit";
import {
  INSTANCE_NAME_MAX,
  type InstanceIdentity,
  instanceIdentity,
} from "../shared/instance.ts";

/**
 * What the brand at the top of the sidebar says beside the mark: the name;
 * nothing for a helm with a mark and no name, as the mark alone tells it
 * apart (and "helm" beside it only crowds a phone's header); else "helm".
 */
export function brandLabel(instance: InstanceIdentity): string | undefined {
  return instance.name ?? (instance.mark ? undefined : "helm");
}

/** The header's brand: the mark and name, in the colour, or just "helm". */
export function brand(instance: InstanceIdentity): TemplateResult {
  const named = !!(instance.name || instance.mark);
  const label = brandLabel(instance);
  return html`
    <span
      class="brand ${named ? "named" : ""} ${instance.color ? "colored" : ""}"
      style="${instance.color ? `--instance: ${instance.color}` : ""}"
      title="${instance.name ? `${instance.name} · helm` : "helm"}"
    >${instance.mark
      ? html`<span class="instance-mark">${instance.mark}</span>`
      : nothing}${label === undefined
      ? nothing
      : html`<span class="instance-name">${label}</span>`}</span>
  `;
}

export interface InstanceSheetActions {
  close(): void;
  /** Sends what the form holds; all empty goes back to the config's. */
  save(identity: InstanceIdentity): void;
}

/** The form's fields, read and checked: an identity, or what is wrong. */
export function readInstanceForm(
  fields: { name: string; mark: string; color: string; colored: boolean },
): InstanceIdentity | string {
  try {
    return instanceIdentity({
      name: fields.name,
      mark: fields.mark,
      color: fields.colored ? fields.color : "",
    });
  } catch (error) {
    // "instance.mark must be …" as "The mark must be …".
    return (error as Error).message.replace(
      /^instance\.(\w+)/,
      (_, key: string) => `The ${key === "color" ? "colour" : key}`,
    );
  }
}

const DEFAULT_COLOR = "#3a7be0";

export function instanceSheet(
  instance: InstanceIdentity,
  actions: InstanceSheetActions,
): TemplateResult {
  const value = (form: HTMLFormElement, name: string) =>
    (form.elements.namedItem(name) as HTMLInputElement).value;
  return html`
    <div class="overlay feedback-overlay" @click="${(event: Event) => {
      if (event.target === event.currentTarget) actions.close();
    }}">
      <form class="feedback instance-sheet" role="dialog"
        aria-label="Name this helm"
        @submit="${(event: Event) => {
          event.preventDefault();
          const form = event.currentTarget as HTMLFormElement;
          const read = readInstanceForm({
            name: value(form, "name"),
            mark: value(form, "mark"),
            color: value(form, "color"),
            colored: (form.elements.namedItem("colored") as HTMLInputElement)
              .checked,
          });
          const error = form.querySelector(".instance-error")!;
          if (typeof read === "string") {
            error.textContent = read;
            return;
          }
          actions.save(read);
        }}">
        <h1>Name this helm</h1>
        <p>To tell it from your other helms: shown at the top of the sidebar,
          in the tab's title and in its icon. Leave all empty for the
          config's, or none.</p>
        <p class="instance-note">Home Screen icons added before a change keep
          their old look; remove and re-add to update.</p>
        <label class="instance-field">Name
          <input name="name" maxlength="${INSTANCE_NAME_MAX}"
            placeholder="work" autocomplete="off"
            .value="${instance.name ?? ""}">
        </label>
        <label class="instance-field">Mark
          <input name="mark" class="instance-mark-input" maxlength="32"
            placeholder="one emoji or glyph" autocomplete="off"
            .value="${instance.mark ?? ""}">
        </label>
        <div class="instance-field instance-color">
          <label><input type="checkbox" name="colored"
            .checked="${!!instance.color}"> Colour</label>
          <input type="color" name="color" aria-label="Colour"
            .value="${instance.color && instance.color.length === 7
              ? instance.color
              : instance.color
              ? expand(instance.color)
              : DEFAULT_COLOR}"
            @input="${(event: Event) => {
              const form = (event.currentTarget as HTMLElement).closest(
                "form",
              )!;
              (form.elements.namedItem("colored") as HTMLInputElement)
                .checked = true;
            }}">
        </div>
        <p class="instance-error" role="alert"></p>
        <div class="quiet-actions">
          <button type="button" class="plain" @click="${actions.close}">
            Cancel</button>
          <button class="primary">Save</button>
        </div>
      </form>
    </div>
  `;
}

/** `#abc` as `#aabbcc`, which a colour input takes. */
function expand(color: string): string {
  return `#${[...color.slice(1)].map((digit) => digit + digit).join("")}`;
}
