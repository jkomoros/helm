// Why: helm's state is ambient (how busy, what waits on you) plus a few
// events worth a glance (something needs you, a PR landed, main went red).
// A SidePulse Pro shows that on eight RGB LEDs in a MacBook's SD slot, driven
// by small looping LEDS.LED programs (at most 512 bytes and 20 lines, one
// `repeat`, smooth transitions from what is showing). This file turns an
// indicator snapshot into such programs: a calm baseline that breathes with
// activity, and short one-shot flourishes for events, each of which ends on
// a still frame so the baseline can take over without a seam.
//
// Layout, from LED 0 (the beacon end) to LED 7 (the status end):
//   0      beacon: Needs you
//   1..6   the tide: one LED per working session; parked ones glow after it
//   7      status: update / drain / restart, burn alert, red main

export type IndicatorState = {
  sessions: { working: number; idle: number; parked: number };
  needsYou: { count: number };
  update: "none" | "offered" | "draining" | "restarting";
  quiet: boolean;
  redMain: boolean;
  /** Highest share of any account's window used, 0..1. */
  quotaUsed: number;
  /** A spare-quota (Dreams) run is going. */
  dreaming: boolean;
  burn: boolean;
  keepAwake: boolean;
};

export type IndicatorEvent =
  | "needs-you"
  | "landed"
  | "red-main"
  | "main-green"
  | "update-offered"
  | "restart-down"
  | "restart-up"
  | "burn";

type RGB = [number, number, number];

const C = {
  tide: hex("#19E3C2"), // sea glass
  amber: hex("#FF8A1F"), // a tide running low on quota warms toward amber
  lavender: hex("#9B7BFF"), // dreaming: spare quota at work
  rest: hex("#3B36C8"), // indigo: helm at rest
  parked: hex("#2A0C4A"),
  beacon: hex("#FF2D6F"), // coral-magenta: you
  landed: hex("#3CFF7A"),
  red: hex("#FF1A0A"),
  gold: hex("#FFB020"),
  ember: hex("#FF4A00"),
  white: hex("#FFFFFF"),
  black: hex("#000000"),
};

function hex(s: string): RGB {
  const n = parseInt(s.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function css([r, g, b]: RGB): string {
  return "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("").toUpperCase();
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as RGB;
}
function dim(a: RGB, k: number): RGB {
  return a.map((v) => v * k) as RGB;
}

type Seg = { i: number; c: RGB; ms?: number; ease?: string; delay?: number };
function line(segs: Seg[]): string {
  // LEDs that share a timing go in one segment: `3:#C 4:#C 500ms ease 90ms`.
  // Programs are capped at 512 bytes, so this matters.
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
/** All eight LEDs on one line, sharing a transition. */
function frame(cs: RGB[], ms?: number, ease?: string): string {
  let out = cs.every((c) => css(c) === css(cs[0]))
    ? css(cs[0])
    : cs.map((c, i) => `${i}:${css(c)}`).join(" ");
  if (ms !== undefined) out += ` ${ms}ms`;
  if (ease) out += ` ${ease}`;
  return out;
}

const TIDE = [1, 2, 3, 4, 5, 6];

/** The resting frame of the baseline: what each LED shows between breaths. */
function troughs(s: IndicatorState): RGB[] {
  const floor = s.keepAwake ? hex("#010504") : C.black;
  const out: RGB[] = Array(8).fill(floor);
  const working = Math.min(s.sessions.working, TIDE.length);
  const peak = tidePeak(s);
  TIDE.forEach((led, j) => {
    if (j < working) out[led] = dim(peak, 0.12);
    else if (j < working + s.sessions.parked) out[led] = C.parked;
  });
  if (s.needsYou.count > 0 && !s.quiet) out[0] = dim(C.beacon, 0.18);
  out[7] = statusRest(s) ?? floor;
  return out;
}

function tidePeak(s: IndicatorState): RGB {
  if (s.redMain) return C.red;
  const warm = Math.max(0, Math.min(1, (s.quotaUsed - 0.7) / 0.3));
  return mix(C.tide, C.amber, warm);
}

function statusRest(s: IndicatorState): RGB | null {
  if (s.redMain) return dim(C.red, 0.5);
  if (s.update === "restarting") return dim(C.gold, 0.6);
  if (s.update === "draining") return dim(C.gold, 0.35);
  if (s.update === "offered") return dim(C.gold, 0.15);
  return null;
}

/**
 * The ambient loop. Line 1 is a wave across the working LEDs, the beacon's
 * breath and the status LED's shimmer; line 2 is the rest between waves,
 * which shortens as more sessions work, so the strip breathes faster when
 * helm is busy. More than one thing waiting doubles the beacon's breath.
 */
export function baseline(s: IndicatorState): string {
  const rest = troughs(s);
  const working = Math.min(s.sessions.working, TIDE.length);
  const peak = tidePeak(s);
  const wave = 1800;
  const pause = Math.max(500, 2600 - 350 * working);
  const lines: string[] = [];
  if (s.quiet) lines.push("brightness 48");
  lines.push(frame(rest, 500, "ease"));

  const l1: Seg[] = [];
  if (working === 0) {
    // At rest: a slow indigo breath in the middle of the strip.
    l1.push({ i: 3, c: dim(C.rest, 0.55), ms: wave, ease: "pulse" });
    l1.push({ i: 4, c: dim(C.rest, 0.55), ms: wave, ease: "pulse", delay: 0 });
  } else {
    const stagger = Math.floor(600 / Math.max(1, working - 1 || 1));
    TIDE.slice(0, working).forEach((led, j) => {
      const c = s.dreaming && j % 2 === 1 ? C.lavender : peak;
      l1.push({ i: led, c, ms: 1100, ease: "pulse", delay: j * stagger });
    });
  }
  if (s.needsYou.count > 0 && !s.quiet) {
    l1.push({ i: 0, c: C.beacon, ms: wave, ease: "pulse" });
  }
  const status = statusPeak(s);
  if (status) {
    l1.push({
      i: 7,
      c: status.c,
      ms: status.ms,
      ease: "pulse",
      delay: wave - status.ms,
    });
  }
  lines.push(line(l1));

  const l2: Seg[] = [{ i: 1, c: rest[1], ms: pause, ease: "none" }];
  if (s.needsYou.count > 1 && !s.quiet) {
    l2.push({ i: 0, c: C.beacon, ms: pause, ease: "pulse" });
  }
  if (s.burn) l2.push({ i: 7, c: C.ember, ms: 260, ease: "pulse", delay: 120 });
  lines.push(line(l2));
  lines.push("repeat");
  return lines.join("\n");
}

function statusPeak(s: IndicatorState): { c: RGB; ms: number } | null {
  if (s.redMain) return { c: C.red, ms: 1800 };
  if (s.burn) return { c: C.ember, ms: 260 };
  if (s.update === "restarting") return { c: C.gold, ms: 500 };
  if (s.update === "draining") return { c: C.gold, ms: 1800 };
  if (s.update === "offered") return { c: C.gold, ms: 700 };
  return null;
}

/**
 * One-shot flourishes. Each ends on the baseline's resting frame for the
 * state after the event, so writing the baseline next is seamless. Returns
 * the program and how long it plays, after which the baseline goes back on.
 */
export function flourish(
  e: IndicatorEvent,
  after: IndicatorState,
): { program: string; ms: number } {
  const rest = troughs(after);
  const L: string[] = [];
  let ms = 0;
  const end = (t: number) => {
    L.push(frame(rest, t, "ease-out"));
    ms += t;
  };
  switch (e) {
    case "needs-you": {
      // A comet walks up the strip to you, twice, and stays as the beacon.
      const step = 70;
      const segs: Seg[] = [];
      for (let led = 7; led >= 0; led--) {
        segs.push({
          i: led,
          c: C.beacon,
          ms: 260,
          ease: "pulse",
          delay: (7 - led) * step,
        });
      }
      L.push("off 200ms ease");
      L.push(line(segs));
      L.push("repeat 2");
      ms = 2 * (200 + 7 * step + 260);
      L.push(line([{ i: 0, c: C.beacon, ms: 300, ease: "ease-out" }]));
      ms += 300;
      end(900);
      break;
    }
    case "landed": {
      // A bloom from the middle outward, a few white sparks, a green afterglow.
      const order = [3, 4, 2, 5, 1, 6, 0, 7];
      L.push(line(order.map((i, k) => ({
        i,
        c: C.landed,
        ms: 500,
        ease: "ease-out",
        delay: Math.floor(k / 2) * 90,
      }))));
      L.push(line([
        { i: 1, c: C.white, ms: 90, ease: "none" },
        { i: 5, c: C.white, ms: 90, ease: "none", delay: 120 },
        { i: 3, c: C.white, ms: 90, ease: "none", delay: 240 },
        { i: 6, c: C.white, ms: 90, ease: "none", delay: 330 },
      ]));
      L.push(frame(Array(8).fill(C.landed), 160, "ease"));
      ms = 770 + 420 + 160;
      end(1600);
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
    case "main-green": {
      // One clean green wash from the beacon end to the status end.
      L.push(line([0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
        i,
        c: C.landed,
        ms: 500,
        ease: "pulse",
        delay: i * 80,
      }))));
      ms = 500 + 7 * 80;
      end(500);
      break;
    }
    case "update-offered": {
      // A gold glint runs to the status end and settles there.
      L.push(line([0, 1, 2, 3, 4, 5, 6].map((i) => ({
        i,
        c: C.gold,
        ms: 300,
        ease: "pulse",
        delay: i * 70,
      }))));
      L.push(line([{ i: 7, c: C.gold, ms: 300, ease: "ease-out" }]));
      ms = 300 + 6 * 70 + 300;
      end(1200);
      break;
    }
    case "restart-down": {
      // helm goes down: the strip drains out toward the status end.
      L.push(line([0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
        i,
        c: C.black,
        ms: 250,
        ease: "ease-in",
        delay: i * 60,
      }))));
      L.push(line([{ i: 7, c: dim(C.gold, 0.4), ms: 300, ease: "ease" }]));
      ms = 250 + 7 * 60 + 300;
      // No end frame: helm is down until restart-up.
      return { program: L.join("\n"), ms };
    }
    case "restart-up": {
      // helm is back: a sea-glass wipe fills in from the beacon end.
      L.push(line([0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
        i,
        c: C.tide,
        ms: 260,
        ease: "ease-out",
        delay: i * 60,
      }))));
      ms = 260 + 7 * 60;
      end(700);
      break;
    }
    case "burn": {
      // An ember flickers at the status end: something is eating quota fast.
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
  }
  return { program: L.join("\n"), ms };
}

export const SAMPLE: IndicatorState = {
  sessions: { working: 3, idle: 4, parked: 1 },
  needsYou: { count: 0 },
  update: "none",
  quiet: false,
  redMain: false,
  quotaUsed: 0.4,
  dreaming: false,
  burn: false,
  keepAwake: true,
};
