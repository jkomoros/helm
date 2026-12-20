/**
 * The indicator's key: what each look of the user's status light means.
 *
 * Why: an ambient light is only worth having if its colours and patterns can
 * be read, and a language of a dozen states is not learned in a day. helm
 * knows no device (`src/host/indicator.ts`), so it cannot draw a key itself:
 * the program that drives the light can. `indicator.key` in the config names
 * a command that prints this, given helm's current picture on stdin, and the
 * page plays it back as lights in a row. The program builds it from the same
 * code that drives the device, so the key cannot drift from the light.
 *
 * Frames are colours already, sampled from the device's own rendering, so the
 * page needs no knowledge of any device's program language.
 */

export interface IndicatorKey {
  v: 1;
  /** The device, as the program names it: "LED strip". */
  device: string;
  /** How many lights in a row: a lamp is 1. */
  lights: number;
  /** A word under each light, or "" for none; left out, no labels. */
  labels?: string[];
  /** Milliseconds between frames. */
  frameMs: number;
  /** A line on how to read the light, shown above the key. */
  intro?: string;
  entries: IndicatorKeyEntry[];
  /** The ids of entries the light shows now, by helm's current picture. */
  active: string[];
}

export interface IndicatorKeyEntry {
  id: string;
  /** `ambient`: held while it is so. `event`: a moment, played once. */
  kind: "ambient" | "event";
  /** What it means, in a few words: "Something needs you". */
  title: string;
  /** What it looks like: "the coral beacon flashes once per thing". */
  look: string;
  /** What makes helm show it. */
  trigger: string;
  /**
   * The light over time, one frame each `frameMs`, played in a loop: each
   * frame is `lights` colours of six hex digits, run together.
   */
  frames: string[];
}

const MAX_LIGHTS = 64;
const MAX_ENTRIES = 200;
const MAX_FRAMES = 4_000;

/** Throws, naming what is wrong, unless `raw` is a key the page can play. */
export function parseIndicatorKey(raw: unknown): IndicatorKey {
  const fail = (what: string): never => {
    throw new Error(`indicator key: ${what}`);
  };
  if (!raw || typeof raw !== "object") fail("not an object");
  const k = raw as Record<string, unknown>;
  if (k.v !== 1) fail("v must be 1");
  const str = (v: unknown, what: string, max = 2_000): string =>
    typeof v === "string" && v.length <= max ? v : fail(`${what}: not text`);
  const device = str(k.device, "device", 120);
  const lights = k.lights;
  if (
    typeof lights !== "number" || !Number.isInteger(lights) || lights < 1 ||
    lights > MAX_LIGHTS
  ) fail(`lights must be 1 to ${MAX_LIGHTS}`);
  const n = lights as number;
  const frameMs = k.frameMs;
  if (typeof frameMs !== "number" || !(frameMs >= 10 && frameMs <= 1_000)) {
    fail("frameMs must be 10 to 1000");
  }
  let labels: string[] | undefined;
  if (k.labels !== undefined) {
    if (!Array.isArray(k.labels) || k.labels.length !== n) {
      fail("labels must give one per light");
    }
    labels = (k.labels as unknown[]).map((l) => str(l, "label", 40));
  }
  const intro = k.intro === undefined ? undefined : str(k.intro, "intro");
  if (!Array.isArray(k.entries) || k.entries.length > MAX_ENTRIES) {
    fail("entries must be a list");
  }
  const frame = new RegExp(`^[0-9A-Fa-f]{${6 * n}}$`);
  const ids = new Set<string>();
  const entries = (k.entries as unknown[]).map((e, i) => {
    if (!e || typeof e !== "object") fail(`entry ${i}: not an object`);
    const r = e as Record<string, unknown>;
    const id = str(r.id, `entry ${i} id`, 80);
    if (ids.has(id)) fail(`entry ${id}: id given twice`);
    ids.add(id);
    if (r.kind !== "ambient" && r.kind !== "event") {
      fail(`entry ${id}: kind must be ambient or event`);
    }
    if (
      !Array.isArray(r.frames) || r.frames.length === 0 ||
      r.frames.length > MAX_FRAMES ||
      r.frames.some((f) => typeof f !== "string" || !frame.test(f))
    ) fail(`entry ${id}: frames must be ${6 * n} hex digits each`);
    return {
      id,
      kind: r.kind as "ambient" | "event",
      title: str(r.title, `entry ${id} title`, 200),
      look: str(r.look, `entry ${id} look`),
      trigger: str(r.trigger, `entry ${id} trigger`),
      frames: r.frames as string[],
    };
  });
  const active = Array.isArray(k.active)
    ? (k.active as unknown[]).filter((a): a is string =>
      typeof a === "string" && ids.has(a)
    )
    : [];
  return {
    v: 1,
    device,
    lights: n,
    ...(labels ? { labels } : {}),
    frameMs: frameMs as number,
    ...(intro !== undefined ? { intro } : {}),
    entries,
    active,
  };
}

/** The colours of one frame, as CSS hex: `["#19E3C2", ...]`. */
export function frameColours(frame: string, lights: number): string[] {
  return Array.from(
    { length: lights },
    (_, i) => `#${frame.slice(i * 6, i * 6 + 6)}`,
  );
}
