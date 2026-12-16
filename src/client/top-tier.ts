/**
 * Which models are a provider's top tier, so the page can set them apart.
 *
 * No provider marks one. Claude's `supportedModels()` gives a name and a
 * description (Fable's is "For your toughest challenges"); Codex's
 * `model/list` has descriptions, efforts and service tiers but nothing that
 * ranks; `agy models` gives an id and a name. So it is read from the model's
 * family name, as `modelCost` in the bus does.
 */

import type { ModelDescription } from "../host/types.ts";

/**
 * The families that are top tier unless the config's `topTierModels` says
 * otherwise: Claude's Fable (and Mythos, the same model) and Gemini's Carbon.
 * Codex lists none above the rest.
 */
export const DEFAULT_TOP_TIER = ["fable", "mythos", "carbon"];

/** The mark beside a top-tier model's name. */
export const TOP_TIER_MARK = "✦";

function matcher(pattern: string): RegExp {
  const source = pattern.trim().split("*").map((part) =>
    part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
  ).join(".*");
  return new RegExp(source, "i");
}

/**
 * Whether a model is top tier: whether any pattern is found in its id, or in
 * the full id or name its profile lists it under. A pattern is matched
 * without regard to case, anywhere in the name; `*` stands for anything.
 */
export function isTopTier(
  model: string | null | undefined,
  models: ModelDescription[] = [],
  patterns: string[] = DEFAULT_TOP_TIER,
): boolean {
  if (!model) return false;
  const listed = models.find((each) => each.id === model) ??
    models.find((each) => each.resolved === model);
  const names = [model, listed?.resolved, listed?.label].filter(
    (name): name is string => !!name,
  );
  return patterns.filter((pattern) => pattern.trim()).some((pattern) => {
    const found = matcher(pattern);
    return names.some((name) => found.test(name));
  });
}

/** A model's name in a list of choices, marked when it is top tier. */
export function choiceLabel(label: string, topTier: boolean): string {
  return topTier ? `${label} ${TOP_TIER_MARK}` : label;
}
