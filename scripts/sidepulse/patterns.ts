// Why: helm's state is ambient (how busy, what waits on you, whether helm
// itself is well) plus a few moments worth a glance (something needs you, a
// PR landed, main went red). A SidePulse Pro shows that on eight RGB LEDs in
// a MacBook's SD slot, driven by small looping LEDS.LED programs (at most 512
// bytes and 20 lines, one `repeat`, smooth blends from what is showing). This
// file turns helm's indicator snapshot (the `state` line of the pipe, see
// LANGUAGE.md "The schema") into such programs: a calm baseline, and short
// one-shot flourishes that end on the baseline's resting frame so the hand-
// back has no seam. LANGUAGE.md is the design; this is its reference
// implementation.
//
// Layout, from LED 0 (the beacon end) to LED 7 (the sky end):
//   0      beacon: you. Lighthouse groups count what waits on you.
//   1..6   the tide: one LED per session at work (own, spare, listening,
//          paused by a usage limit), a wave runs across the working ones
//   7      sky: helm's own weather. One condition on the wave, a second on
//          the rest, by priority.

/** The `state` line, as LANGUAGE.md names it. Fields marked v1.1 are optional. */
export type Snapshot = {
  sessions: {
    working: number;
    listening: number;
    idle: number;
    waiting: number;
    error: number;
    parked: number;
    /** v1.1: of `working`, those in a spare-quota run's family. */
    spare?: number;
    /** v1.1: paused by a usage limit, waiting for the reset. */
    limitPaused?: number;
  };
  needsYou: {
    count: number;
    asks: number;
    held: number;
    decisions: number;
    ciFailed: number;
    /** v1.1: profiles signed out that sessions or the default use. */
    signedOut?: number;
    /** v1.1: when the oldest and the newest of them began to wait (ISO). */
    oldestAt?: string | null;
    newestAt?: string | null;
  };
  /** v1.1: answers the user asked to be told of ("Tell me when answered"). */
  answers?: number;
  update: "none" | "offered" | "accepted" | "draining" | "restarting";
  /** v1.1: the drain has gone on long enough for the page to offer Now. */
  updateStalled?: boolean;
  quiet: { demo: boolean; lowBattery: number | null };
  redMain: {
    count: number;
    claimed: number;
    repos: string[];
    /** v1.1: of `claimed`, those one of the user's sessions is fixing. */
    fixing?: number;
    /** v1.1: when the oldest red that no one is on went red (ISO). */
    unclaimedSince?: string | null;
  };
  quota: { profile: string; window: string; used: number }[];
  quotaMax: number;
  /**
   * v1.1: the highest projected use at reset of any window, 0..1+, from
   * `rate` and `resetsAt` (docs/quota-forecast.md). Falls back to quotaMax.
   */
  quotaPressure?: number;
  /** v1.1: providers whose every account is blocked by a usage limit. */
  blocked?: number;
  /** v1.1: sessions allowed to spend usage credits, now working. */
  overage?: number;
  burn: number;
  spareRuns: number;
  /** v1.1: spare-quota offers waiting for the user's tick. */
  spareOffers?: number;
  keepAwake: { on: boolean; holding: boolean; locked?: boolean | null } | null;
};

/** What the adapter knows that helm does not: the clock, and night. */
export type View = { now: number; night?: boolean };

export type EventName =
  | "needs-you"
  | "landed"
  | "shipped"
  | "ci-failed"
  | "red-main"
  | "red-main-claimed"
  | "main-green"
  | "update-offered"
  | "burn"
  | "restart-down"
  | "restart-up"
  | "session-error"
  | "limit-paused"
  | "limit-lifted"
  | "answered"
  | "spare-start";

type RGB = [number, number, number];

/**
 * Cool is work, warm is attention, gold is helm itself, green is good news.
 * Coral belongs to the user alone and appears nowhere else.
 */
export const C = {
  tide: hex("#19E3C2"), // sea glass: your sessions at work
  lavender: hex("#9B7BFF"), // spare quota at work
  rest: hex("#3B36C8"), // indigo: helm at rest, hushed
  amber: hex("#FF8A1F"), // scarcity: quota running out, a limit
  beacon: hex("#FF2D6F"), // coral: you are needed
  news: hex("#6FA8FF"), // pale blue: something you asked to hear about
  landed: hex("#3CFF7A"), // green: landed, all clear
  red: hex("#FF1A0A"), // main is broken
  rust: hex("#B0300C"), // a stumble: a crash, a CI failure
  gold: hex("#FFB020"), // helm itself: update, restart
  ember: hex("#FF4A00"), // quota burning or credits being spent
  white: hex("#FFFFFF"),
  black: hex("#000000"),
};

function hex(s: string): RGB {
  const n = parseInt(s.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function css([r, g, b]: RGB): string {
  return "#" +
    [r, g, b].map((v) =>
      Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")
    ).join("").toUpperCase();
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as RGB;
}
function dim(a: RGB, k: number): RGB {
  return a.map((v) => v * k) as RGB;
}
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

type Seg = { i: number; c: RGB; ms?: number; ease?: string; delay?: number };
function line(segs: Seg[]): string {
  // LEDs that share a timing go in one segment: `3:#C 4:#C 500ms ease 90ms`.
  const groups = new Map<string, Seg[]>();
  for (const s of segs) {
    const key = [s.ms ?? "", s.ease ?? "", s.delay || ""].join("|");
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()].map((g) => {
    const s = g[0];
    let out = g.map((x) => `${x.i}:${css(x.c)}`).join(" ");
    if (s.ms !== undefined) out += ` ${s.ms}ms`;
    if (s.ease) out += ` ${s.ease}`;
    if (s.delay) out += ` ${s.delay}ms`;
    return out;
  }).join(";");
}
/**
 * All eight LEDs, sharing a transition. Positional colours cost 8 bytes an
 * LED against 10 for `i:#C`; trailing blacks are left out, since a short
 * positional list sets the rest to black.
 */
function frame(cs: RGB[], ms?: number, ease?: string): string {
  const hs = cs.map(css);
  let out: string;
  if (hs.every((h) => h === hs[0])) out = hs[0];
  else {
    let n = hs.length;
    while (n > 1 && hs[n - 1] === "#000000") n--;
    out = hs.slice(0, n).join(" ");
  }
  if (ms !== undefined) out += ` ${ms}ms`;
  if (ease) out += ` ${ease}`;
  return out;
}

const TIDE = [1, 2, 3, 4, 5, 6];
const MIN = 60_000;

// ---------------------------------------------------------------- reading

type Slot = "own" | "spare" | "listen" | "frozen";

/** What each tide LED stands for, from the beacon end. */
function slots(s: Snapshot): Slot[] {
  const spare = Math.min(s.sessions.spare ?? 0, s.sessions.working);
  const out: Slot[] = [
    ...Array(s.sessions.working - spare).fill("own"),
    ...Array(spare).fill("spare"),
    ...Array(s.sessions.listening).fill("listen"),
    ...Array(s.sessions.limitPaused ?? 0).fill("frozen"),
  ];
  // Over six: working ones keep their place, the quieter kinds give way.
  return out.slice(0, TIDE.length);
}

/** How many wait on the user, as the beacon counts them. */
export function waitingOnYou(s: Snapshot): number {
  return s.needsYou.count + (s.needsYou.signedOut ?? 0);
}

/**
 * How hard the beacon asks, 0..1: it rises over the first 15 minutes the
 * oldest has waited, holds, and once nothing new has come for an hour it
 * settles to 0.3. Something left for an hour was left on purpose; the
 * strip keeps it visible but stops pressing. Quantized to quarters so a
 * clock tick rewrites the device only when the step changes.
 */
export function urgency(s: Snapshot, now: number): number {
  const oldest = s.needsYou.oldestAt ? Date.parse(s.needsYou.oldestAt) : now;
  const newest = s.needsYou.newestAt ? Date.parse(s.needsYou.newestAt) : now;
  if (now - newest > 60 * MIN) return 0.3;
  const rise = 0.5 + 0.5 * clamp01((now - oldest) / (15 * MIN));
  return Math.round(rise * 4) / 4;
}

/** Red that no one is on, for the first ten minutes, colours the tide. */
function redFresh(s: Snapshot, now: number): boolean {
  const open = s.redMain.count - s.redMain.claimed;
  if (open <= 0) return false;
  const since = s.redMain.unclaimedSince
    ? Date.parse(s.redMain.unclaimedSince)
    : now;
  return now - since < 10 * MIN;
}

function pressure(s: Snapshot): number {
  return s.quotaPressure ?? s.quotaMax;
}

function tidePeak(s: Snapshot, now: number): RGB {
  if (redFresh(s, now)) return C.red;
  // Calm until a window is projected past 85% at its reset, amber by 100%.
  const warm = clamp01((pressure(s) - 0.85) / 0.15);
  return mix(C.tide, C.amber, warm);
}

type Sky = { c: RGB; ms: number; ease: string; rest: RGB };

/**
 * helm's own weather, most pressing first. The baseline shows the first on
 * the wave and the second in the rest between waves.
 */
export function skies(s: Snapshot): Sky[] {
  const out: Sky[] = [];
  const open = s.redMain.count - s.redMain.claimed;
  const fixing = s.redMain.fixing ?? 0;
  const othersOnIt = s.redMain.claimed - fixing;
  if (s.update === "restarting") {
    out.push({ c: C.gold, ms: 400, ease: "pulse", rest: dim(C.gold, 0.5) });
  }
  if (open > 0) {
    out.push({ c: C.red, ms: 1800, ease: "pulse", rest: dim(C.red, 0.4) });
  }
  if ((s.blocked ?? 0) > 0) {
    out.push({ c: C.amber, ms: 1800, ease: "cosine", rest: dim(C.amber, 0.3) });
  }
  if (s.burn > 0) {
    out.push({ c: C.ember, ms: 240, ease: "pulse", rest: dim(C.ember, 0.15) });
  }
  if (fixing > 0) {
    // Being mended: red that breathes toward sea glass.
    out.push({ c: C.tide, ms: 1800, ease: "cosine", rest: dim(C.red, 0.35) });
  }
  if ((s.overage ?? 0) > 0) {
    out.push({ c: C.ember, ms: 1800, ease: "cosine", rest: dim(C.ember, 0.3) });
  }
  if (s.update === "draining" || s.update === "accepted") {
    const k = s.updateStalled ? 1 : 0.7;
    out.push({
      c: dim(C.gold, k),
      ms: 1800,
      ease: "cosine",
      rest: dim(C.gold, 0.25),
    });
  }
  if (othersOnIt > 0) {
    // Someone else has it: known, handled, still. No motion.
    out.push({ c: dim(C.red, 0.3), ms: 0, ease: "", rest: dim(C.red, 0.3) });
  }
  if ((s.spareOffers ?? 0) > 0) {
    out.push({
      c: C.lavender,
      ms: 600,
      ease: "pulse",
      rest: dim(C.lavender, 0.12),
    });
  }
  if (s.update === "offered") {
    out.push({ c: C.gold, ms: 700, ease: "pulse", rest: dim(C.gold, 0.15) });
  }
  return out;
}

// ---------------------------------------------------------------- baseline

/** The resting frame: what each LED shows between breaths. */
function troughs(s: Snapshot, now: number): RGB[] {
  const floor = s.keepAwake?.holding ? hex("#010504") : C.black;
  const out: RGB[] = Array(8).fill(floor);
  const peak = tidePeak(s, now);
  slots(s).forEach((k, j) => {
    const led = TIDE[j];
    if (k === "own") out[led] = dim(peak, 0.12);
    if (k === "spare") out[led] = dim(C.lavender, 0.12);
    if (k === "listen") out[led] = dim(C.tide, 0.06);
    if (k === "frozen") out[led] = dim(C.amber, 0.14);
  });
  if (waitingOnYou(s) > 0) out[0] = dim(C.beacon, 0.1 + 0.1 * urgency(s, now));
  else if ((s.answers ?? 0) > 0) out[0] = dim(C.news, 0.08);
  const sky = skies(s)[0];
  if (sky) out[7] = sky.rest;
  return out;
}

type Fit = { stagger: boolean; sky2: boolean; group: number };

/**
 * The ambient loop.
 *  1. the resting frame
 *  2. the wave: a pulse across the working tide LEDs, staggered from the
 *     beacon end; the sky's first condition
 *  3. the beacon's group: one flash per thing waiting, one line each, up to
 *     four, right after the wave so they read as one group
 *  4. the rest between waves, which shortens as more sessions work; the
 *     sky's second condition pulses in it
 * Built at full detail, then with ornaments dropped until it fits the
 * device's 512 bytes and 20 lines.
 */
export function baseline(s: Snapshot, view: View): string {
  for (
    const fit of [
      { stagger: true, sky2: true, group: 4 },
      { stagger: true, sky2: false, group: 4 },
      { stagger: false, sky2: false, group: 4 },
      { stagger: false, sky2: false, group: 2 },
    ]
  ) {
    const p = compose(s, view, fit);
    if (
      new TextEncoder().encode(p).length <= 512 && p.split("\n").length <= 20
    ) {
      return p;
    }
  }
  return compose(s, view, { stagger: false, sky2: false, group: 1 });
}

function compose(s: Snapshot, view: View, fit: Fit): string {
  const now = view.now;
  if (s.quiet.demo) return hushed(s);
  const rest = troughs(s, now);
  const kinds = slots(s);
  const waving = kinds.filter((k) => k === "own" || k === "spare").length;
  const extra = Math.max(0, s.sessions.working - TIDE.length);
  const peak = mix(tidePeak(s, now), C.white, clamp01(extra / 6) * 0.5);
  const low = s.quiet.lowBattery !== null;
  const lines: string[] = [];
  if (view.night) lines.push("brightness 28");
  else if (low) lines.push("brightness 64");
  lines.push(frame(rest, 500, "ease"));

  // 2. the wave
  const l2: Seg[] = [];
  const wave = 1800;
  if (waving === 0 && !kinds.length) {
    // At rest: one slow indigo breath in the middle of the strip.
    l2.push({ i: 3, c: dim(C.rest, 0.55), ms: wave, ease: "pulse" });
    l2.push({ i: 4, c: dim(C.rest, 0.55), ms: wave, ease: "pulse" });
  } else if (!low) {
    const n = kinds.length;
    const stagger = fit.stagger && n > 1 ? Math.floor(600 / (n - 1)) : 0;
    kinds.forEach((k, j) => {
      if (k === "frozen") return; // a paused session does not move
      const c = k === "own"
        ? peak
        : k === "spare"
        ? C.lavender
        : dim(C.tide, 0.35); // listening: will wake, joins faintly
      l2.push({ i: TIDE[j], c, ms: 1100, ease: "pulse", delay: j * stagger });
    });
  }
  const count = waitingOnYou(s);
  const u = urgency(s, now);
  const beaconC = dim(C.beacon, 0.4 + 0.6 * u);
  const flash = Math.round(420 - 120 * u);
  if (count === 0 && (s.answers ?? 0) > 0) {
    l2.push({ i: 0, c: dim(C.news, 0.6), ms: wave, ease: "cosine" });
  }
  const sk = skies(s);
  if (sk[0] && sk[0].ms > 0) {
    l2.push({ i: 7, c: sk[0].c, ms: sk[0].ms, ease: sk[0].ease });
  }
  if (!l2.length) l2.push({ i: 7, c: rest[7], ms: wave, ease: "none" });
  lines.push(line(l2));

  // 3. the beacon's group: one flash per thing waiting, up to four
  const group = Math.min(count, fit.group);
  for (let k = 0; k < group; k++) {
    lines.push(line([{ i: 0, c: beaconC, ms: flash, ease: "pulse" }]));
  }

  // 4. the rest between waves
  const tempo = view.night ? 3 : 1;
  const pause = tempo * Math.max(500, 2600 - 350 * Math.min(waving, 6));
  const l4: Seg[] = [{ i: 1, c: rest[1], ms: pause, ease: "none" }];
  if (fit.sky2 && sk[1] && sk[1].ms > 0) {
    const ms = Math.min(sk[1].ms, pause);
    l4.push({
      i: 7,
      c: sk[1].c,
      ms,
      ease: sk[1].ease,
      delay: Math.max(0, Math.floor((pause - ms) / 2)),
    });
  }
  lines.push(line(l4));
  lines.push("repeat");
  return lines.join("\n");
}

/**
 * A demo: the strip says only that helm is alive and hushed. No beacon, no
 * wave, no events: the audience sees one faint still light.
 */
function hushed(s: Snapshot): string {
  const cs: RGB[] = Array(8).fill(C.black);
  cs[7] = dim(C.rest, 0.5);
  void s;
  return ["brightness 24", frame(cs, 1200, "ease")].join("\n");
}

// ---------------------------------------------------------------- events

/**
 * One-shot flourishes. Each ends on the baseline's resting frame for the
 * state after the event, so writing the baseline next is seamless. Returns
 * the program and how long it plays, after which the baseline goes back on.
 * `n` is how many of the event were coalesced into this one (several PRs
 * landing at once): it adds sparks, never length.
 */
export function flourish(
  e: EventName,
  after: Snapshot,
  view: View,
  n = 1,
): { program: string; ms: number } {
  const rest = troughs(after, view.now);
  const L: string[] = [];
  let ms = 0;
  const end = (t: number) => {
    L.push(frame(rest, t, "ease-out"));
    ms += t;
  };
  const sweep = (
    order: number[],
    c: RGB,
    t: number,
    step: number,
    ease = "pulse",
  ) => {
    L.push(line(order.map((i, k) => ({ i, c, ms: t, ease, delay: k * step }))));
    ms += t + (order.length - 1) * step;
  };
  const UP = [7, 6, 5, 4, 3, 2, 1, 0]; // toward you
  const OUT = [0, 1, 2, 3, 4, 5, 6, 7]; // away from you
  switch (e) {
    case "needs-you": {
      // A comet walks up the strip to you, twice, and stays as the beacon.
      L.push("off 200ms ease");
      sweep(UP, C.beacon, 260, 70);
      L.push("repeat 2");
      ms = 2 * (200 + 7 * 70 + 260);
      L.push(line([{ i: 0, c: C.beacon, ms: 300, ease: "ease-out" }]));
      ms += 300;
      end(900);
      break;
    }
    case "landed": {
      // A bloom from the middle outward, sparks for each PR, a green glow.
      const order = [3, 4, 2, 5, 1, 6, 0, 7];
      L.push(line(order.map((i, k) => ({
        i,
        c: C.landed,
        ms: 500,
        ease: "ease-out",
        delay: Math.floor(k / 2) * 90,
      }))));
      const sparks = [1, 5, 3, 6, 2, 4].slice(0, Math.min(6, 3 + n));
      L.push(line(sparks.map((i, k) => ({
        i,
        c: C.white,
        ms: 90,
        ease: "none",
        delay: k * 110,
      }))));
      L.push(frame(Array(8).fill(C.landed), 160, "ease"));
      ms = 770 + 90 + 110 * (sparks.length - 1) + 160;
      end(1600);
      break;
    }
    case "shipped": {
      // It left the building: a green streak runs away from you, off the
      // sky end, and the tide comes back behind it.
      sweep(OUT, C.landed, 420, 60);
      L.push(line([{ i: 7, c: C.white, ms: 120, ease: "pulse" }]));
      ms += 120;
      end(900);
      break;
    }
    case "ci-failed": {
      // A stumble: rust stutters in the tide, then steps to the beacon.
      L.push(
        line([3, 4].map((i) => ({ i, c: C.rust, ms: 140, ease: "none" }))),
      );
      L.push(line([3, 4].map((i) => ({ i, c: C.black, ms: 120 }))));
      L.push("repeat 2");
      ms = 2 * 260;
      sweep([2, 1, 0], C.rust, 260, 90);
      L.push(line([{ i: 0, c: C.beacon, ms: 300, ease: "ease-out" }]));
      ms += 300;
      end(900);
      break;
    }
    case "session-error": {
      // A session crashed: one rust flicker where the tide ends.
      const j = Math.min(slots(after).length, 5);
      L.push(line([{ i: TIDE[j], c: C.rust, ms: 160, ease: "none" }]));
      L.push(line([{ i: TIDE[j], c: C.black, ms: 140 }]));
      L.push("repeat 2");
      ms = 2 * 300;
      end(700);
      break;
    }
    case "red-main": {
      // Three slow swells of red, not a strobe: serious, not panicked.
      L.push(`${css(C.red)} 700ms pulse`);
      L.push("repeat 3");
      ms = 2100;
      end(800);
      break;
    }
    case "red-main-claimed": {
      // Someone took it: the sky's red is touched by sea glass and stills.
      L.push(line([{ i: 7, c: C.tide, ms: 900, ease: "pulse" }]));
      ms = 900;
      end(900);
      break;
    }
    case "main-green": {
      // One clean green wash from the beacon end to the sky end.
      sweep(OUT, C.landed, 500, 80);
      end(500);
      break;
    }
    case "update-offered": {
      // A gold glint runs to the sky end and settles there.
      sweep(OUT.slice(0, 7), C.gold, 300, 70);
      L.push(line([{ i: 7, c: C.gold, ms: 300, ease: "ease-out" }]));
      ms += 300;
      end(1200);
      break;
    }
    case "burn": {
      // An ember flickers at the sky end: something is eating quota fast.
      L.push(line([
        { i: 7, c: C.ember, ms: 120, ease: "none" },
        { i: 6, c: dim(C.ember, 0.4), ms: 120, ease: "none", delay: 40 },
      ]));
      L.push("7:#000000 6:#000000 100ms");
      L.push("repeat 4");
      ms = 4 * 260;
      end(600);
      break;
    }
    case "limit-paused": {
      // Frost: the tide stops where it is and cools to a still amber.
      sweep(TIDE, C.amber, 500, 90, "ease-out");
      end(1400);
      break;
    }
    case "limit-lifted": {
      // Thaw: sea glass washes back over the paused LEDs.
      sweep(TIDE, C.tide, 500, 90);
      end(700);
      break;
    }
    case "answered": {
      // Something you asked to hear about: a pale blue sparkle by you.
      L.push(line([
        { i: 1, c: C.news, ms: 260, ease: "pulse" },
        { i: 0, c: C.news, ms: 400, ease: "pulse", delay: 120 },
      ]));
      L.push("repeat 2");
      ms = 2 * 520;
      end(700);
      break;
    }
    case "spare-start": {
      // Spare quota goes to work: a lavender ripple across the tide.
      sweep(TIDE, C.lavender, 600, 110);
      end(800);
      break;
    }
    case "restart-down": {
      // helm goes down: the strip drains toward the sky end, which waits.
      sweep(OUT, C.black, 250, 60, "ease-in");
      L.push(line([{ i: 7, c: dim(C.gold, 0.4), ms: 300, ease: "ease" }]));
      ms += 300;
      // No end frame: helm is down until restart-up.
      return { program: L.join("\n"), ms };
    }
    case "restart-up": {
      // helm is back: a sea-glass wipe fills in from the beacon end.
      sweep(OUT, C.tide, 260, 60, "ease-out");
      end(700);
      break;
    }
  }
  return { program: L.join("\n"), ms };
}

/**
 * helm has gone (stdin closed with no restart-down, or no line for a
 * minute): the strip must not go on showing a calm helm. A slow gold
 * heartbeat at the sky end, written with a short hold so SidePulse takes
 * the display back if helm does not return.
 */
export function gone(): string {
  return [
    "off 800ms ease",
    "7:#664400 1600ms cosine",
    "7:#140C00 1600ms cosine",
    "repeat",
  ].join("\n");
}

export const SAMPLE: Snapshot = {
  sessions: {
    working: 3,
    listening: 0,
    idle: 4,
    waiting: 0,
    error: 0,
    parked: 1,
  },
  needsYou: { count: 0, asks: 0, held: 0, decisions: 0, ciFailed: 0 },
  update: "none",
  quiet: { demo: false, lowBattery: null },
  redMain: { count: 0, claimed: 0, repos: [] },
  quota: [],
  quotaMax: 0.4,
  burn: 0,
  spareRuns: 0,
  keepAwake: { on: true, holding: true },
};
