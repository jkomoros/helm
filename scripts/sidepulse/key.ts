// The strip's key: what each of its looks means, for helm's Status light key.
//
// Why: eight LEDs speak a language of a dozen states (LANGUAGE.md), and a
// language is not learned in a day. helm's page can show a key, but helm
// knows no device, so the key comes from here: each entry is played through
// the same `baseline` and `flourish` the adapter writes to the device, and
// rendered by SidePulse's own firmware engine (sdled.wasm), so what the page
// shows is what the strip shows. Which entries are on now is read from the
// picture helm gives on stdin, by the same rules patterns.ts follows.
//
// In helm.config.json, beside the adapter, with the same options:
//   "indicator": {
//     "command": ["deno", "run", "-A", "<helm>/scripts/sidepulse/adapter.ts"],
//     "key": ["deno", "run", "-A", "<helm>/scripts/sidepulse/key.ts"]
//   }
//
// Options: --flip and --night, as the adapter takes them.
//
// Prints an `IndicatorKey` (src/shared/indicator-key.ts) as JSON.
import {
  baseline,
  type EventName,
  flourish,
  gone,
  SAMPLE,
  type Snapshot,
  urgency,
  type View,
  waitingOnYou,
} from "./patterns.ts";
import { isNight } from "./adapter.ts";
import { Engine, findWasm } from "./engine.ts";
import type {
  IndicatorKey,
  IndicatorKeyEntry,
} from "../../src/shared/indicator-key.ts";

const MIN = 60_000;
/** A fixed clock, so the samples' ages are what their entries say. */
const NOW = Date.parse("2026-12-19T15:00:00Z");
const ago = (min: number) => new Date(NOW - min * MIN).toISOString();
const VIEW: View = { now: NOW };

type Over = Omit<Partial<Snapshot>, "sessions" | "needsYou" | "redMain"> & {
  sessions?: Partial<Snapshot["sessions"]>;
  needsYou?: Partial<Snapshot["needsYou"]>;
  redMain?: Partial<Snapshot["redMain"]>;
};
export const S = (over: Over = {}): Snapshot => ({
  ...SAMPLE,
  // The keep-awake floor tints every dark light: only its own entry has it.
  keepAwake: null,
  ...over,
  sessions: { ...SAMPLE.sessions, ...over.sessions },
  needsYou: { ...SAMPLE.needsYou, ...over.needsYou },
  redMain: { ...SAMPLE.redMain, ...over.redMain },
});
const waits = (count: number, oldest: number, newest = oldest) => ({
  count,
  asks: count,
  oldestAt: ago(oldest),
  newestAt: ago(newest),
});

/** A red main no one is on, and how long ago it went red. */
function openRed(s: Snapshot): number {
  return s.redMain.count - s.redMain.claimed;
}
function redAge(s: Snapshot, now: number): number {
  return s.redMain.unclaimedSince
    ? now - Date.parse(s.redMain.unclaimedSince)
    : 0;
}

/** What an entry is, before it is played. */
export type KeyDef =
  & {
    id: string;
    title: string;
    look: string;
    trigger: string;
  }
  & (
    | {
      kind: "ambient";
      /** A picture that shows it. */
      sample: Snapshot;
      view?: View;
      /** Whether the light shows it now. */
      on: (s: Snapshot, view: View) => boolean;
      /** A program of its own, in place of the sample's baseline. */
      program?: string;
    }
    | {
      kind: "event";
      /** The adapter's event it plays. */
      event: EventName;
      /** The picture after it, which the flourish ends on. */
      sample: Snapshot;
    }
  );

const idle = S({ sessions: { working: 0, idle: 5, parked: 0 } });
const live = (s: Snapshot) => !s.quiet.demo;

/** Every look of the strip, most everyday first, then the moments. */
export const KEY: KeyDef[] = [
  {
    id: "rest",
    kind: "ambient",
    title: "Nothing is working",
    look: "one slow indigo breath in the middle of the strip",
    trigger: "no session's turn is running",
    sample: idle,
    on: (s) =>
      live(s) && s.sessions.working === 0 && s.sessions.listening === 0,
  },
  {
    id: "working",
    kind: "ambient",
    title: "Sessions at work",
    look:
      "a sea-glass wave runs across one light per working session; the more work, the shorter the rest between waves",
    trigger: "a session's turn is running (one light each, up to six)",
    sample: S({ sessions: { working: 3 } }),
    on: (s) => live(s) && s.sessions.working > 0,
  },
  {
    id: "crowded",
    kind: "ambient",
    title: "More than six at work",
    look:
      "all six middle lights wave, the crest whitening as the count nears 12",
    trigger: "seven or more sessions working at once",
    sample: S({ sessions: { working: 10 } }),
    on: (s) => live(s) && s.sessions.working > 6,
  },
  {
    id: "listening",
    kind: "ambient",
    title: "A session listening",
    look: "a faint sea-glass light that joins the wave dimly",
    trigger:
      "a session's turn is over but a background task of its own still runs",
    sample: S({ sessions: { working: 2, listening: 1 } }),
    on: (s) => live(s) && s.sessions.listening > 0,
  },
  {
    id: "needs-you",
    kind: "ambient",
    title: "Something needs you",
    look:
      "the coral beacon at your end flashes once per thing waiting, in a group after each wave, up to four",
    trigger:
      "a question, an act held for your approval, a pitch or plan, failed CI or an unclaimed red main waits on you",
    sample: S({ needsYou: waits(3, 1) }),
    on: (s) => live(s) && waitingOnYou(s) > 0,
  },
  {
    id: "needs-you-risen",
    kind: "ambient",
    title: "It has waited a while",
    look: "the beacon is brighter and flashes quicker",
    trigger: "the oldest thing waiting on you has waited 15 minutes or more",
    sample: S({ needsYou: waits(2, 20) }),
    on: (s, v) => live(s) && waitingOnYou(s) > 0 && urgency(s, v.now) === 1,
  },
  {
    id: "needs-you-settled",
    kind: "ambient",
    title: "Left for over an hour",
    look: "the beacon dims and slows: still there, no longer pressing",
    trigger: "nothing new has come to wait on you for an hour",
    sample: S({ needsYou: waits(2, 90, 75) }),
    on: (s, v) => live(s) && waitingOnYou(s) > 0 && urgency(s, v.now) < 0.5,
  },
  {
    id: "quota-warm",
    kind: "ambient",
    title: "Quota running low",
    look: "the wave warms from sea glass toward amber",
    trigger: "an account's window is past 85% used; full amber at 100%",
    sample: S({ quotaMax: 0.97 }),
    on: (s, v) =>
      live(s) && s.sessions.working > 0 &&
      (s.quotaPressure ?? s.quotaMax) > 0.85 &&
      !(openRed(s) > 0 && redAge(s, v.now) < 10 * MIN),
  },
  {
    id: "red-fresh",
    kind: "ambient",
    title: "Main just went red",
    look: "the wave itself runs red, and the far light swells red",
    trigger:
      "a repository's main went red in the last ten minutes, and no one has claimed it",
    sample: S({ redMain: { count: 1, claimed: 0, unclaimedSince: ago(0) } }),
    on: (s, v) =>
      live(s) && s.sessions.working > 0 && openRed(s) > 0 &&
      redAge(s, v.now) < 10 * MIN,
  },
  {
    id: "red-open",
    kind: "ambient",
    title: "Main is red, no one on it",
    look: "the far light swells red, slowly",
    trigger: "a main is red and no one has claimed the fix",
    sample: S({ redMain: { count: 1, claimed: 0, unclaimedSince: ago(30) } }),
    on: (s) => live(s) && openRed(s) > 0,
  },
  {
    id: "red-fixing",
    kind: "ambient",
    title: "Your session is fixing main",
    look: "the far light breathes from red toward sea glass: being mended",
    trigger: "a session of yours claimed a red main",
    sample: S({ redMain: { count: 1, claimed: 1, fixing: 1 } }),
    on: (s) => live(s) && (s.redMain.fixing ?? 0) > 0,
  },
  {
    id: "red-others",
    kind: "ambient",
    title: "Someone else has the red main",
    look: "a still, dim red far light: known, handled",
    trigger: "a red main someone else claimed",
    sample: S({ redMain: { count: 1, claimed: 1, fixing: 0 } }),
    on: (s) => live(s) && s.redMain.claimed - (s.redMain.fixing ?? 0) > 0,
  },
  {
    id: "burn",
    kind: "ambient",
    title: "Quota burning fast",
    look: "an ember flickers quickly at the far end",
    trigger: "a session is flagged for burning quota suspiciously fast",
    sample: S({ burn: 1, needsYou: { ...waits(1, 0), asks: 0 } }),
    on: (s) => live(s) && s.burn > 0,
  },
  {
    id: "update-offered",
    kind: "ambient",
    title: "An update is ready",
    look: "the far light pulses gold",
    trigger: "a new helm passed its checks and waits for your accept",
    sample: S({ update: "offered" }),
    on: (s) => live(s) && s.update === "offered",
  },
  {
    id: "update-draining",
    kind: "ambient",
    title: "Waiting to restart",
    look: "the far light breathes gold, brighter once the wait has gone long",
    trigger:
      "you accepted an update; helm waits for sessions to finish their turns",
    sample: S({ update: "draining", sessions: { working: 1, idle: 6 } }),
    on: (s) => live(s) && (s.update === "draining" || s.update === "accepted"),
  },
  {
    id: "restarting",
    kind: "ambient",
    title: "Restarting now",
    look: "the far light pulses gold, quickly",
    trigger: "helm is going down onto an update",
    sample: S({ update: "restarting" }),
    on: (s) => live(s) && s.update === "restarting",
  },
  {
    id: "keep-awake",
    kind: "ambient",
    title: "Holding the Mac awake",
    look: "the dark lights glow the faintest sea glass",
    trigger: "keep awake is on, and helm holds the Mac awake while agents work",
    sample: S({
      sessions: { working: 1 },
      keepAwake: { on: true, holding: true },
    }),
    on: (s) => live(s) && s.keepAwake?.holding === true,
  },
  {
    id: "low-battery",
    kind: "ambient",
    title: "Low battery",
    look: "dimmer, and the wave stops",
    trigger: "the Mac's battery is low and not charging",
    sample: S({ quiet: { demo: false, lowBattery: 15 } }),
    on: (s) => live(s) && s.quiet.lowBattery !== null,
  },
  {
    id: "night",
    kind: "ambient",
    title: "Night",
    look: "dimmer and three times slower: the same language, whispered",
    trigger: "the adapter's night hours (22:00 to 7:00 unless set otherwise)",
    sample: S({ needsYou: waits(1, 3) }),
    view: { now: NOW, night: true },
    on: (s, v) => live(s) && v.night === true,
  },
  {
    id: "demo",
    kind: "ambient",
    title: "Quiet for a demo",
    look: "one faint, still indigo light at the far end, and nothing else",
    trigger: "you started quiet for a demo",
    sample: S({ quiet: { demo: true, lowBattery: null } }),
    on: (s) => s.quiet.demo,
  },
  {
    id: "gone",
    kind: "ambient",
    title: "helm is gone",
    look: "a slow gold heartbeat at the far end",
    trigger:
      "helm went silent for over a minute, or ended without saying it was stopping",
    sample: S(),
    program: gone(),
    on: () => false,
  },
  {
    id: "event:needs-you",
    kind: "event",
    event: "needs-you",
    title: "Something new needs you",
    look:
      "a coral comet walks up the strip to you, twice, and stays as the beacon",
    trigger: "more things wait on you than a moment ago",
    sample: S({ needsYou: waits(1, 0) }),
  },
  {
    id: "event:landed",
    kind: "event",
    event: "landed",
    title: "A change landed",
    look:
      "a green bloom from the middle outward, a white spark per change, then a green glow",
    trigger: "a session's pull request merged",
    sample: S(),
  },
  {
    id: "event:shipped",
    kind: "event",
    event: "shipped",
    title: "A change shipped",
    look: "a green streak runs away from you, off the far end",
    trigger:
      "a change went past landing: deployed, active, or a stage of yours",
    sample: S(),
  },
  {
    id: "event:ci-failed",
    kind: "event",
    event: "ci-failed",
    title: "CI failed",
    look: "rust stutters in the middle, then steps up to your beacon",
    trigger: "CI failed on a session's change",
    sample: S({ needsYou: { ...waits(1, 0), asks: 0, ciFailed: 1 } }),
  },
  {
    id: "event:session-error",
    kind: "event",
    event: "session-error",
    title: "A session crashed",
    look: "one rust flicker where the wave ends",
    trigger: "a session ended in an error",
    sample: S(),
  },
  {
    id: "event:red-main",
    kind: "event",
    event: "red-main",
    title: "Main went red",
    look: "three slow swells of red over the whole strip",
    trigger: "a repository's main went red",
    sample: S({ redMain: { count: 1, claimed: 0, unclaimedSince: ago(0) } }),
  },
  {
    id: "event:red-main-claimed",
    kind: "event",
    event: "red-main-claimed",
    title: "Someone took the red main",
    look: "the far light's red is touched by sea glass, then stills",
    trigger: "someone claimed the fix of a red main",
    sample: S({ redMain: { count: 1, claimed: 1, fixing: 1 } }),
  },
  {
    id: "event:main-green",
    kind: "event",
    event: "main-green",
    title: "Main is green again",
    look: "one clean green wash from your end to the far end",
    trigger: "the last red main went green",
    sample: S(),
  },
  {
    id: "event:update-offered",
    kind: "event",
    event: "update-offered",
    title: "An update arrived",
    look: "a gold glint runs to the far end and settles there",
    trigger: "a helm update passed its checks",
    sample: S({ update: "offered" }),
  },
  {
    id: "event:burn",
    kind: "event",
    event: "burn",
    title: "Something started burning quota",
    look: "an ember flickers at the far end, four times",
    trigger: "a session was flagged for burning quota fast",
    sample: S({ burn: 1, needsYou: { ...waits(1, 0), asks: 0 } }),
  },
  {
    id: "event:spare-start",
    kind: "event",
    event: "spare-start",
    title: "Spare quota went to work",
    look: "a lavender ripple across the middle lights",
    trigger: "a spare-quota run started",
    sample: S({ spareRuns: 1 }),
  },
  {
    id: "event:restart-down",
    kind: "event",
    event: "restart-down",
    title: "helm is stopping",
    look: "the strip drains toward the far end, which waits in dim gold",
    trigger: "helm is shutting down, for an update or a restart",
    sample: S(),
  },
  {
    id: "event:restart-up",
    kind: "event",
    event: "restart-up",
    title: "helm is back",
    look: "a sea-glass wipe fills in from your end",
    trigger: "helm started, or started the adapter again",
    sample: S(),
  },
];

/** The ids of the entries the strip shows now. */
export function activeKeys(s: Snapshot, view: View): string[] {
  return KEY.flatMap((d) =>
    d.kind === "ambient" && d.on(s, view) ? [d.id] : []
  );
}

/** How long one pass of a program takes, in ms, by its lines' timings. */
export function programMs(program: string): number {
  let total = 0;
  for (const raw of program.split("\n")) {
    const line = raw.trim();
    if (!line || /^(repeat|brightness)\b/.test(line)) continue;
    let longest = 0;
    for (const seg of line.split(";")) {
      const times = [...seg.matchAll(/\b(\d+)ms\b/g)].map((m) => Number(m[1]));
      longest = Math.max(longest, (times[0] ?? 0) + (times[1] ?? 0));
    }
    total += longest;
  }
  return total;
}

/** What one engine tick shows, as display colours run together. */
function pixels(engine: Engine, t: number, flip: boolean): string {
  const px = engine.step(t);
  const out: string[] = [];
  for (let i = 0; i < 8; i++) {
    const [r, g, b] = [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];
    const m = Math.max(r, g, b) / 255;
    // Real LEDs read brighter than sRGB pixels: lift the dim ones a little.
    const k = m > 0 ? Math.pow(m, 0.6) / m : 0;
    out.push(
      [r, g, b].map((v) =>
        Math.min(255, Math.round(v * k)).toString(16).padStart(2, "0")
      ).join(""),
    );
  }
  return (flip ? out.reverse() : out).join("");
}

export const FRAME_MS = 40;

/** Plays an entry through the firmware engine: its frames, one loop. */
export function frames(
  wasm: Uint8Array<ArrayBuffer>,
  def: KeyDef,
  flip = false,
): string[] {
  const engine = new Engine(wasm);
  const out: string[] = [];
  const record = (from: number, ms: number) => {
    for (let t = from; t < from + ms; t += FRAME_MS) {
      out.push(pixels(engine, t, flip));
    }
  };
  const run = (from: number, ms: number) => {
    for (let t = from; t < from + ms; t += FRAME_MS) engine.step(t);
  };
  if (def.kind === "ambient") {
    const program = def.program ?? baseline(def.sample, def.view ?? VIEW);
    // One pass to blend in from black, then one recorded: a seamless loop.
    const loop = Math.max(FRAME_MS, programMs(program));
    engine.parse(program, 0);
    run(0, loop);
    record(loop, loop);
    return out;
  }
  // A moment: the baseline after it a while, the flourish, the baseline again.
  const base = baseline(def.sample, VIEW);
  const f = flourish(def.event, def.sample, VIEW);
  engine.parse(base, 0);
  const lead = programMs(base);
  run(0, lead);
  record(lead, 800);
  let t = lead + 800;
  engine.parse(f.program, t);
  record(t, f.ms);
  t += f.ms;
  if (def.event !== "restart-down") {
    engine.parse(base, t);
    record(t, 2_400);
  } else record(t, 1_600);
  return out;
}

export function buildKey(
  wasm: Uint8Array<ArrayBuffer>,
  now: Snapshot | null,
  view: View,
  flip = false,
): IndicatorKey {
  const labels = ["you", "", "", "sessions", "", "", "", "helm"];
  const entries: IndicatorKeyEntry[] = KEY.map((d) => ({
    id: d.id,
    kind: d.kind,
    title: d.title,
    look: d.look,
    trigger: d.trigger,
    frames: frames(wasm, d, flip),
  }));
  return {
    v: 1,
    device: "SidePulse",
    lights: 8,
    labels: flip ? labels.reverse() : labels,
    frameMs: FRAME_MS,
    intro: "The light by the slot's end is you: coral there, and only there, " +
      "means something waits on you. The six middle lights are your " +
      "sessions at work. The far light is helm itself: updates, red mains, " +
      "quota.",
    entries,
    active: now ? activeKeys(now, view) : [],
  };
}

if (import.meta.main) {
  const args = Deno.args;
  const at = args.indexOf("--night");
  const spec = at >= 0 ? args[at + 1] : "22-7";
  const hours = spec === "off"
    ? null
    : (spec.match(/^(\d{1,2})-(\d{1,2})$/)?.slice(1).map(Number) as
      | [number, number]
      | undefined) ?? null;
  const text = await new Response(Deno.stdin.readable).text();
  let now: Snapshot | null = null;
  try {
    const line = JSON.parse(text.trim().split("\n")[0] || "null");
    if (line?.type === "state") now = line as Snapshot;
  } catch { /* no picture: no entry is marked */ }
  const wasm = await Deno.readFile(await findWasm());
  const view = { now: Date.now(), night: isNight(hours, new Date()) };
  console.log(
    JSON.stringify(buildKey(wasm, now, view, args.includes("--flip"))),
  );
}
