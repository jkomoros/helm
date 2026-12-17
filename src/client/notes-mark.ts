/**
 * The mark of a session in a repository of notes and ideas, not code
 * (`SessionRecord.kind`): on its sidebar row, the Ideas heading, the session
 * header and the overview, in the notes accent (`--notes`).
 */

import { html, type TemplateResult } from "lit";

export function notesMark(): TemplateResult {
  return html`
    <span class="notes-mark" title="Ideas: a notes repository"
    ><span aria-hidden="true">✎</span><span class="visually-hidden"
          >Ideas. </span></span>
  `;
}
