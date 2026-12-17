/**
 * Session templates in the new-session form: what picking one puts in the
 * form, and what saving the form as one keeps. The form's fields are kept as
 * drafts (see `drafts.ts`), so a template is put in by writing them.
 */

import type {
  ModelDescription,
  ProviderId,
  SessionRecord,
  SessionTemplate,
  TemplateFields,
} from "../host/types.ts";
import type { DraftValue } from "./drafts.ts";

/** Draft changes: keys to forget by prefix, then values to set. */
export interface DraftChanges {
  clear: string[];
  set: [string, DraftValue][];
}

/**
 * What picking `template` (or none, for null) writes to the form's drafts.
 * A field the template leaves null keeps what the form has. `provider` and
 * `profile` are the ones the form will show once it is picked. The prompt
 * the human typed stays, after the template's own; the one a template
 * picked before put there goes.
 */
export function templateDrafts(
  template: SessionTemplate | null,
  provider: ProviderId,
  profile: string,
  typed: string,
  previous: SessionTemplate | null,
): DraftChanges {
  const clear: string[] = [];
  const set: [string, DraftValue][] = [];
  let own = typed;
  if (previous?.prompt && own.startsWith(previous.prompt)) {
    own = own.slice(previous.prompt.length).replace(/^\s+/, "");
  }
  if (!template) {
    clear.push("new:template");
    set.push(["new:instructions", ""], ["new:prompt", own]);
    return { clear, set };
  }
  set.push(["new:template", template.id]);
  if (template.cwd) set.push(["new:cwd", template.cwd]);
  if (template.provider) set.push(["new:provider", template.provider]);
  if (template.profile) set.push([`new:profile:${provider}`, template.profile]);
  if (template.model) set.push([`new:model:${profile}`, template.model]);
  if (template.mode) set.push([`new:mode:${provider}`, template.mode]);
  if (template.sandbox !== null) set.push(["new:sandbox", template.sandbox]);
  if (template.worktree !== null) {
    // Each directory keeps its own choice; the template's stands over all.
    clear.push("new:worktree:");
    set.push(["new:worktree", template.worktree]);
  }
  set.push(["new:instructions", template.instructions]);
  set.push([
    "new:prompt",
    template.prompt
      ? own.trim() ? `${template.prompt}\n\n${own}` : template.prompt
      : own,
  ]);
  return { clear, set };
}

/** Where the form shows a choice that saving it as a template keeps. */
export interface FormShows {
  /** The sandbox switch, for a provider it applies to. */
  sandbox: boolean;
  /** The new-worktree switch, for a primary checkout. */
  worktree: boolean;
}

/**
 * The form as a template named `name`. Over a template saved before
 * (`over`), what the form does not show is kept from it.
 */
export function formTemplate(
  get: (field: string) => string | null,
  name: string,
  shows: FormShows,
  over: SessionTemplate | null,
): TemplateFields {
  const chosen = (field: string) => get(field)?.trim() || null;
  return {
    name: name.trim(),
    description: over?.description ?? "",
    cwd: chosen("cwd"),
    provider: chosen("provider") as ProviderId | null,
    profile: chosen("profile"),
    model: chosen("model"),
    mode: chosen("mode"),
    sandbox: shows.sandbox ? get("sandbox") === "on" : over?.sandbox ?? null,
    worktree: shows.worktree
      ? get("worktree") === "on"
      : over?.worktree ?? null,
    instructions: get("instructions")?.trim() ?? "",
    prompt: over?.prompt ?? "",
  };
}

/**
 * A session as a template named `name`: where it works and how, and the
 * system prompt it was given; never its prompt, which was for that session.
 * A session in a linked worktree is its repository's, in a new worktree.
 * Its model is named as the form offers it (`models`, its profile's), not
 * by the full id the provider reports, so that the form selects it.
 */
export function sessionTemplate(
  session: SessionRecord,
  name: string,
  models: ModelDescription[],
): TemplateFields {
  const inWorktree = session.cwd !== session.repoRoot;
  const model = session.model === null
    ? null
    : models.find((each) =>
      each.id === session.model || each.resolved === session.model
    )?.id ?? session.model;
  return {
    name: name.trim(),
    description: `From the session “${session.title}”`,
    cwd: inWorktree ? session.repoRoot : session.cwd,
    provider: session.provider,
    profile: session.profile,
    model,
    mode: session.mode,
    sandbox: session.sandbox,
    worktree: inWorktree,
    instructions: session.instructions ?? "",
    prompt: "",
  };
}

/**
 * The id of the model in `models` (a profile's, as the form offers them)
 * that `wanted` names: by its id, full id or label, else the one whose id,
 * full id or label holds it ("opus" names "Opus 5.5"), the default first,
 * then one of the main list. Null when none does.
 */
export function matchModel(
  wanted: string,
  models: ModelDescription[],
): string | null {
  const name = wanted.trim().toLowerCase();
  if (!name) return null;
  const names = (model: ModelDescription) =>
    [model.id, model.resolved ?? "", model.label].map((each) =>
      each.toLowerCase()
    );
  const exact = models.find((model) => names(model).includes(name));
  if (exact) return exact.id;
  const holding = models.filter((model) =>
    names(model).some((each) => each.includes(name))
  );
  return (holding.find((model) => model.default) ??
    holding.find((model) => !model.secondary) ?? holding[0])?.id ?? null;
}
