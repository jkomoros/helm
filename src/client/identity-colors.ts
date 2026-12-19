/**
 * Colours that tell profiles and models apart at a glance.
 *
 * A profile's name is drawn in a colour of its own, the same wherever it
 * shows. A model's name is drawn in three parts: the vendor (`claude`,
 * `gpt`, `gemini`), in its provider's colour; the family (`opus`, `terra`, `carbon`), in a
 * colour that rises with the model's tier, the same ramp for every
 * provider; the version, in a third colour. The colours themselves are CSS
 * variables in `styles.css`, set for each theme; this module only says which.
 */

import type { ModelDescription } from "../host/types.ts";
import { DEFAULT_TOP_TIER, isTopTier } from "../shared/top-tier.ts";
import { shortProfile } from "../shared/usage.ts";

/** How many colours profiles are drawn from: `--profile-0` to `--profile-7`. */
export const PROFILE_PALETTE_SIZE = 8;

/** FNV-1a, so a name lands on the same colour on every page and every day. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
}

/**
 * The palette slot of each profile, by its short name (`claude-second`).
 *
 * A profile's slot comes from a hash of its name, not its place in a list.
 * Where two hash alike, the first by name keeps the slot and the other
 * takes the next free one, so none share a colour while there are fewer
 * profiles than colours. So a profile added later moves another's colour
 * only when it hashes onto that colour and comes first by name; `overrides` pins a profile to a slot (the config's
 * `profileColors`); pinned slots are taken first. Reserve profiles are left
 * out by the caller: they are drawn muted.
 */
export function profileSlots(
  profiles: readonly string[],
  overrides: Record<string, number> = {},
): Map<string, number> {
  const slots = new Map<string, number>();
  const taken = new Set<number>();
  const names = [...new Set(profiles.map(shortProfile))].sort();
  const take = (name: string, slot: number) => {
    slots.set(name, slot);
    taken.add(slot);
  };
  for (const name of names) {
    const pinned = overrides[name];
    if (
      Number.isInteger(pinned) && pinned >= 0 && pinned < PROFILE_PALETTE_SIZE
    ) take(name, pinned);
  }
  const home = (name: string) => hash(name) % PROFILE_PALETTE_SIZE;
  const unplaced: string[] = [];
  for (const name of names) {
    if (slots.has(name)) continue;
    if (taken.has(home(name))) unplaced.push(name);
    else take(name, home(name));
  }
  for (const name of unplaced) {
    let slot = home(name);
    if (taken.size < PROFILE_PALETTE_SIZE) {
      while (taken.has(slot)) slot = (slot + 1) % PROFILE_PALETTE_SIZE;
    }
    take(name, slot);
  }
  return slots;
}

/**
 * The class that colours a profile's name: `profile-c3`, or
 * `profile-reserve` (muted) for a reserve one, or none when it has no slot.
 */
export function profileClass(
  profile: string,
  slots: Map<string, number>,
  reserve = false,
): string {
  if (reserve) return "profile-reserve";
  const slot = slots.get(shortProfile(profile));
  return slot === undefined ? "" : `profile-c${slot}`;
}

/**
 * A model's tier, from 1 (small and fast) to 4 (the provider's top tier);
 * 0 when its name tells nothing. No provider ranks its models, so it is
 * read from the family's name, as `isTopTier` is.
 */
export type ModelTier = 0 | 1 | 2 | 3 | 4;

/**
 * The families below the top tier, by tier. Codex lists Terra as
 * "Efficient" and Astra as "Deep"; Gemini's Neon is the one below Carbon.
 */
export const TIER_FAMILIES: Record<1 | 2 | 3, string[]> = {
  1: ["haiku", "mini", "nano", "flash", "lite", "small", "fast"],
  2: ["sonnet", "terra"],
  3: ["opus", "astra", "neon", "pro"],
};

/** The words of a name, lower case: `claude-opus-5-5` is four. */
function words(name: string): string[] {
  return name.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
}

/**
 * A model's tier. The top tier is whatever `isTopTier` says, with the same
 * patterns, so the ramp's top is the model marked ✦. Below it a family word
 * is looked for in the model's id, or in the full id or name its profile
 * lists it under.
 */
export function modelTier(
  model: string | null | undefined,
  models: ModelDescription[] = [],
  topTierPatterns: string[] = DEFAULT_TOP_TIER,
): ModelTier {
  if (!model) return 0;
  if (isTopTier(model, models, topTierPatterns)) return 4;
  const listed = models.find((each) => each.id === model) ??
    models.find((each) => each.resolved === model);
  const found = new Set(
    [model, listed?.resolved, listed?.label].flatMap((name) =>
      name ? words(name) : []
    ),
  );
  for (const tier of [3, 2, 1] as const) {
    if (TIER_FAMILIES[tier].some((family) => found.has(family))) return tier;
  }
  return 0;
}

/** The class that colours a family by its tier: `tier-3`, or none. */
export function tierClass(tier: ModelTier): string {
  return tier === 0 ? "" : `tier-${tier}`;
}

/** What part of a model's name a piece of it is. */
export type ModelPart = "vendor" | "family" | "version" | "sep";

export interface ModelSegment {
  text: string;
  part: ModelPart;
}

/**
 * The words that name a vendor or a service, not a model, and the provider
 * each belongs to.
 */
const VENDORS: ReadonlyMap<string, string> = new Map([
  ["claude", "claude"],
  ["anthropic", "claude"],
  ["gpt", "codex"],
  ["codex", "codex"],
  ["openai", "codex"],
  ["gemini", "antigravity"],
  ["antigravity", "antigravity"],
  ["google", "antigravity"],
]);

/**
 * The class that colours a provider's name or mark: `provider-claude`, for
 * a provider's id or a vendor word in a model's name; none for others.
 */
export function providerClass(name: string | null | undefined): string {
  const provider = name ? VENDORS.get(name.toLowerCase()) : undefined;
  return provider ? `provider-${provider}` : "";
}

/**
 * A model's displayed name in its parts: `claude-opus-5-5` is `claude`
 * (vendor), `opus` (family) and `5-5` (version), with the dashes between
 * them as separators. A dash or dot inside a version stays with it.
 * Leading vendor words (`codex gpt`) are all vendor.
 */
export function modelSegments(name: string): ModelSegment[] {
  const pieces = name.split(/([\s\-_]+)/).filter((piece) => piece !== "");
  const kinds: ModelPart[] = [];
  let leading = true;
  for (const piece of pieces) {
    if (/^[\s\-_]+$/.test(piece)) {
      kinds.push("sep");
      continue;
    }
    const lower = piece.toLowerCase();
    if (leading && VENDORS.has(lower)) {
      kinds.push("vendor");
      continue;
    }
    leading = false;
    kinds.push(/^\d[\d.]*$/.test(piece) ? "version" : "family");
  }
  // A separator between two pieces of one part belongs to that part.
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] !== "sep") continue;
    const before = kinds[i - 1];
    const after = kinds[i + 1];
    if (before && before === after && before !== "vendor") kinds[i] = before;
  }
  const segments: ModelSegment[] = [];
  pieces.forEach((text, i) => {
    const last = segments.at(-1);
    if (last && last.part === kinds[i]) last.text += text;
    else segments.push({ text, part: kinds[i] });
  });
  return segments;
}
