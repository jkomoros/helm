/**
 * Who this helm is, for a user who runs more than one: a name ("work"), a
 * mark (one emoji or a short glyph) and an accent colour, each optional. The
 * page shows them at the top of the sidebar, in the tab's title and in its
 * icon, so two helms open side by side are told apart at a glance.
 *
 * They come from `instance` in helm.config.json, and the page can set them
 * over the config (kept in the data directory's database). With none set,
 * helm looks as it always has.
 *
 * Shared by the config, the host and the page, so all three hold a value to
 * the same rules.
 */

export interface InstanceIdentity {
  name?: string;
  mark?: string;
  /** `#rgb` or `#rrggbb`, lowercased. */
  color?: string;
}

export const INSTANCE_NAME_MAX = 40;
/** Graphemes: one emoji (a flag, a family) is one, however many units. */
export const INSTANCE_MARK_MAX = 3;
const MARK_UNITS_MAX = 32;

const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;

function graphemes(text: string): number {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}

/**
 * Checks and tidies an identity from the config or the page: each field
 * trimmed, empty ones left out. Throws with what is wrong, prefixed `where`.
 */
export function instanceIdentity(
  raw: unknown,
  where = "instance",
): InstanceIdentity {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${where} must be an object`);
  }
  const fields = raw as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (key !== "name" && key !== "mark" && key !== "color") {
      throw new Error(`${where}: unknown key ${key}`);
    }
  }
  const text = (key: "name" | "mark" | "color"): string | undefined => {
    const value = fields[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") {
      throw new Error(`${where}.${key} must be a string`);
    }
    return value.replace(/\s+/g, " ").trim() || undefined;
  };
  const name = text("name");
  if (name && name.length > INSTANCE_NAME_MAX) {
    throw new Error(
      `${where}.name must be at most ${INSTANCE_NAME_MAX} characters`,
    );
  }
  const mark = text("mark");
  if (
    mark &&
    (graphemes(mark) > INSTANCE_MARK_MAX || mark.length > MARK_UNITS_MAX)
  ) {
    throw new Error(
      `${where}.mark must be one emoji or at most ${INSTANCE_MARK_MAX} ` +
        "characters",
    );
  }
  const color = text("color")?.toLowerCase();
  if (color && !COLOR.test(color)) {
    throw new Error(`${where}.color must be a hex colour, like #3a7be0`);
  }
  return {
    ...(name ? { name } : {}),
    ...(mark ? { mark } : {}),
    ...(color ? { color } : {}),
  };
}

export function hasIdentity(identity: InstanceIdentity | undefined): boolean {
  return !!(identity?.name || identity?.mark || identity?.color);
}

/** helm's icon (src/web/favicon.svg) with its orange, ring and knobs, in `color`. */
export function tintedIcon(svg: string, color: string): string {
  return svg.replaceAll("#e0703a", color);
}

/**
 * What an icon carries of this helm, on the Mac's Dock and a Home Screen:
 * its mark, else its name's first letter, and its colour. Empty when it has
 * neither name, mark nor colour.
 */
export function badgeIdentity(
  instance: InstanceIdentity,
): { mark?: string; accent?: string } {
  const first = instance.name
    ? [...new Intl.Segmenter().segment(instance.name)][0]?.segment
      .toUpperCase()
    : undefined;
  const mark = instance.mark ?? first;
  return {
    ...(mark ? { mark } : {}),
    ...(instance.color ? { accent: instance.color } : {}),
  };
}

/**
 * Names the Home Screen icon drawn for this helm's badge, short enough for a
 * URL: the page draws it (src/client/touch-icon.ts) and the server serves it
 * only while the key still matches. Undefined with no badge to draw, when the
 * icon is helm's own.
 */
export function touchIconKey(instance: InstanceIdentity): string | undefined {
  const badge = badgeIdentity(instance);
  if (!badge.mark && !badge.accent) return undefined;
  // FNV-1a, 32 bits: a cache key, not a secret.
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify([badge.mark ?? "", badge.accent ?? ""])) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** The address of this helm's Home Screen icon, for its `touchIconKey`. */
export function touchIconHref(key: string | undefined): string {
  return key === undefined
    ? "/apple-touch-icon.png"
    : `/apple-touch-icon.png?k=${encodeURIComponent(key)}`;
}
