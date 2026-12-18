/**
 * The mark of a session in a repository of notes and ideas, not code
 * (`SessionRecord.kind`): on its sidebar row, the Ideas heading, the session
 * header and the overview, in the notes accent (`--notes`).
 */

import { html, type TemplateResult } from "lit";
import { icon } from "./icons.ts";

export function notesMark(): TemplateResult {
  return html`
    <span class="notes-mark" title="Ideas: a notes repository"
    >${icon("pencil")}<span class="visually-hidden"
          >Ideas. </span></span>
  `;
}

/**
 * The mark of a question session (`kinds.ts`): a conversation whose work is
 * the answer, on its row, the session header and the overview.
 */
export function questionMark(): TemplateResult {
  return html`
    <span class="question-mark" title="A question: the answer is the work"
    ><span aria-hidden="true">?</span><span class="visually-hidden"
          >Question. </span></span>
  `;
}

/** The mark of a session's kind, if it has one: notes or a question. */
export function kindMark(kind: "notes" | "question" | undefined) {
  return kind === "notes"
    ? notesMark()
    : kind === "question"
    ? questionMark()
    : null;
}
