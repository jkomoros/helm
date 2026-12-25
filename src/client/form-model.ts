/**
 * The model the new-session form shows for a profile, from the one model the
 * user chose in it.
 *
 * Why: the form once kept a model per profile, so choosing Fable and then
 * another account of the same agent showed that account's own default, and
 * nothing said so: the session would have started on a model nobody chose.
 * Now the choice is the form's, whatever the profile, and each profile shows
 * it as it offers it (`offeredModel`: by id, full id, or family). Where it
 * does not offer it, the form falls back to its default and says so. The
 * choice itself is kept, so going back to a profile that offers it shows it
 * again.
 */

import type { ModelDescription } from "../host/types.ts";
import { offeredModel } from "../shared/offered-model.ts";

export interface FormModel {
  /** The id of the option to select, or "" for the agent's own default. */
  id: string;
  /**
   * The label of the model the user chose, when this profile does not offer
   * it and the form shows its default instead. Null when it shows the choice.
   */
  missing: string | null;
}

/**
 * What the form shows for a profile offering `models`, given the model
 * `chosen` in it. `elsewhere` is what the agent's other profiles offer: a
 * choice none of them offers (another agent's, before a switch of agent) is
 * dropped without a word, as the switch of agent says it already.
 */
export function formModel(
  models: readonly ModelDescription[],
  chosen: unknown,
  elsewhere: readonly ModelDescription[] = [],
): FormModel {
  const fallback = models.find((model) => model.default)?.id ?? "";
  const wanted = typeof chosen === "string" ? chosen.trim() : "";
  // Until the profile's models are known, the provider chooses.
  if (!wanted || models.length === 0) return { id: fallback, missing: null };
  const known = offeredModel(elsewhere, wanted);
  // An alias chosen on one profile is found by its full id on another.
  const offered = offeredModel(models, wanted) ??
    (known?.resolved ? offeredModel(models, known.resolved) : undefined);
  if (offered) return { id: offered.id, missing: null };
  return { id: fallback, missing: known ? known.label : null };
}
