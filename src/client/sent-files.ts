/**
 * What was attached to a message, drawn wherever the message is: the
 * transcript's bubble and the overview's "you said".
 */

import { html, type TemplateResult } from "lit";
import { ATTACHED_IMAGES, imageType } from "../host/images.ts";
import type { SentFile } from "../shared/model.ts";

/** Where the page asks helm for an attached image, if the file is one. */
export function attachedHref(file: SentFile): string | undefined {
  // The name as saved, which is what helm serves by.
  if (!imageType(file.ref)) return undefined;
  return ATTACHED_IMAGES + file.ref.split("/").map(encodeURIComponent)
    .join("/");
}

/** Each image small, opening whole in a tab; each other file named. */
export function sentFilesView(files: SentFile[]): TemplateResult {
  return html`<div class="sent-files">${
    files.map((file) => {
      const name = file.name;
      const href = attachedHref(file);
      if (!href) {
        return html`<span class="sent-file" title="${name}">${name}</span>`;
      }
      return html`
        <a href="${href}" target="_blank" rel="noopener" title="${name}">
          <img src="${href}" alt="${name}" loading="lazy" data-preview>
        </a>
      `;
    })
  }</div>`;
}
