/**
 * Attaching files to words for an agent, drawn: the paperclip and its file
 * picker, the chips of what is attached, and the paste and drop that attach
 * too. Every box whose words reach an agent as a message uses these, so the
 * composer, the new-session form, the feedback panel and the decision cards'
 * reply boxes all attach alike. What is attached lives in an `Attachments`.
 */

import { html, nothing, type TemplateResult } from "lit";
import { dismissKeyboard } from "./dismiss-keyboard.ts";
import { icon } from "./icons.ts";
import {
  type Attachment,
  Attachments,
  base64Of,
  filesIn,
} from "./attachments.ts";

/** Where files go, and how a refusal is told. */
export interface AttachTarget {
  into: Attachments;
  fail: (why: string) => void;
}

export async function attachFiles(
  files: File[],
  target: AttachTarget,
): Promise<void> {
  if (files.length === 0) return;
  const refused = await target.into.add(files);
  if (refused) target.fail(refused);
}

/** Lets files be dropped here: without it the browser would open them. */
export function dropTarget(event: DragEvent): void {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
}

/** Attaches the files dropped, if files were. */
export function dropped(event: DragEvent, target: AttachTarget): void {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  // Kept from reaching a drop target around this one, which would attach
  // the same files again somewhere else.
  event.stopPropagation();
  attachFiles([...event.dataTransfer.files], target);
}

/** Attaches the files pasted, if files were: a paste of text stays text. */
export function pasted(event: ClipboardEvent, target: AttachTarget): void {
  const files = filesIn(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  attachFiles(files, target);
}

function chip(file: Attachment, from: Attachments): TemplateResult {
  return html`
    <li>
      ${file.url.startsWith("data:image/")
        ? html`<img src="${file.url}" alt="${file.name}" data-preview>`
        : nothing}
      <span title="${file.name}">${file.name}</span>
      <button
        type="button"
        class="plain"
        aria-label="Remove ${file.name}"
        @click="${() => from.remove(file)}"
      >${icon("x")}</button>
    </li>
  `;
}

/** The files attached and not yet sent, each with a ✕; nothing if none. */
export function attachedList(
  from: Attachments,
): TemplateResult | typeof nothing {
  if (from.files.length === 0) return nothing;
  return html`
    <ul class="attachments">${from.files.map((file) => chip(file, from))}</ul>
  `;
}

function picked(event: Event, target: AttachTarget): void {
  const input = event.currentTarget as HTMLInputElement;
  attachFiles([...input.files ?? []], target);
  // So that the same file can be chosen again.
  input.value = "";
}

function openPicker(event: Event): void {
  ((event.currentTarget as HTMLElement)
    .previousElementSibling as HTMLInputElement | null)?.click();
}

/**
 * The button that opens a file picker: the paperclip, or with `label` a
 * button of words.
 */
export function attachButton(
  target: AttachTarget,
  label?: string,
): TemplateResult {
  return html`
    <input
      type="file"
      multiple
      hidden
      @change="${(event: Event) => picked(event, target)}"
    >
    ${label
      ? html`
        <button
          type="button"
          class="attach"
          title="Or paste, or drop files here"
          @click="${openPicker}"
        >${label}</button>
      `
      : html`
        <button
          type="button"
          class="attach plain"
          title="Attach files, or paste or drop them here"
          aria-label="Attach files"
          @click="${openPicker}"
        >
          <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
            <path
              d="M10.5 4.5 5.4 9.6a1.5 1.5 0 0 0 2.1 2.1l5.3-5.3a3 3 0 0 0-4.2-4.2L3.3 7.5a4.5 4.5 0 0 0 6.4 6.4l4.1-4.1"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
            />
          </svg>
        </button>
      `}
  `;
}

/** Attached files as a command carries them. */
export function sentFiles(
  files: Attachment[],
): { name: string; data: string }[] {
  return files.map(({ name, url }) => ({
    name: name.slice(-200),
    data: base64Of(url),
  }));
}

/**
 * Sends `text` with the files attached in `into`, by `run`, which resolves
 * true once they have gone. The files leave the box while they go, and come
 * back if they could not. With nothing to send (no words, no files, and
 * `bare` not allowed) nothing is run.
 */
export async function sendAttached(
  text: string,
  into: Attachments | undefined,
  run: (files: Attachment[]) => Promise<boolean>,
  bare = false,
): Promise<"nothing" | "sent" | "failed"> {
  // Files may still be being read.
  if (!text && !bare) await into?.ready();
  if (!text && !bare && !into?.files.length) return "nothing";
  const files = into ? await into.take() : [];
  // A second press while the first was waiting took them already.
  if (!text && !bare && files.length === 0) return "nothing";
  // On a touch screen the keyboard closes as it goes.
  dismissKeyboard();
  if (await run(files)) {
    into?.sent();
    return "sent";
  }
  if (files.length > 0) await into?.restore(files);
  return "failed";
}
