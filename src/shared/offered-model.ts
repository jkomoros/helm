/**
 * Which of a profile's offered models a model name stands for.
 *
 * Why: profiles of one provider do not list models alike. One Claude login
 * offers the aliases `opus`, `sonnet` and `haiku` and only full ids for
 * Fable (`claude-fable-5-2`); another offers `fable` too. A session started
 * on `fable` on the second, starting a child that lands on the first, was
 * refused there, though that account offers Fable by its full id. So a name
 * is looked up by its id, then by the full id an entry stands for, and a
 * bare family name (`fable`, `claude-opus`) the profile does not list
 * resolves to the newest full id of that family it does. A full id is never
 * swapped for another version: only a bare family name is.
 *
 * Codex and Antigravity name no such families, so theirs match by id or
 * full id alone, as before.
 */

import type { ModelDescription } from "../host/types.ts";

/** The model families whose bare name stands for the newest of them. */
const FAMILIES = ["haiku", "sonnet", "opus", "fable", "mythos"];

/** The family a bare family name names (`fable`, `Claude-Opus`), or null. */
export function familyAlias(name: string): string | null {
  const bare = name.trim().toLowerCase().replace(/^claude-/, "");
  return FAMILIES.includes(bare) ? bare : null;
}

/** The family a model's name is of (`claude-fable-5-2`: `fable`), or null. */
export function familyOf(name: string): string | null {
  const lower = name.toLowerCase();
  return FAMILIES.find((family) => lower.includes(family)) ?? null;
}

/** A full id's version, as numbers: `claude-fable-5-2` is [5, 2]. */
function version(id: string, family: string): number[] {
  const at = id.toLowerCase().indexOf(family);
  if (at < 0) return [];
  // A trailing date (`-20251001`) is a snapshot, not a version.
  return [...id.slice(at + family.length).matchAll(/\d+/g)]
    .map((match) => match[0])
    .filter((digits) => digits.length < 8)
    .map(Number);
}

function newer(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? -1, b[i] ?? -1];
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * The offered model `name` stands for: the one listed by that id, or by
 * that full id, or, for a bare family name the profile does not list, the
 * newest full id of that family it offers. Undefined if none.
 */
export function offeredModel(
  offered: readonly ModelDescription[],
  name: string,
): ModelDescription | undefined {
  const exact = offered.find((model) => model.id === name) ??
    offered.find((model) => model.resolved === name);
  if (exact) return exact;
  const family = familyAlias(name);
  if (!family) return undefined;
  let best: { model: ModelDescription; version: number[] } | undefined;
  for (const model of offered) {
    // An alias of the family names no version; its full id does.
    const full = familyAlias(model.id) ? model.resolved : model.id;
    // A variant (`opus[1m]`) is chosen by its own name, not by family.
    if (!full || !/^[\w.-]+$/.test(full)) continue;
    if (!full.toLowerCase().includes(family)) continue;
    const v = version(full, family);
    if (!best || newer(v, best.version)) best = { model, version: v };
  }
  return best?.model;
}

/**
 * Whether words name a model: one of its names (`claude-fable-5-2`,
 * `Fable 5.2`) appears in them, or the family any of them is of (`fable`),
 * as a whole word, case aside.
 *
 * Why: a child on a costlier model is held for the user's tap, but where
 * the user's own words already asked for that model the tap only asks them
 * twice. A family name is enough: "start it on fable" chose Fable, whatever
 * version the profile resolves it to.
 */
export function wordsNameModel(
  words: string,
  names: readonly (string | null | undefined)[],
): boolean {
  const text = words.toLowerCase();
  const wanted = new Set<string>();
  for (const name of names) {
    const trimmed = name?.trim().toLowerCase();
    if (!trimmed) continue;
    wanted.add(trimmed);
    const family = familyOf(trimmed);
    if (family) wanted.add(family);
  }
  for (const name of wanted) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(text)) {
      return true;
    }
  }
  return false;
}
